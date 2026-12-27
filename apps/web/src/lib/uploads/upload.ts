"use client";

import { api, unwrap } from "@/lib/api/client";
import { ApiError, NetworkError } from "@/lib/api/errors";

/**
 * Sends a file straight from the browser to file storage in parts.
 *
 * The API decides whether the upload is allowed and hands out one short-lived
 * address per part. Progress is reported as parts go up. If the page is
 * refreshed or the connection drops, choosing the same file again continues
 * from the parts storage already has.
 */
export type UploadTarget =
  | { purpose: "resume" }
  | { purpose: "mba_document"; itemId: string }
  | { purpose: "prompt_image"; promptId: string }
  | { purpose: "lesson_asset"; assetKind: "video" | "audio" | "pdf" | "file"; lessonId: string };

export type UploadProgress = { sentBytes: number; totalBytes: number; percent: number };

export type UploadResult = { uploadId: string; contentType: string; sizeBytes: number };

export type UploadOptions = {
  onProgress?: (progress: UploadProgress) => void;
  signal?: AbortSignal;
};

const PARALLEL_PARTS = 3;
const PART_ATTEMPTS = 4;
const STORE_PREFIX = "wz_upload:";

type Part = { part_number: number; size_bytes: number; offset_bytes: number; url: string };

export class UploadCancelled extends Error {
  constructor() {
    super("Upload cancelled.");
    this.name = "UploadCancelled";
  }
}

/** How long an unfinished upload is remembered. After this it starts again. */
export const RESUME_TTL_MS = 24 * 60 * 60 * 1000;

type Remembered = { id: string; at: number };

/**
 * Identifies "the same file for the same place", so a later try can continue.
 * The key is a SHA-256 digest, so the file's name is never written to browser
 * storage. Null when the browser cannot hash (resume is then skipped).
 */
export async function resumeKey(file: File, target: UploadTarget): Promise<string | null> {
  const place =
    target.purpose === "resume"
      ? "resume"
      : target.purpose === "mba_document"
        ? `mba:${target.itemId}`
        : target.purpose === "prompt_image"
          ? `prompt:${target.promptId}`
          : `${target.lessonId}:${target.assetKind}`;
  const tuple = JSON.stringify([place, file.name, file.size, file.lastModified]);
  try {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(tuple));
    const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    return `${STORE_PREFIX}${hex}`;
  } catch {
    return null;
  }
}

function parseRemembered(raw: string | null, now: number): Remembered | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<Remembered> | null;
    if (
      value &&
      typeof value.id === "string" &&
      value.id.length > 0 &&
      value.id.length <= 100 &&
      typeof value.at === "number" &&
      Number.isFinite(value.at) &&
      value.at <= now &&
      now - value.at < RESUME_TTL_MS
    ) {
      return { id: value.id, at: value.at };
    }
  } catch {
    // An old or damaged entry: treated as absent.
  }
  return null;
}

/** Runs `visit` for every remembered upload; entries it returns true for are removed. */
function sweep(visit: (key: string, raw: string | null) => boolean): void {
  try {
    const store = window.localStorage;
    const doomed: string[] = [];
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i);
      if (key?.startsWith(STORE_PREFIX) && visit(key, store.getItem(key))) doomed.push(key);
    }
    for (const key of doomed) store.removeItem(key);
  } catch {
    // Storage can be unavailable (private mode). There is then nothing to remove.
  }
}

/** Removes remembered uploads that are too old or not in the current format. */
export function purgeStaleUploads(now: number = Date.now()): void {
  sweep((_key, raw) => parseRemembered(raw, now) === null);
}

/**
 * Forgets every unfinished upload this browser remembers. Called on sign-out
 * and when the login page opens, so the next account on this browser starts clean.
 */
export function forgetUploads(): void {
  sweep(() => true);
}

