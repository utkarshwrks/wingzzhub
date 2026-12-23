"use client";

import { FileText, Headphones, Link2, Paperclip, Video } from "lucide-react";
import dynamic from "next/dynamic";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/state";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";
import { isMediaLink } from "@/lib/security";

import { leaveIfDeviceError } from "../home/access";
import { ExternalLink } from "../home/external-link";
import { formatBytes, formatDuration } from "../home/format";

import type { Viewer } from "./media-player";

type AssetInfo = components["schemas"]["AssetInfo"];

// The player is only downloaded on lessons that have a video or audio file.
const MediaPlayer = dynamic(() => import("./media-player"), {
  ssr: false,
  loading: () => <Skeleton className="aspect-video w-full" />,
});

const ICONS = { video: Video, audio: Headphones, pdf: FileText, file: Paperclip, link: Link2 };

/**
 * Opens a PDF or other file in a new tab. The link is made at the moment of
 * the click because it only lasts a few minutes. The tab is opened first,
 * while the browser still counts it as the student's own click, and pointed
 * at the file once the link arrives.
 */
function FileOpenButton({ asset }: { asset: AssetInfo }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function open() {
    setBusy(true);
    setProblem(null);
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    try {
      const link = await unwrap(
        api.POST("/api/v1/lesson-assets/{asset_id}/link", {
          params: { path: { asset_id: asset.id } },
        }),
      );
      // Only a media link on our own site is ever opened; anything else is refused.
      if (!isMediaLink(link.url)) throw new ApiError(502, null);
      if (tab) tab.location.replace(link.url);
      else window.location.assign(link.url);
    } catch (error) {
      tab?.close();
      if (leaveIfDeviceError(error)) return;
      setProblem(
        error instanceof ApiError && (error.kind === "forbidden" || error.kind === "not_found")
          ? "This file is not available to you any more."
          : "We could not open this file. Check your connection and try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  const openLabel = asset.kind === "pdf" ? "Open PDF" : "Open file";
  return (
    <div className="flex flex-col items-start gap-1.5 sm:items-end">
      {/* One name, written whole: hidden text beside the label is read with a gap before the colon. */}
      <Button
        variant="secondary"
        loading={busy}
        aria-label={`${openLabel}: ${asset.title} (opens in a new tab)`}
        onClick={() => void open()}
      >
        {openLabel}
      </Button>
      {problem ? (
        <p role="alert" className="text-danger text-sm font-medium">
          {problem}
        </p>
      ) : null}
    </div>
  );
}

function AssetMeta({ asset }: { asset: AssetInfo }) {
  const parts = [
    asset.duration_seconds ? formatDuration(asset.duration_seconds) : null,
    asset.kind === "pdf" || asset.kind === "file" ? formatBytes(asset.size_bytes) : null,
  ].filter(Boolean);
  return parts.length > 0 ? <span className="text-muted text-sm">{parts.join(" · ")}</span> : null;
}

/** A lesson's files: players for video and audio, buttons for documents, links. */
export function LessonAssets({ assets, viewer }: { assets: AssetInfo[]; viewer: Viewer }) {
  if (assets.length === 0) return null;
  return (
    <section aria-labelledby="lesson-files">
      <h2 id="lesson-files" className="mb-3 text-lg font-semibold">
        Lesson material
      </h2>
      <ul className="flex flex-col gap-4">
        {assets.map((asset) => {
          const Icon = ICONS[asset.kind];
          const heading = (
            <span className="flex min-w-0 items-start gap-2.5">
              <Icon className="text-muted mt-0.5 size-5 shrink-0" aria-hidden="true" />
              <span className="min-w-0">
                <span className="block font-medium break-words">{asset.title}</span>
                <AssetMeta asset={asset} />
              </span>
            </span>
          );
          if (asset.kind === "video" || asset.kind === "audio") {
            return (
              <li key={asset.id} className="flex flex-col gap-2">
                {heading}
                <MediaPlayer
                  assetId={asset.id}
                  kind={asset.kind}
                  title={asset.title}
                  initialPosition={asset.position_seconds}
                  viewer={viewer}
                />
              </li>
            );
          }
          return (
            <li
              key={asset.id}
              className="border-border bg-surface flex flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-center sm:justify-between"
            >
              {asset.kind === "link" ? (
                <span className="flex min-w-0 items-start gap-2.5">
                  <Icon className="text-muted mt-0.5 size-5 shrink-0" aria-hidden="true" />
                  <ExternalLink
                    href={asset.external_url}
                    className="text-accent min-w-0 font-medium break-words"
                  >
                    {asset.title}
                  </ExternalLink>
                </span>
              ) : (
                <>
                  {heading}
                  <FileOpenButton asset={asset} />
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
