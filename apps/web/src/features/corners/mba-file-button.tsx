"use client";

import { FileText } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { isMbaFileLink } from "@/lib/security";

import { leaveIfDeviceError } from "../home/access";

/**
 * Opens a case study's or a presentation's PDF in a new tab. The link is made
 * at the click because it lasts a few minutes; the tab is opened first, while
 * the browser still counts it as the person's own click.
 */
export function MbaFileButton({
  kind,
  id,
  title,
  label = "Open PDF",
}: {
  kind: "case-studies" | "presentations";
  id: string;
  title: string;
  label?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function open() {
    setBusy(true);
    setProblem(null);
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    try {
      const link = await unwrap(
        api.POST("/api/v1/mba/{kind}/{item_id}/document-link", {
          params: { path: { kind, item_id: id } },
        }),
      );
      // Only a file link on our own site is ever opened; anything else is refused.
      if (!isMbaFileLink(link.url)) throw new ApiError(502, null);
      if (tab) tab.location.replace(link.url);
      else window.location.assign(link.url);
    } catch (error) {
      tab?.close();
      if (leaveIfDeviceError(error)) return;
      setProblem(
        error instanceof ApiError && (error.kind === "forbidden" || error.kind === "not_found")
          ? "This file is not available to you any more."
          : error instanceof ApiError && error.code === "storage_not_configured"
            ? "Files cannot be opened yet. Please try again later."
            : "We could not open this file. Check your connection and try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col items-start gap-1.5">
      <Button
        variant="secondary"
        size="sm"
        loading={busy}
        aria-label={`${label}: ${title} (opens in a new tab)`}
        onClick={() => void open()}
      >
        <FileText aria-hidden="true" />
        {label}
      </Button>
      {problem ? (
        <p role="alert" className="text-danger text-sm">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