function remember(key: string | null, uploadId: string | null): void {
  if (!key) return;
  try {
    if (uploadId) {
      const value: Remembered = { id: uploadId, at: Date.now() };
      window.localStorage.setItem(key, JSON.stringify(value));
    } else {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Storage can be unavailable (private mode). Resume is then simply skipped.
  }
}

function recall(key: string | null): string | null {
  if (!key) return null;
  try {
    const found = parseRemembered(window.localStorage.getItem(key), Date.now());
    if (!found) window.localStorage.removeItem(key);
    return found?.id ?? null;
  } catch {
    return null;
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function putPart(
  url: string,
  body: Blob,
  onSent: (bytes: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const done = () => signal?.removeEventListener("abort", abort);
    xhr.open("PUT", url);
    xhr.upload.onprogress = (event) => onSent(event.loaded);
    xhr.onload = () => {
      done();
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new ApiError(xhr.status, null));
    };
    xhr.onerror = () => {
      done();
      reject(new NetworkError());
    };
    xhr.onabort = () => {
      done();
      reject(new UploadCancelled());
    };
    signal?.addEventListener("abort", abort);
    xhr.send(body);
  });
}

async function findResumable(
  key: string | null,
  file: File,
): Promise<{ uploadId: string; partCount: number; have: Map<number, number> } | null> {
  const uploadId = recall(key);
  if (!uploadId) return null;
  try {
    const status = await unwrap(
      api.GET("/api/v1/uploads/{upload_id}", { params: { path: { upload_id: uploadId } } }),
    );
    if (status.status !== "initiated" || status.size_bytes !== file.size) throw new Error("stale");
    return {
      uploadId,
      partCount: status.part_count,
      have: new Map(status.parts.map((p) => [p.part_number, p.size_bytes])),
    };
  } catch {
    remember(key, null);
    return null;
  }
}

export async function uploadFile(
  file: File,
  target: UploadTarget,
  { onProgress, signal }: UploadOptions = {},
): Promise<UploadResult> {
  purgeStaleUploads();
  const key = await resumeKey(file, target);
  const throwIfCancelled = () => {
    if (signal?.aborted) throw new UploadCancelled();
  };

  let resumed = await findResumable(key, file);
  if (!resumed) {
    const started = await unwrap(
      api.POST("/api/v1/uploads", {
        body: {
          purpose: target.purpose,
          filename: file.name,
          content_type: file.type || "application/octet-stream",
          size_bytes: file.size,
          ...(target.purpose === "lesson_asset"
            ? { asset_kind: target.assetKind, lesson_id: target.lessonId }
            : {}),
        },
      }),
    );
    remember(key, started.upload_id);
    resumed = { uploadId: started.upload_id, partCount: started.part_count, have: new Map() };
  }
  const { uploadId, partCount } = resumed;

  // Bytes confirmed by storage, plus bytes in flight per part.
  let confirmed = [...resumed.have.values()].reduce((a, b) => a + b, 0);
  const inFlight = new Map<number, number>();
  const report = () => {
    const flying = [...inFlight.values()].reduce((a, b) => a + b, 0);
    const sentBytes = Math.min(file.size, confirmed + flying);
    onProgress?.({
      sentBytes,
      totalBytes: file.size,
      percent: file.size ? Math.floor((sentBytes / file.size) * 100) : 100,
    });
  };

  const partUrls = async (numbers: number[]): Promise<Part[]> => {
    const answer = await unwrap(
      api.POST("/api/v1/uploads/{upload_id}/parts", {
        params: { path: { upload_id: uploadId } },
        body: { part_numbers: numbers },
      }),
    );
    return answer.parts;
  };

  const sendPart = async (number: number): Promise<void> => {
    for (let attempt = 1; ; attempt += 1) {
      throwIfCancelled();
      try {
        // A fresh address every try: an old one may have expired.
        const [part] = await partUrls([number]);
        if (!part) throw new ApiError(500, null);
        const slice = file.slice(part.offset_bytes, part.offset_bytes + part.size_bytes);
        await putPart(
          part.url,
          slice,
          (bytes) => {
            inFlight.set(number, bytes);
            report();
          },
          signal,
        );
        inFlight.delete(number);
        confirmed += part.size_bytes;
        report();
        return;
      } catch (error) {
        inFlight.delete(number);
        report();
        if (error instanceof UploadCancelled) throw error;
        const retryable =
          error instanceof NetworkError ||
          (error instanceof ApiError && (error.status === 403 || error.status >= 500));
        if (!retryable || attempt >= PART_ATTEMPTS) throw error;
        await wait(500 * 2 ** attempt);
      }
    }
  };

  const sendMissing = async (have: Set<number>): Promise<void> => {
    const queue: number[] = [];
    for (let n = 1; n <= partCount; n += 1) if (!have.has(n)) queue.push(n);
    const worker = async () => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
        await sendPart(next);
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL_PARTS, queue.length) }, worker));
  };

  report();
  await sendMissing(new Set(resumed.have.keys()));

  for (let round = 1; ; round += 1) {
    throwIfCancelled();
    try {
      const done = await unwrap(
        api.POST("/api/v1/uploads/{upload_id}/complete", {
          params: { path: { upload_id: uploadId } },
        }),
      );
      remember(key, null);
      return { uploadId, contentType: done.content_type, sizeBytes: done.size_bytes };
    } catch (error) {
      if (error instanceof ApiError && error.code === "upload_incomplete" && round < 3) {
        // Storage is missing some parts: ask which, and send only those.
        const status = await unwrap(
          api.GET("/api/v1/uploads/{upload_id}", { params: { path: { upload_id: uploadId } } }),
        );
        confirmed = status.parts.reduce((a, p) => a + p.size_bytes, 0);
        await sendMissing(new Set(status.parts.map((p) => p.part_number)));
        continue;
      }
      // Rejected files are already deleted by the API; forget them here too.
      if (error instanceof ApiError && !error.retryable) remember(key, null);
      throw error;
    }
  }
}

/**
 * Removes a started or finished-but-unused upload, so no file is left behind.
 * The browser's note of it goes too, whether or not the API call succeeds.
 */
export async function discardUpload(uploadId: string): Promise<void> {
  sweep((_key, raw) => parseRemembered(raw, Date.now())?.id === uploadId);
  await unwrap(
    api.DELETE("/api/v1/uploads/{upload_id}", { params: { path: { upload_id: uploadId } } }),
  );
}
