"use client";

import { useCallback, useRef, useState } from "react";

import { ApiError } from "@/lib/api/errors";

import {
  UploadCancelled,
  uploadFile,
  type UploadProgress,
  type UploadResult,
  type UploadTarget,
} from "./upload";

export type UploadState =
  | { phase: "idle" }
  | { phase: "uploading"; fileName: string; progress: UploadProgress }
  | { phase: "done"; fileName: string; result: UploadResult }
  | { phase: "error"; fileName: string; message: string; code: string | null; canRetry: boolean };

/**
 * Upload state for one file picker. `start` resolves with the finished upload
 * or null (failed or cancelled); the state says which, for the screen.
 * Starting again with the same file continues where it stopped.
 */
export function useUpload() {
  const [state, setState] = useState<UploadState>({ phase: "idle" });
  const controller = useRef<AbortController | null>(null);

  const start = useCallback(
    async (file: File, target: UploadTarget): Promise<UploadResult | null> => {
      controller.current?.abort();
      const mine = new AbortController();
      controller.current = mine;
      const fileName = file.name;
      setState({
        phase: "uploading",
        fileName,
        progress: { sentBytes: 0, totalBytes: file.size, percent: 0 },
      });
      try {
        const result = await uploadFile(file, target, {
          signal: mine.signal,
          onProgress: (progress) => {
            if (!mine.signal.aborted) setState({ phase: "uploading", fileName, progress });
          },
        });
        setState({ phase: "done", fileName, result });
        return result;
      } catch (error) {
        if (error instanceof UploadCancelled) {
          if (controller.current === mine) setState({ phase: "idle" });
          return null;
        }
        const known = error instanceof ApiError;
        setState({
          phase: "error",
          fileName,
          message: known ? error.message : "The upload failed. Please try again.",
          code: known ? error.code : null,
          canRetry: !known || error.retryable,
        });
        return null;
      }
    },
    [],
  );

  const cancel = useCallback(() => {
    controller.current?.abort();
    controller.current = null;
    setState({ phase: "idle" });
  }, []);

  const reset = useCallback(() => setState({ phase: "idle" }), []);

  return { state, start, cancel, reset };
}
