"use client";

import { FileUp, RotateCw, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, fieldDescribedBy } from "@/components/ui/field";
import { Progress } from "@/components/ui/progress";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { notRealFileMessage } from "@/lib/uploads/problems";
import { discardUpload } from "@/lib/uploads/upload";
import { useUpload } from "@/lib/uploads/use-upload";

import { leaveIfDeviceError } from "../home/access";
import { formatBytes } from "../home/format";

import { submissionProblem } from "./linkedin-form";

export const RESUME_MAX_BYTES = 5 * 1024 * 1024;
const HINT = "PDF or DOCX, up to 5 MB.";

/**
 * A first look at the chosen file, so an obvious mistake is caught before any
 * data is used. It is a convenience: the server checks the real type and size
 * of what arrives and refuses anything else.
 */
export function resumeFileProblem(file: { name: string; size: number }): string | null {
  if (!/\.(pdf|docx)$/i.test(file.name)) return "Choose a PDF or DOCX file.";
  if (file.size > RESUME_MAX_BYTES) return "This file is larger than 5 MB. Choose a smaller one.";
  if (file.size === 0) return "This file is empty. Choose another one.";
  return null;
}

/** Plain words for the reasons the server gives for refusing a resume. */
export function resumeProblem(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "storage_not_configured" || error.code === "storage_unavailable") {
      return "Uploads are not available yet. Please try again later.";
    }
    if (error.code === "file_type_mismatch") return notRealFileMessage("resume");
    if (error.code === "file_type_not_allowed") {
      return "That type of file is not accepted. Upload a PDF or DOCX file.";
    }
    if (error.code === "file_size_not_allowed") {
      return "That file is too large. The limit is 5 MB.";
    }
  }
  return submissionProblem(error);
}

/** The same, for the upload step, which reports the API's error code. */
export function uploadProblem(code: string | null, message: string): string {
  switch (code) {
    case "storage_not_configured":
    case "storage_unavailable":
      return "Uploads are not available yet. Please try again later.";
    case "file_type_mismatch":
      return notRealFileMessage("resume");
    case "file_type_not_allowed":
      return "That type of file is not accepted. Upload a PDF or DOCX file.";
    case "file_size_not_allowed":
      return "That file is too large. The limit is 5 MB.";
    default:
      return message;
  }
}

/**
 * Upload a resume, then send it for review. The upload shows progress and can
 * be cancelled or retried (a retry continues from what was already sent). If
 * the review request is then refused, the uploaded file is thrown away.
 */
export function ResumeUploader() {
  const router = useRouter();
  const toast = useToast();
  const upload = useUpload();
  const input = useRef<HTMLInputElement | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const clear = () => {
    setFile(null);
    if (input.current) input.current.value = "";
  };

  function choose(chosen: File | null) {
    upload.reset();
    setProblem(null);
    setFile(chosen);
  }

  async function send(chosen: File) {
    setProblem(null);
    const result = await upload.start(chosen, { purpose: "resume" });
    if (!result) return; // Failed or cancelled: the upload state says which.
    setSubmitting(true);
    try {
      await unwrap(api.POST("/api/v1/reviews/resume", { body: { upload_id: result.uploadId } }));
      toast.success("Resume sent. A trainer will review it.");
      upload.reset();
      clear();
      router.refresh();
    } catch (error) {
      // Do not leave an unused file behind. The API also does this itself.
      discardUpload(result.uploadId).catch(() => {});
      upload.reset();
      if (leaveIfDeviceError(error)) return;
      setProblem(resumeProblem(error));
    } finally {
      setSubmitting(false);
    }
  }

  const { state } = upload;
  const uploading = state.phase === "uploading";
  const busy = uploading || submitting;
  const fileError = file ? resumeFileProblem(file) : null;

  return (
    <div className="flex flex-col gap-4">
      {problem ? <Alert tone="danger">{problem}</Alert> : null}

      <Field id="resume-file" label="Your resume" hint={HINT} error={fileError ?? undefined}>
        <input
          ref={input}
          id="resume-file"
          type="file"
          accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          disabled={busy}
          aria-invalid={fileError ? true : undefined}
          aria-describedby={fieldDescribedBy("resume-file", HINT, fileError ?? undefined)}
          onChange={(event) => choose(event.target.files?.[0] ?? null)}
          className="border-border-strong bg-surface text-text file:bg-surface-2 file:text-text block min-h-11 w-full rounded-md border text-sm file:mr-3 file:h-11 file:cursor-pointer file:border-0 file:px-4 file:font-medium disabled:opacity-60"
        />
      </Field>

      {file && !fileError && state.phase === "idle" && !submitting ? (
        <p className="text-muted text-sm break-all">
          {file.name} · {formatBytes(file.size)}
        </p>
      ) : null}

      {uploading ? (
        <div className="flex flex-col gap-2">
          <Progress value={state.progress.percent} label={`Uploading ${state.fileName}`} />
          <div className="flex items-center justify-between gap-3">
            <p className="text-muted text-sm" aria-hidden="true">
              Uploading… {state.progress.percent}%
            </p>
            <Button variant="secondary" size="sm" className="h-11" onClick={upload.cancel}>
              <X aria-hidden="true" />
              Cancel
            </Button>
          </div>
        </div>
      ) : null}

      {submitting ? (
        <p role="status" className="text-muted text-sm">
          Uploaded. Sending it for review…
        </p>
      ) : null}

      {state.phase === "error" ? (
        <Alert tone="danger" title="The upload did not finish">
          <p>{uploadProblem(state.code, state.message)}</p>
          {state.canRetry && file ? (
            <Button variant="secondary" className="mt-2" onClick={() => void send(file)}>
              <RotateCw aria-hidden="true" />
              Try again
            </Button>
          ) : null}
        </Alert>
      ) : null}

      {state.phase !== "error" ? (
        <div>
          <Button
            disabled={!file || Boolean(fileError)}
            loading={busy}
            onClick={() => (file ? void send(file) : undefined)}
          >
            <FileUp aria-hidden="true" />
            Upload and send for review
          </Button>
        </div>
      ) : null}
    </div>
  );
}
