"use client";

import { useQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/state";
import { api, unwrap } from "@/lib/api/client";

import type { Asset } from "./data";
import { codeOf, messageOf } from "./shared/api-errors";

/** Media links are short-lived addresses on our own site; anything else is refused. */
export function isMediaLink(url: string): boolean {
  return url.startsWith("/api/v1/media?");
}

/** Plays or opens a lesson file the way a student would get it: through a short-lived link. */
export function AssetPreviewDialog({
  asset,
  onClose,
}: {
  asset: Asset | null;
  onClose: () => void;
}) {
  return (
    <Dialog open={asset !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      {asset ? (
        <DialogContent
          title={asset.title}
          description="Preview. The link works for a few minutes, only for you in this session."
          className="sm:max-w-2xl"
        >
          <PreviewBody asset={asset} />
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

function PreviewBody({ asset }: { asset: Asset }) {
  const link = useQuery({
    queryKey: ["admin", "asset-link", asset.id],
    queryFn: async () => {
      const media = await unwrap(
        api.POST("/api/v1/lesson-assets/{asset_id}/link", {
          params: { path: { asset_id: asset.id } },
        }),
      );
      if (!isMediaLink(media.url)) throw new Error("unexpected link");
      return media;
    },
    // A link is single-purpose and expires: never reuse an old one.
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  if (link.isPending) {
    return (
      <div role="status" aria-label="Preparing the preview">
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  if (link.isError) {
    return (
      <div className="flex flex-col gap-3">
        {codeOf(link.error) === "storage_not_configured" ? (
          <Alert tone="warning" title="File storage is not connected yet">
            Files can be opened as soon as storage is connected.
          </Alert>
        ) : (
          <Alert tone="danger">
            {messageOf(link.error, "The file could not be opened. Please try again.")}
          </Alert>
        )}
        <div>
          <Button variant="secondary" loading={link.isFetching} onClick={() => void link.refetch()}>
            Try again
          </Button>
        </div>
      </div>
    );
  }

  const { url } = link.data;
  if (asset.kind === "video") {
    return (
      <video
        controls
        preload="metadata"
        src={url}
        className="max-h-[60dvh] w-full rounded-md bg-black"
        aria-label={asset.title}
      />
    );
  }
  if (asset.kind === "audio") {
    return (
      <audio controls preload="metadata" src={url} className="w-full" aria-label={asset.title} />
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <p className="text-muted text-sm break-all">{asset.filename ?? asset.title}</p>
      <div>
        <Button asChild>
          <a href={url} target="_blank" rel="noopener noreferrer">
            <ExternalLink aria-hidden="true" />
            Open file
          </a>
        </Button>
      </div>
    </div>
  );
}
