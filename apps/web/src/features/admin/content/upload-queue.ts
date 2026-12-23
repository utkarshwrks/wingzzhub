import { ApiError } from "@/lib/api/errors";
import { UploadCancelled, type UploadOptions, type UploadResult } from "@/lib/uploads/upload";

import type { Asset, FileKind } from "./data";
import { notRealFileMessage } from "@/lib/uploads/problems";

/**
 * The lesson editor's upload queue: files go up one after another, each one
 * is added to the lesson when it has arrived, and every state a file can be
 * in is explicit. Plain TypeScript with its collaborators passed in, so the
 * state machine is tested without a browser or a server.
 */
export type UploadStatus = "queued" | "uploading" | "attaching" | "done" | "failed" | "cancelled";

export interface UploadProblem {
  code: string;
  message: string;
  /** False when trying the same file again cannot work (wrong type, too large). */
  canRetry: boolean;
}

export interface UploadItem {
  id: string;
  file: File;
  kind: FileKind;
  title: string;
  status: UploadStatus;
  sentBytes: number;
  totalBytes: number;
  percent: number;
  problem: UploadProblem | null;
}

export interface UploadQueueDeps {
  upload: (
    file: File,
    target: { purpose: "lesson_asset"; assetKind: FileKind; lessonId: string },
    options: UploadOptions,
  ) => Promise<UploadResult>;
  attach: (
    lessonId: string,
    body: { upload_id: string; title: string; duration_seconds: number | null },
  ) => Promise<Asset>;
  discard: (uploadId: string) => Promise<unknown>;
  readDuration: (file: File, kind: FileKind) => Promise<number | null>;
}

/** What the server accepts, as hints. The server decides; these only explain. */
export const UPLOAD_HINTS: Record<FileKind, { label: string; types: string; limit: string }> = {
  video: { label: "Video", types: "MP4 or WebM", limit: "2 GB" },
  audio: { label: "Audio", types: "MP3, M4A, AAC, WAV or OGG", limit: "200 MB" },
  pdf: { label: "PDF", types: "PDF", limit: "50 MB" },
  file: {
    label: "Other file",
    types: "Word, PowerPoint, Excel, plain text, JPG or PNG",
    limit: "50 MB",
  },
};

const EXTENSION_KINDS: Record<string, FileKind> = {
  mp4: "video",
  webm: "video",
  mov: "video",
  mkv: "video",
  mp3: "audio",
  m4a: "audio",
  aac: "audio",
  wav: "audio",
  ogg: "audio",
  pdf: "pdf",
};

/** Which kind of lesson file this is, from its type (or its extension when the browser gives no type). */
export function kindOfFile(file: { name: string; type: string }): FileKind {
  const type = file.type.toLowerCase();
  if (type.startsWith("video/")) return "video";
  if (type.startsWith("audio/")) return "audio";
  if (type === "application/pdf") return "pdf";
  if (type) return "file";
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  return EXTENSION_KINDS[extension] ?? "file";
}

/** "Unit 3 - Tenses.mp4" -> "Unit 3 - Tenses", at most 200 characters, never empty. */
export function titleFromFilename(name: string): string {
  const base = name.replace(/\.[^./\\]{1,8}$/, "").trim();
  return (base || name.trim() || "File").slice(0, 200);
}

/** Says what went wrong with an upload in plain words. */
export function describeUploadError(error: unknown, kind: FileKind): UploadProblem {
  const hint = UPLOAD_HINTS[kind];
  if (!(error instanceof ApiError)) {
    return { code: "unknown", message: "The upload failed. Please try again.", canRetry: true };
  }
  switch (error.code) {
    case "file_type_not_allowed":
      return {
        code: error.code,
        message: `This type of file cannot be uploaded as ${hint.label.toLowerCase()}. Allowed: ${hint.types}.`,
        canRetry: false,
      };
    case "file_type_mismatch":
      return {
        code: error.code,
        // The server read the file itself: a renamed file is not the real thing.
        message: notRealFileMessage(kind),
        canRetry: false,
      };
    case "file_size_not_allowed":
      return {
        code: error.code,
        message: `This file is too large. ${hint.label} files can be up to ${hint.limit}.`,
        canRetry: false,
      };
    case "file_size_mismatch":
      return {
        code: error.code,
        message: "The file changed while it was uploading. Choose it again.",
        canRetry: false,
      };
    case "storage_not_configured":
      return { code: error.code, message: "File storage is not connected yet.", canRetry: true };
    case "upload_state":
      return {
        code: error.code,
        message:
          "This upload can no longer be used. Retry to upload the file again from the start.",
        canRetry: true,
      };
    case "network_error":
      return {
        code: error.code,
        message: "The connection dropped. Retry to continue from where it stopped.",
        canRetry: true,
      };
    case "rate_limited":
      return {
        code: error.code,
        message: "Too many uploads were started in a short time. Wait a minute, then retry.",
        canRetry: true,
      };
    default:
      return { code: error.code, message: error.message, canRetry: true };
  }
}

