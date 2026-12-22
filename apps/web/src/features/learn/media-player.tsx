"use client";

import { LoaderCircle, Maximize, Minimize, Play, RotateCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { cn } from "@/lib/utils";

import { leaveIfDeviceError } from "../home/access";
import { formatClock } from "../home/format";

import {
  createLinkRefresher,
  createPositionSaver,
  LinkRetriesExhausted,
  resumePoint,
} from "./player-logic";

export interface Viewer {
  name: string;
  phone: string | null;
}

interface MediaPlayerProps {
  assetId: string;
  kind: "video" | "audio";
  title: string;
  /** Where the student stopped last time, from the API. */
  initialPosition: number | null;
  viewer: Viewer;
}

type Phase = "idle" | "loading" | "ready" | "failed";

/** How long a seek may hang before the link is assumed to have expired. */
const STALLED_SEEK_MS = 8_000;
const WATERMARK_MOVE_MS = 6_000;
const WATERMARK_SPOTS = [
  { top: "8%", left: "5%" },
  { top: "64%", left: "46%" },
  { top: "30%", left: "24%" },
  { top: "78%", left: "6%" },
  { top: "14%", left: "52%" },
  { top: "46%", left: "10%" },
] as const;

const monotonicNow = () => performance.now();
const noSubscribe = () => () => {};
const subscribeFullscreen = (onChange: () => void) => {
  document.addEventListener("fullscreenchange", onChange);
  return () => document.removeEventListener("fullscreenchange", onChange);
};

/**
 * The student's name and phone, drifting across the picture. It sits inside
 * the player box, so it is still there in fullscreen and in a screen
 * recording, which is what makes a leaked recording traceable.
 */
function MovingWatermark({ viewer }: { viewer: Viewer }) {
  const [spot, setSpot] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(
      () => setSpot((s) => (s + 1) % WATERMARK_SPOTS.length),
      WATERMARK_MOVE_MS,
    );
    return () => window.clearInterval(timer);
  }, []);
  const text = [viewer.name, viewer.phone].filter(Boolean).join(" · ").slice(0, 60);
  return (
    <span
      aria-hidden="true"
      data-player-watermark=""
      style={WATERMARK_SPOTS[spot]}
      className="pointer-events-none absolute z-10 max-w-[90%] truncate text-xs font-semibold text-white/45 transition-[top,left] duration-1000 ease-linear select-none [text-shadow:0_0_2px_rgb(0_0_0/0.7)] sm:text-sm"
    >
      {text}
    </span>
  );
}

/**
 * Video or audio for one lesson file.
 *
 * - Nothing is fetched until the student presses play (mobile data).
 * - It resumes from the saved position and saves the position as it plays.
 * - Media links are short-lived; when one expires mid-way the player quietly
 *   gets a new one and carries on from the same second.
 */
