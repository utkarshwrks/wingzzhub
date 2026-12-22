"use client";

import { useMutation } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader, CardTitle } from "@/components/ui/card";
import { api, unwrap } from "@/lib/api/client";

import { codeOf, messageOf } from "./shared/api-errors";
import { plural } from "./shared/format";

/** Removes uploads that were started but never added to a lesson, and shows what was removed. */
export function CleanupUploads() {
  const cleanup = useMutation({
    mutationFn: () => unwrap(api.POST("/api/v1/admin/uploads/cleanup")),
  });
  const result = cleanup.data;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Unused uploads</CardTitle>
      </CardHeader>
      <CardBody className="flex flex-col gap-3">
        <p className="text-muted text-sm">
          Uploads that were started more than a day ago and never added to a lesson take up storage.
          Cleaning up removes them. It is safe at any time: files in lessons and uploads started in
          the last hour are never touched.
        </p>
        {result ? (
          <Alert tone="success" title="Clean-up finished">
            {result.discarded === 0 && result.deleted === 0
              ? "There was nothing to remove."
              : `${plural(result.discarded, "unused upload")} cancelled and ${plural(result.deleted, "file")} removed from storage.`}{" "}
            {result.remaining > 0
              ? `${plural(result.remaining, "file")} could not be removed yet. Run the clean-up again later.`
              : null}
          </Alert>
        ) : null}
        {cleanup.isError ? (
          <Alert tone={codeOf(cleanup.error) === "storage_not_configured" ? "warning" : "danger"}>
            {codeOf(cleanup.error) === "storage_not_configured"
              ? "File storage is not connected yet, so there is nothing to clean up."
              : messageOf(cleanup.error)}
          </Alert>
        ) : null}
        <div>
          <Button variant="secondary" loading={cleanup.isPending} onClick={() => cleanup.mutate()}>
            <Trash2 aria-hidden="true" />
            Clean up unused uploads
          </Button>
        </div>
      </CardBody>
    </Card>
  );
}