const BUSY: UploadStatus[] = ["queued", "uploading", "attaching"];

export class UploadQueue {
  private items: UploadItem[] = [];
  private readonly listeners = new Set<() => void>();
  private running: { id: string; controller: AbortController } | null = null;
  private sequence = 0;
  private disposed = false;

  constructor(
    private readonly lessonId: string,
    private readonly deps: UploadQueueDeps,
    private onAttached: (asset: Asset) => void = () => {},
  ) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): UploadItem[] => this.items;

  /** Sets who is told about each file once it belongs to the lesson. */
  listen(onAttached: (asset: Asset) => void): void {
    this.onAttached = onAttached;
  }

  /** True while any file is waiting, uploading or being added to the lesson. */
  get busy(): boolean {
    return this.items.some((item) => BUSY.includes(item.status));
  }

  add(files: readonly File[]): void {
    const added = files.map<UploadItem>((file) => ({
      id: `upload-${(this.sequence += 1)}`,
      file,
      kind: kindOfFile(file),
      title: titleFromFilename(file.name),
      status: "queued",
      sentBytes: 0,
      totalBytes: file.size,
      percent: 0,
      problem: null,
    }));
    this.set([...this.items, ...added]);
    this.pump();
  }

  /** Stops an upload. What was sent stays in storage for a while, so the same file can continue later. */
  cancel(id: string): void {
    if (this.running?.id === id) {
      this.running.controller.abort();
      return;
    }
    this.patch(id, (item) => (item.status === "queued" ? { ...item, status: "cancelled" } : item));
  }

  retry(id: string): void {
    this.patch(id, (item) =>
      item.status === "failed" || item.status === "cancelled"
        ? { ...item, status: "queued", problem: null }
        : item,
    );
    this.pump();
  }

  /** Takes a finished, failed or cancelled file off the list. */
  remove(id: string): void {
    this.set(this.items.filter((item) => item.id !== id || BUSY.includes(item.status)));
  }

  clearFinished(): void {
    this.set(this.items.filter((item) => item.status !== "done"));
  }

  /** Starts (or restarts) the queue; called when the editor opens. */
  activate(): void {
    this.disposed = false;
    this.pump();
  }

  /** Stops the upload in progress and starts no more; called when the editor closes. */
  dispose(): void {
    this.disposed = true;
    this.running?.controller.abort();
  }

  private set(items: UploadItem[]): void {
    this.items = items;
    for (const listener of this.listeners) listener();
  }

  private patch(id: string, change: (item: UploadItem) => UploadItem): void {
    this.set(this.items.map((item) => (item.id === id ? change(item) : item)));
  }

  private pump(): void {
    if (this.running || this.disposed) return;
    const next = this.items.find((item) => item.status === "queued");
    if (next) void this.run(next);
  }

  private async run(item: UploadItem): Promise<void> {
    const controller = new AbortController();
    this.running = { id: item.id, controller };
    this.patch(item.id, (it) => ({ ...it, status: "uploading", problem: null }));
    let uploadId: string | null = null;
    try {
      const result = await this.deps.upload(
        item.file,
        { purpose: "lesson_asset", assetKind: item.kind, lessonId: this.lessonId },
        {
          signal: controller.signal,
          onProgress: (progress) => {
            if (controller.signal.aborted) return;
            this.patch(item.id, (it) => ({
              ...it,
              sentBytes: progress.sentBytes,
              totalBytes: progress.totalBytes,
              percent: progress.percent,
            }));
          },
        },
      );
      uploadId = result.uploadId;
      this.patch(item.id, (it) => ({
        ...it,
        status: "attaching",
        percent: 100,
        sentBytes: it.totalBytes,
      }));
      const duration =
        item.kind === "video" || item.kind === "audio"
          ? await this.deps.readDuration(item.file, item.kind).catch(() => null)
          : null;
      const asset = await this.deps.attach(this.lessonId, {
        upload_id: uploadId,
        title: item.title,
        duration_seconds: duration,
      });
      // From here the file belongs to the lesson: it must not be discarded.
      uploadId = null;
      this.patch(item.id, (it) => ({ ...it, status: "done" }));
      this.onAttached(asset);
    } catch (error) {
      if (uploadId) {
        // The file arrived but could not be added to the lesson. Remove it so
        // nothing is left in storage; the server usually has done so already.
        void this.deps.discard(uploadId).catch(() => undefined);
      }
      if (error instanceof UploadCancelled) {
        this.patch(item.id, (it) => ({ ...it, status: "cancelled" }));
      } else {
        const problem = describeUploadError(error, item.kind);
        this.patch(item.id, (it) => ({ ...it, status: "failed", problem }));
      }
    } finally {
      this.running = null;
      this.pump();
    }
  }
}
