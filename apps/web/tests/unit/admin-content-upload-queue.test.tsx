import { describe, expect, it, vi } from "vitest";

import type { Asset } from "@/features/admin/content/data";
import {
  UploadQueue,
  describeUploadError,
  kindOfFile,
  titleFromFilename,
  type UploadQueueDeps,
} from "@/features/admin/content/upload-queue";
import { ApiError, NetworkError } from "@/lib/api/errors";
import { UploadCancelled, type UploadOptions, type UploadResult } from "@/lib/uploads/upload";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const asset = (id: string, title: string): Asset => ({
  id,
  lesson_id: "lesson-1",
  kind: "video",
  title,
  filename: `${title}.mp4`,
  content_type: "video/mp4",
  size_bytes: 10,
  duration_seconds: 95,
  external_url: null,
  sort_order: 1,
});

const video = (name = "Unit 1.mp4") => new File(["0123456789"], name, { type: "video/mp4" });
const result = (uploadId: string): UploadResult => ({
  uploadId,
  contentType: "video/mp4",
  sizeBytes: 10,
});

/** A queue whose collaborators are all controlled by the test. */
function setup() {
  const uploads: {
    file: File;
    options: UploadOptions;
    done: ReturnType<typeof deferred<UploadResult>>;
  }[] = [];
  const deps = {
    upload: vi.fn((file: File, _target, options: UploadOptions) => {
      const done = deferred<UploadResult>();
      options.signal?.addEventListener("abort", () => done.reject(new UploadCancelled()));
      uploads.push({ file, options, done });
      return done.promise;
    }),
    attach: vi.fn(async (_lessonId: string, body: { upload_id: string; title: string }) =>
      asset(`asset-${body.upload_id}`, body.title),
    ),
    discard: vi.fn(async () => undefined),
    readDuration: vi.fn(async () => 95),
  } satisfies UploadQueueDeps;
  const onAttached = vi.fn();
  const queue = new UploadQueue("lesson-1", deps, onAttached);
  const statuses = () => queue.getSnapshot().map((item) => item.status);
  return { queue, deps, uploads, onAttached, statuses };
}