export default function MediaPlayer({
  assetId,
  kind,
  title,
  initialPosition,
  viewer,
}: MediaPlayerProps) {
  const mediaRef = useRef<HTMLMediaElement | null>(null);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [message, setMessage] = useState<string | null>(null);

  // What to do once the next source has loaded its metadata.
  const pending = useRef<{ position: number; play: boolean } | null>(null);
  const lastTime = useRef(initialPosition ?? 0);
  const busy = useRef(false);
  const seekTimer = useRef<number | null>(null);

  const refresher = useMemo(
    () =>
      createLinkRefresher({
        fetchLink: async () => {
          const link = await unwrap(
            api.POST("/api/v1/lesson-assets/{asset_id}/link", {
              params: { path: { asset_id: assetId } },
            }),
          );
          return link.url;
        },
      }),
    [assetId],
  );

  const saver = useMemo(
    () =>
      createPositionSaver({
        initial: initialPosition,
        now: monotonicNow,
        save: (position, leaving) =>
          unwrap(
            api.PUT("/api/v1/lesson-assets/{asset_id}/position", {
              params: { path: { asset_id: assetId } },
              body: { position_seconds: position },
              keepalive: leaving,
            }),
          ),
        onError: (error) => void leaveIfDeviceError(error),
      }),
    [assetId, initialPosition],
  );

  const clearSeekTimer = () => {
    if (seekTimer.current !== null) window.clearTimeout(seekTimer.current);
    seekTimer.current = null;
  };

  /** Gets a link and points the element at it, then seeks and plays as asked. */
  const loadSource = useCallback(
    async (position: number, play: boolean) => {
      const media = mediaRef.current;
      if (!media || busy.current) return;
      busy.current = true;
      setMessage(null);
      setPhase((current) => (current === "ready" ? "ready" : "loading"));
      try {
        const url = await refresher.next();
        pending.current = { position, play };
        media.src = url;
        media.load();
        setPhase("ready");
      } catch (error) {
        if (leaveIfDeviceError(error)) return;
        setPhase("failed");
        if (error instanceof LinkRetriesExhausted) {
          setMessage("This file would not play. Check your connection and try again.");
        } else if (error instanceof ApiError && error.kind === "forbidden") {
          setMessage("You no longer have access to this file. Contact WINGZ Academy.");
        } else if (error instanceof ApiError && error.kind === "not_found") {
          setMessage("This file is no longer available.");
        } else {
          setMessage("We could not load this file. Check your connection and try again.");
        }
      } finally {
        busy.current = false;
      }
    },
    [refresher],
  );

  /** The link has probably expired: get a new one and carry on from here. */
  const recover = useCallback(() => {
    const media = mediaRef.current;
    if (!media) return;
    clearSeekTimer();
    const play = !media.paused || pending.current?.play === true;
    void loadSource(lastTime.current, play);
  }, [loadSource]);

  const start = () => void loadSource(initialPosition ?? 0, true);
  const retry = () => {
    refresher.reset();
    void loadSource(lastTime.current, true);
  };

  const onLoadedMetadata = () => {
    const media = mediaRef.current;
    const wanted = pending.current;
    if (!media || !wanted) return;
    pending.current = null;
    const position = resumePoint(wanted.position, media.duration);
    if (position > 0) media.currentTime = position;
    // Autoplay can be refused by the browser; the controls are there to press.
    if (wanted.play) media.play().catch(() => {});
  };

  const onTimeUpdate = () => {
    const media = mediaRef.current;
    if (!media || pending.current || media.seeking) return;
    lastTime.current = media.currentTime;
    if (!media.paused) {
      refresher.succeeded();
      saver.tick(media.currentTime);
    }
  };

  const onSeeking = () => {
    clearSeekTimer();
    seekTimer.current = window.setTimeout(() => {
      const media = mediaRef.current;
      if (media && (media.seeking || media.readyState < 2)) {
        lastTime.current = media.currentTime;
        recover();
      }
    }, STALLED_SEEK_MS);
  };

  const onSeeked = () => {
    clearSeekTimer();
    const media = mediaRef.current;
    if (media && !pending.current) lastTime.current = media.currentTime;
  };

  // Save when the page is hidden or closed, and when the player goes away.
  useEffect(() => {
    const leaving = () => {
      const media = mediaRef.current;
      if (media && media.currentSrc && !pending.current) {
        saver.flush(media.currentTime, { leaving: true });
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") leaving();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", leaving);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", leaving);
      leaving();
      if (seekTimer.current !== null) window.clearTimeout(seekTimer.current);
    };
  }, [saver]);

  // Fullscreen is asked of the wrapper, not the <video>, so the watermark comes too.
  const canFullscreen = useSyncExternalStore(
    noSubscribe,
    () => document.fullscreenEnabled === true,
    () => false,
  );
  const isFullscreen = useSyncExternalStore(
    subscribeFullscreen,
    () => document.fullscreenElement !== null && document.fullscreenElement === wrapperRef.current,
    () => false,
  );
  useEffect(() => {
    // If the browser put the bare <video> in fullscreen (a native control we
    // could not hide), swap it for the wrapper so the watermark stays on.
    const onChange = () => {
      if (document.fullscreenElement && document.fullscreenElement === mediaRef.current) {
        document
          .exitFullscreen()
          .then(() => wrapperRef.current?.requestFullscreen())
          .catch(() => {});
      }
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void wrapperRef.current?.requestFullscreen().catch(() => {});
  };

  const events = {
    onLoadedMetadata,
    onTimeUpdate,
    onSeeking,
    onSeeked,
    onCanPlay: clearSeekTimer,
    onPause: () => {
      const media = mediaRef.current;
      if (media && !pending.current && !media.seeking) saver.flush(media.currentTime);
    },
    onEnded: () => saver.flush(0),
    onError: recover,
  };

  const resumeFrom = initialPosition && initialPosition > 0 ? initialPosition : null;
  const overlay =
    phase === "idle" ? (
      <Button onClick={start} variant="accent" size="lg">
        <Play aria-hidden="true" />
        {resumeFrom ? `Resume from ${formatClock(resumeFrom)}` : `Play ${kind}`}
      </Button>
    ) : phase === "loading" ? (
      <p role="status" className="flex items-center gap-2 text-sm font-medium">
        <LoaderCircle className="size-5 animate-spin" aria-hidden="true" />
        Loading…
      </p>
    ) : phase === "failed" ? (
      <div role="alert" className="flex flex-col items-center gap-3 px-4 text-center">
        <p className="text-sm font-medium">{message}</p>
        <Button onClick={retry} variant="secondary">
          <RotateCw aria-hidden="true" />
          Try again
        </Button>
      </div>
    ) : null;

  if (kind === "audio") {
    return (
      <div
        ref={wrapperRef}
        onContextMenu={(event) => event.preventDefault()}
        className="border-border bg-surface-2 flex min-h-24 flex-col justify-center gap-3 rounded-lg border p-4"
      >
        <audio
          ref={(node) => {
            mediaRef.current = node;
          }}
          aria-label={title}
          controls
          controlsList="nodownload noplaybackrate"
          preload="metadata"
          className={cn("w-full", phase !== "ready" && "hidden")}
          {...events}
        />
        {overlay ? <div className="flex justify-center">{overlay}</div> : null}
      </div>
    );
  }

  return (
    <div
      ref={wrapperRef}
      onContextMenu={(event) => event.preventDefault()}
      className="relative aspect-video w-full overflow-hidden rounded-lg bg-black text-white [&:fullscreen]:aspect-auto [&:fullscreen]:h-screen [&:fullscreen]:rounded-none"
    >
      <video
        ref={(node) => {
          mediaRef.current = node;
        }}
        aria-label={title}
        controls={phase === "ready"}
        controlsList="nodownload nofullscreen noremoteplayback"
        disablePictureInPicture
        disableRemotePlayback
        playsInline
        preload="metadata"
        className="size-full object-contain"
        {...events}
      />
      <MovingWatermark viewer={viewer} />
      {overlay ? (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/60">
          {overlay}
        </div>
      ) : null}
      {canFullscreen && phase === "ready" ? (
        <button
          type="button"
          onClick={toggleFullscreen}
          aria-label={isFullscreen ? "Leave full screen" : "Full screen"}
          className="tap-target absolute top-2 right-2 z-20 inline-flex items-center justify-center rounded-md bg-black/55 text-white hover:bg-black/75"
        >
          {isFullscreen ? (
            <Minimize className="size-5" aria-hidden="true" />
          ) : (
            <Maximize className="size-5" aria-hidden="true" />
          )}
        </button>
      ) : null}
    </div>
  );
}
