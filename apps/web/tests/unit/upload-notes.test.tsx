import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ForgetUploads } from "@/features/auth/forget-uploads";
import { uploadProblem } from "@/features/reviews/resume-uploader";
import {
  discardUpload,
  forgetUploads,
  purgeStaleUploads,
  RESUME_TTL_MS,
  resumeKey,
  uploadFile,
} from "@/lib/uploads/upload";

const calls = vi.hoisted(() => ({
  GET: vi.fn(),
  POST: vi.fn(),
  DELETE: vi.fn(),
}));
vi.mock("@/lib/api/client", () => ({
  api: calls,
  unwrap: async (request: Promise<{ data?: unknown; error?: unknown }>) => {
    const result = await request;
    if (result.error) throw result.error;
    return result.data;
  },
}));

const file = (name = "Asha Verma CV.pdf") =>
  new File(["hello"], name, { type: "application/pdf", lastModified: 1_700_000_000_000 });
const keys = () =>
  Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).sort();

beforeEach(() => {
  localStorage.clear();
  for (const fn of Object.values(calls)) fn.mockReset();
});

describe("the note of an unfinished upload", () => {
  it("is keyed by a digest: the file name never reaches browser storage", async () => {
    const key = await resumeKey(file(), { purpose: "resume" });
    expect(key).toMatch(/^wz_upload:[0-9a-f]{64}$/);
    expect(key).not.toMatch(/Asha|Verma|CV|pdf/i);
    // Same file and place: same key. Another file or place: another key.
    expect(await resumeKey(file(), { purpose: "resume" })).toBe(key);
    expect(await resumeKey(file("other.pdf"), { purpose: "resume" })).not.toBe(key);
    expect(
      await resumeKey(file(), { purpose: "lesson_asset", assetKind: "pdf", lessonId: "l1" }),
    ).not.toBe(key);
  });

  it("stores only an id and a time, and nothing readable about the file", async () => {
    calls.POST.mockImplementation(async (path: string) => {
      if (path === "/api/v1/uploads") return { data: { upload_id: "up-1", part_count: 0 } };
      throw new Error("stop here");
    });
    await expect(uploadFile(file(), { purpose: "resume" })).rejects.toThrow("stop here");
    expect(keys()).toHaveLength(1);
    const stored = JSON.parse(localStorage.getItem(keys()[0]!)!) as Record<string, unknown>;
    expect(Object.keys(stored).sort()).toEqual(["at", "id"]);
    expect(stored.id).toBe("up-1");
    expect(JSON.stringify(localStorage)).not.toMatch(/Asha|Verma/);
  });

  it("is ignored and deleted when it is older than 24 hours", async () => {
    const key = (await resumeKey(file(), { purpose: "resume" }))!;
    localStorage.setItem(key, JSON.stringify({ id: "old", at: Date.now() - RESUME_TTL_MS - 1 }));
    calls.POST.mockImplementation(async (path: string) => {
      if (path === "/api/v1/uploads") return { data: { upload_id: "new", part_count: 0 } };
      throw new Error("stop here");
    });
    await expect(uploadFile(file(), { purpose: "resume" })).rejects.toThrow("stop here");
    // The old upload was never asked about; a new one was started instead.
    expect(calls.GET).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem(key)!).id).toBe("new");
  });

  it("continues a recent one", async () => {
    const key = (await resumeKey(file(), { purpose: "resume" }))!;
    localStorage.setItem(key, JSON.stringify({ id: "recent", at: Date.now() - 60_000 }));
    calls.GET.mockResolvedValue({
      data: { status: "initiated", size_bytes: 5, part_count: 0, parts: [] },
    });
    calls.POST.mockResolvedValue({ data: { content_type: "application/pdf", size_bytes: 5 } });
    const done = await uploadFile(file(), { purpose: "resume" });
    expect(done.uploadId).toBe("recent");
    // Finished: nothing is left behind.
    expect(keys()).toEqual([]);
  });

  it("purges stale, legacy and damaged entries when any upload starts, and leaves other keys alone", () => {
    const now = Date.now();
    localStorage.setItem("wz_upload:fresh", JSON.stringify({ id: "a", at: now - 1000 }));
    localStorage.setItem("wz_upload:stale", JSON.stringify({ id: "b", at: now - RESUME_TTL_MS }));
    localStorage.setItem("wz_upload:resume:Asha CV.pdf:5:1", "legacy-upload-id");
    localStorage.setItem("wz_upload:broken", "{not json");
    localStorage.setItem("wz_upload:future", JSON.stringify({ id: "c", at: now + 60_000 }));
    localStorage.setItem("theme", "dark");
    purgeStaleUploads(now);
    expect(keys()).toEqual(["theme", "wz_upload:fresh"]);
  });

  it("is deleted when the upload is discarded, even if the API call fails", async () => {
    localStorage.setItem("wz_upload:one", JSON.stringify({ id: "gone", at: Date.now() }));
    localStorage.setItem("wz_upload:two", JSON.stringify({ id: "kept", at: Date.now() }));
    calls.DELETE.mockResolvedValue({ error: new Error("offline") });
    await expect(discardUpload("gone")).rejects.toThrow("offline");
    expect(keys()).toEqual(["wz_upload:two"]);
  });

  it("forgetUploads removes every upload note and nothing else", () => {
    localStorage.setItem("wz_upload:one", JSON.stringify({ id: "a", at: Date.now() }));
    localStorage.setItem("wz_upload:two", "anything");
    localStorage.setItem("theme", "dark");
    forgetUploads();
    expect(keys()).toEqual(["theme"]);
  });

  it("the login page forgets them as it opens", () => {
    localStorage.setItem("wz_upload:one", JSON.stringify({ id: "a", at: Date.now() }));
    const { container } = render(<ForgetUploads />);
    expect(container).toBeEmptyDOMElement();
    expect(keys()).toEqual([]);
  });
});

describe("upload failures in plain words", () => {
  it("goes by the error code, not the wording of the message", () => {
    expect(uploadProblem("storage_not_configured", "x")).toMatch(/not available yet/);
    expect(uploadProblem("storage_unavailable", "x")).toMatch(/not available yet/);
    expect(uploadProblem("file_type_not_allowed", "x")).toMatch(/PDF or DOCX/);
    expect(uploadProblem("file_size_not_allowed", "x")).toMatch(/5 MB/);
    // A message that merely sounds like one of those is passed through unchanged.
    expect(uploadProblem("something_else", "This is too large a problem.")).toBe(
      "This is too large a problem.",
    );
    expect(uploadProblem(null, "The upload failed. Please try again.")).toBe(
      "The upload failed. Please try again.",
    );
  });
});