describe("UploadQueue", () => {
  it("uploads with progress, reads the length, attaches, and reports the new file", async () => {
    const { queue, deps, uploads, onAttached, statuses } = setup();
    const changes = vi.fn();
    queue.subscribe(changes);

    queue.add([video()]);
    expect(statuses()).toEqual(["uploading"]);
    expect(deps.upload).toHaveBeenCalledWith(
      expect.any(File),
      { purpose: "lesson_asset", assetKind: "video", lessonId: "lesson-1" },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    uploads[0]!.options.onProgress?.({ sentBytes: 4, totalBytes: 10, percent: 40 });
    expect(queue.getSnapshot()[0]).toMatchObject({ percent: 40, sentBytes: 4, totalBytes: 10 });
    expect(queue.busy).toBe(true);

    uploads[0]!.done.resolve(result("up-1"));
    await vi.waitFor(() => expect(statuses()).toEqual(["done"]));

    expect(deps.readDuration).toHaveBeenCalledWith(expect.any(File), "video");
    expect(deps.attach).toHaveBeenCalledWith("lesson-1", {
      upload_id: "up-1",
      title: "Unit 1",
      duration_seconds: 95,
    });
    expect(onAttached).toHaveBeenCalledWith(expect.objectContaining({ id: "asset-up-1" }));
    expect(deps.discard).not.toHaveBeenCalled();
    expect(queue.busy).toBe(false);
    expect(changes).toHaveBeenCalled();
  });

  it("sends files one after another, in the order they were chosen", async () => {
    const { queue, deps, uploads, statuses } = setup();
    queue.add([video("a.mp4"), video("b.mp4")]);
    expect(statuses()).toEqual(["uploading", "queued"]);
    expect(deps.upload).toHaveBeenCalledTimes(1);

    uploads[0]!.done.resolve(result("up-a"));
    await vi.waitFor(() => expect(statuses()).toEqual(["done", "uploading"]));
    expect(uploads[1]!.file.name).toBe("b.mp4");

    uploads[1]!.done.resolve(result("up-b"));
    await vi.waitFor(() => expect(statuses()).toEqual(["done", "done"]));
  });

  it("marks a dropped connection as failed and continues on retry", async () => {
    const { queue, deps, uploads, statuses } = setup();
    queue.add([video()]);
    uploads[0]!.done.reject(new NetworkError());
    await vi.waitFor(() => expect(statuses()).toEqual(["failed"]));
    const failed = queue.getSnapshot()[0]!;
    expect(failed.problem).toMatchObject({ code: "network_error", canRetry: true });
    expect(deps.attach).not.toHaveBeenCalled();
    expect(deps.discard).not.toHaveBeenCalled();

    queue.retry(failed.id);
    expect(statuses()).toEqual(["uploading"]);
    expect(queue.getSnapshot()[0]!.problem).toBeNull();
    expect(uploads[1]!.file).toBe(uploads[0]!.file);

    uploads[1]!.done.resolve(result("up-2"));
    await vi.waitFor(() => expect(statuses()).toEqual(["done"]));
  });

  it("discards the uploaded file when it cannot be added to the lesson", async () => {
    const { queue, deps, uploads, onAttached, statuses } = setup();
    deps.attach.mockRejectedValueOnce(
      new ApiError(409, { code: "upload_state", message: "This upload cannot be used." }),
    );
    queue.add([video()]);
    uploads[0]!.done.resolve(result("up-9"));
    await vi.waitFor(() => expect(statuses()).toEqual(["failed"]));

    expect(deps.discard).toHaveBeenCalledWith("up-9");
    expect(onAttached).not.toHaveBeenCalled();
    expect(queue.getSnapshot()[0]!.problem).toMatchObject({ code: "upload_state", canRetry: true });
  });

  it("still fails cleanly when discarding fails too", async () => {
    const { queue, deps, uploads, statuses } = setup();
    deps.attach.mockRejectedValueOnce(new ApiError(500, null));
    deps.discard.mockRejectedValueOnce(new ApiError(409, null));
    queue.add([video("a.mp4"), video("b.mp4")]);
    uploads[0]!.done.resolve(result("up-1"));
    await vi.waitFor(() => expect(statuses()).toEqual(["failed", "uploading"]));
  });

  it("does not offer a retry for a file the server will never accept", async () => {
    const { queue, uploads, statuses } = setup();
    queue.add([video()]);
    uploads[0]!.done.reject(
      new ApiError(422, { code: "file_type_mismatch", message: "Content does not match." }),
    );
    await vi.waitFor(() => expect(statuses()).toEqual(["failed"]));
    const item = queue.getSnapshot()[0]!;
    expect(item.problem?.canRetry).toBe(false);
    queue.remove(item.id);
    expect(queue.getSnapshot()).toEqual([]);
  });

  it("cancels the running upload, then carries on with the next file", async () => {
    const { queue, deps, uploads, statuses } = setup();
    queue.add([video("a.mp4"), video("b.mp4")]);
    queue.cancel(queue.getSnapshot()[0]!.id);
    await vi.waitFor(() => expect(statuses()).toEqual(["cancelled", "uploading"]));
    expect(uploads[0]!.options.signal?.aborted).toBe(true);
    expect(deps.discard).not.toHaveBeenCalled();

    // A cancelled file can be continued: it queues again behind the running one.
    queue.retry(queue.getSnapshot()[0]!.id);
    expect(statuses()).toEqual(["queued", "uploading"]);
  });

  it("cancels a waiting file without touching the running one", () => {
    const { queue, uploads, statuses } = setup();
    queue.add([video("a.mp4"), video("b.mp4")]);
    queue.cancel(queue.getSnapshot()[1]!.id);
    expect(statuses()).toEqual(["uploading", "cancelled"]);
    expect(uploads[0]!.options.signal?.aborted).toBe(false);
  });

  it("keeps busy files when asked to remove them, and clears finished ones", async () => {
    const { queue, uploads, statuses } = setup();
    queue.add([video("a.mp4"), video("b.mp4")]);
    queue.remove(queue.getSnapshot()[0]!.id);
    expect(statuses()).toEqual(["uploading", "queued"]);
    uploads[0]!.done.resolve(result("up-a"));
    await vi.waitFor(() => expect(statuses()).toEqual(["done", "uploading"]));
    queue.clearFinished();
    expect(statuses()).toEqual(["uploading"]);
  });

  it("stops when the editor closes and starts no more files", async () => {
    const { queue, deps, statuses } = setup();
    queue.add([video("a.mp4"), video("b.mp4")]);
    queue.dispose();
    await vi.waitFor(() => expect(statuses()).toEqual(["cancelled", "queued"]));
    expect(deps.upload).toHaveBeenCalledTimes(1);
    queue.activate();
    expect(statuses()).toEqual(["cancelled", "uploading"]);
  });

  it("attaches documents without reading a length", async () => {
    const { queue, deps, uploads, statuses } = setup();
    queue.add([new File(["%PDF"], "Notes.pdf", { type: "application/pdf" })]);
    uploads[0]!.done.resolve(result("up-pdf"));
    await vi.waitFor(() => expect(statuses()).toEqual(["done"]));
    expect(deps.readDuration).not.toHaveBeenCalled();
    expect(deps.attach).toHaveBeenCalledWith("lesson-1", {
      upload_id: "up-pdf",
      title: "Notes",
      duration_seconds: null,
    });
  });
});

describe("upload helpers", () => {
  it("works out the kind of a file", () => {
    expect(kindOfFile({ name: "a.mp4", type: "video/mp4" })).toBe("video");
    expect(kindOfFile({ name: "a.mp3", type: "audio/mpeg" })).toBe("audio");
    expect(kindOfFile({ name: "a.pdf", type: "application/pdf" })).toBe("pdf");
    expect(kindOfFile({ name: "a.docx", type: "application/msword" })).toBe("file");
    expect(kindOfFile({ name: "talk.WEBM", type: "" })).toBe("video");
    expect(kindOfFile({ name: "mystery", type: "" })).toBe("file");
  });

  it("makes a title from a file name", () => {
    expect(titleFromFilename("Unit 3 - Tenses.mp4")).toBe("Unit 3 - Tenses");
    expect(titleFromFilename(".mp4")).toBe(".mp4");
    expect(titleFromFilename("x".repeat(300) + ".pdf")).toHaveLength(200);
  });

  it("explains refusals in plain words", () => {
    const refusal = (code: string, status = 422) =>
      describeUploadError(new ApiError(status, { code, message: "server text" }), "video");
    expect(refusal("file_type_not_allowed")).toMatchObject({
      canRetry: false,
      message: expect.stringContaining("MP4 or WebM"),
    });
    expect(refusal("file_size_not_allowed")).toMatchObject({
      canRetry: false,
      message: expect.stringContaining("2 GB"),
    });
    expect(refusal("file_type_mismatch").message).toBe(
      "This file is not a real video. Choose an MP4 or WebM file.",
    );
    expect(
      describeUploadError(new ApiError(422, { code: "file_type_mismatch", message: "x" }), "pdf")
        .message,
    ).toBe("This file is not a real PDF. Choose a PDF file.");
    expect(refusal("storage_not_configured", 503)).toMatchObject({
      canRetry: true,
      message: "File storage is not connected yet.",
    });
    expect(refusal("upload_state", 409).canRetry).toBe(true);
    expect(refusal("something_else", 500).message).toBe("server text");
    expect(describeUploadError(new Error("boom"), "pdf").canRetry).toBe(true);
  });
});
