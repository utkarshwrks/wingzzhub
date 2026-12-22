"use client";

import {
  LoaderCircle,
  Maximize,
  Minimize,
  Pause,
  Play,
  RotateCw,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";

import { Button } from "@/components/ui/button";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { isMediaLink } from "@/lib/security";
import { cn } from "@/lib/utils";

import { leaveIfDeviceError } from "../home/access";
import { formatClock } from "../home/format";

import {
  clampVolume,
  createLinkRefresher,
  createPositionSaver,
  type KeyPlace,
  LinkRetriesExhausted,
  PLAYBACK_SPEEDS,
  type PlayerAction,
  playerKeyAction,
  resumePoint,
  seekTarget,
  seekValueText,
  validSpeed,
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
/** How long the controls stay up over a playing video with no pointer or key activity. */
const CONTROLS_HIDE_MS = 3_000;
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
 * the player box, above everything else in it, so it is still there in
 * fullscreen and in a screen recording, which is what makes a leaked
 * recording traceable.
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
      className="pointer-events-none absolute z-30 max-w-[90%] truncate text-xs font-semibold text-white/45 transition-[top,left] duration-1000 ease-linear select-none [text-shadow:0_0_2px_rgb(0_0_0/0.7)] sm:text-sm"
    >
      {text}
    </span>
  );
}

interface PlaybackView {
  playing: boolean;
  buffering: boolean;
  current: number;
  duration: number;
  muted: boolean;
  volume: number;
  speed: number;
}

const INITIAL_VIEW: PlaybackView = {
  playing: false,
  buffering: false,
  current: 0,
  duration: 0,
  muted: false,
  volume: 1,
  speed: 1,
};

const CONTROL_BUTTON =
  "tap-target inline-flex shrink-0 items-center justify-center rounded-md hover:bg-white/15 [&_svg]:size-5";
const SLIDER = "h-11 min-w-0 cursor-pointer accent-[var(--accent)] disabled:cursor-default";

function keyPlace(target: EventTarget): KeyPlace {
  if (target instanceof HTMLSelectElement) return "select";
  if (target instanceof HTMLButtonElement) return "button";
  if (target instanceof HTMLInputElement) {
    return target.dataset.playerSlider === "volume" ? "volume" : "seek";
  }
  return "player";
}

/** True when the element shows a keyboard focus ring (not after a mouse click). */
function hasKeyboardFocus(element: HTMLElement): boolean {
  try {
    return element.matches(":focus-visible");
  } catch {
    return true;
  }
}

/**
 * Video or audio for one lesson file.
 *
 * - Nothing is fetched until the student presses play (mobile data).
 * - It resumes from the saved position and saves the position as it plays.
 * - Media links are short-lived; when one expires mid-way the player quietly
 *   gets a new one and carries on from the same second.
 * - The browser's own controls are never shown. They offer ways to save the
 *   file or to show it full screen without the watermark, and which of those
 *   can be switched off differs by browser. Instead the element takes no
 *   pointer input at all (a transparent layer sits over it) and the player
 *   draws its own controls, inside the watermarked box.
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
  const [view, setView] = useState<PlaybackView>(INITIAL_VIEW);
  const [controlsShown, setControlsShown] = useState(true);
  const hideTimer = useRef<number | null>(null);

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
          // Only a media address on our own site is ever given to the element.
          if (!isMediaLink(link.url)) throw new ApiError(502, null);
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
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    };
  }, [saver]);

  // Fullscreen is asked of the wrapper, not the <video>, so the watermark comes
  // too. Where a page element cannot go full screen (iPhone), there is no
  // button: with the browser's controls off, that leaves no full-screen path
  // that would lose the watermark.
  const canFullscreen = useSyncExternalStore(
    noSubscribe,
    () =>
      document.fullscreenEnabled === true &&
      typeof document.documentElement.requestFullscreen === "function",
    () => false,
  );
  const isFullscreen = useSyncExternalStore(
    subscribeFullscreen,
    () => document.fullscreenElement !== null && document.fullscreenElement === wrapperRef.current,
    () => false,
  );
  useEffect(() => {
    // If the bare <video> ever ends up in fullscreen some other way, swap it
    // for the wrapper so the watermark stays on.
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
    if (kind !== "video" || !canFullscreen) return;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void wrapperRef.current?.requestFullscreen().catch(() => {});
  };

  const controlsRef = useRef<HTMLDivElement | null>(null);

  /** Copies what the element is doing into state, for the controls to show. */
  const sync = useCallback((change?: Partial<PlaybackView>) => {
    const media = mediaRef.current;
    if (!media) return;
    setView((old) => ({
      playing: !media.paused && !media.ended,
      buffering: old.buffering,
      // While a new link is loading the element reports 0; keep the old place.
      current: pending.current ? old.current : media.currentTime,
      duration: Number.isFinite(media.duration) ? media.duration : 0,
      muted: media.muted || media.volume === 0,
      volume: media.volume,
      speed: media.playbackRate,
      ...change,
    }));
  }, []);

  /** Shows the controls, and hides them again after a quiet moment of playback. */
  const showControls = useCallback(() => {
    setControlsShown(true);
    if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => {
      hideTimer.current = null;
      const media = mediaRef.current;
      if (!media || media.paused || media.ended) return;
      // Never hide them from under someone who is using them with the keyboard.
      const focused = document.activeElement;
      if (
        focused instanceof HTMLElement &&
        controlsRef.current?.contains(focused) &&
        hasKeyboardFocus(focused)
      ) {
        return;
      }
      setControlsShown(false);
    }, CONTROLS_HIDE_MS);
  }, []);

  const togglePlay = () => {
    const media = mediaRef.current;
    if (!media) return;
    if (phase === "idle") {
      start();
    } else if (phase === "ready") {
      if (media.paused || media.ended) media.play().catch(() => {});
      else media.pause();
    }
  };

  const seekTo = (position: number) => {
    const media = mediaRef.current;
    if (!media || phase !== "ready" || pending.current || !Number.isFinite(position)) return;
    const target = seekTarget(position, 0, media.duration);
    media.currentTime = target;
    sync({ current: target });
  };

  const toggleMute = () => {
    const media = mediaRef.current;
    if (!media) return;
    if (media.muted || media.volume === 0) {
      media.muted = false;
      if (media.volume === 0) media.volume = 0.5;
    } else {
      media.muted = true;
    }
    sync();
  };

  const changeVolume = (value: number) => {
    const media = mediaRef.current;
    if (!media) return;
    media.volume = clampVolume(value);
    media.muted = media.volume === 0;
    sync();
  };

  const changeSpeed = (value: number) => {
    const media = mediaRef.current;
    if (!media) return;
    const speed = validSpeed(value);
    // Both, so the speed survives the reload that follows a refreshed link.
    media.defaultPlaybackRate = speed;
    media.playbackRate = speed;
    sync();
  };

  const run = (action: PlayerAction) => {
    const media = mediaRef.current;
    if (!media) return;
    if (action.type === "toggle") togglePlay();
    else if (action.type === "mute") toggleMute();
    else if (action.type === "fullscreen") toggleFullscreen();
    else if (action.type === "seekBy") {
      seekTo(seekTarget(media.currentTime, action.seconds, media.duration));
    } else if (Number.isFinite(media.duration)) {
      seekTo(action.edge === "start" ? 0 : media.duration);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    showControls();
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (phase !== "ready" && phase !== "idle") return;
    const action = playerKeyAction(event.key, keyPlace(event.target));
    if (!action) return;
    // In the idle state the only thing a key can do is start playback.
    if (phase === "idle" && action.type !== "toggle") return;
    event.preventDefault();
    run(action);
  };

  const events = {
    onLoadedMetadata: () => {
      onLoadedMetadata();
      sync();
    },
    onTimeUpdate: () => {
      onTimeUpdate();
      sync();
    },
    onSeeking,
    onSeeked: () => {
      onSeeked();
      sync({ buffering: false });
    },
    onCanPlay: () => {
      clearSeekTimer();
      sync({ buffering: false });
    },
    onWaiting: () => sync({ buffering: true }),
    onPlaying: () => sync({ buffering: false }),
    onPlay: () => {
      sync();
      showControls();
    },
    onPause: () => {
      const media = mediaRef.current;
      if (media && !pending.current && !media.seeking) saver.flush(media.currentTime);
      sync();
      setControlsShown(true);
    },
    onEnded: () => {
      saver.flush(0);
      sync();
      setControlsShown(true);
    },
    onDurationChange: () => sync(),
    onVolumeChange: () => sync(),
    onRateChange: () => sync(),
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
        <LoaderCircle className="size-5 motion-safe:animate-spin" aria-hidden="true" />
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

  const ready = phase === "ready";
  const isVideo = kind === "video";
  const seekMax = view.duration > 0 ? Math.floor(view.duration) : 0;
  const shownVolume = view.muted ? 0 : view.volume;
  const controlsHidden = isVideo && ready && view.playing && !controlsShown;

  const controls = ready ? (
    <div
      ref={controlsRef}
      data-player-controls=""
      className={cn(
        "flex flex-col",
        isVideo &&
          "absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/90 via-black/60 to-transparent px-2 pt-8 pb-1 [color-scheme:dark] transition-opacity duration-200 motion-reduce:transition-none",
        controlsHidden && "pointer-events-none opacity-0",
      )}
    >
      <input
        type="range"
        data-player-slider="seek"
        aria-label="Seek"
        aria-valuetext={seekValueText(view.current, view.duration)}
        min={0}
        max={seekMax}
        step={1}
        value={Math.min(Math.floor(view.current), seekMax)}
        disabled={seekMax === 0}
        onChange={(event) => seekTo(Number(event.target.value))}
        className={cn(SLIDER, "w-full")}
      />
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={togglePlay}
          aria-label={view.playing ? "Pause" : "Play"}
          className={CONTROL_BUTTON}
        >
          {view.playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
        </button>
        <button
          type="button"
          onClick={toggleMute}
          aria-label={view.muted ? "Unmute" : "Mute"}
          className={CONTROL_BUTTON}
        >
          {view.muted ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
        </button>
        <input
          type="range"
          data-player-slider="volume"
          aria-label="Volume"
          aria-valuetext={`${Math.round(shownVolume * 100)} percent`}
          min={0}
          max={1}
          step={0.05}
          value={shownVolume}
          onChange={(event) => changeVolume(Number(event.target.value))}
          className={cn(SLIDER, "hidden w-20 sm:block")}
        />
        <span className="px-1 text-sm whitespace-nowrap tabular-nums">
          {formatClock(view.current)} / {formatClock(view.duration)}
        </span>
        <span className="flex-1" />
        <select
          aria-label="Playback speed"
          value={String(validSpeed(view.speed))}
          onChange={(event) => changeSpeed(Number(event.target.value))}
          className="h-11 min-w-11 cursor-pointer rounded-md bg-transparent px-1 text-sm font-medium"
        >
          {PLAYBACK_SPEEDS.map((speed) => (
            <option key={speed} value={String(speed)}>
              {speed}×
            </option>
          ))}
        </select>
        {isVideo && canFullscreen ? (
          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? "Leave full screen" : "Full screen"}
            className={CONTROL_BUTTON}
          >
            {isFullscreen ? <Minimize aria-hidden="true" /> : <Maximize aria-hidden="true" />}
          </button>
        ) : null}
      </div>
    </div>
  ) : null;

  if (kind === "audio") {
    return (
      <div
        ref={wrapperRef}
        role="group"
        aria-label={`Audio player: ${title}`}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onContextMenu={(event) => event.preventDefault()}
        className="border-border bg-surface-2 flex min-h-24 flex-col justify-center gap-1 rounded-lg border p-4"
      >
        <audio
          ref={(node) => {
            mediaRef.current = node;
          }}
          aria-label={title}
          controlsList="nodownload noplaybackrate"
          preload="metadata"
          className="hidden"
          {...events}
        />
        {overlay ? <div className="flex justify-center">{overlay}</div> : null}
        {controls}
        {ready && view.buffering ? (
          <p role="status" className="text-muted flex items-center gap-2 text-sm">
            <LoaderCircle className="size-4 motion-safe:animate-spin" aria-hidden="true" />
            Buffering…
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div
      ref={wrapperRef}
      role="group"
      aria-label={`Video player: ${title}`}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onPointerMove={showControls}
      onPointerDown={showControls}
      onFocus={showControls}
      onContextMenu={(event) => event.preventDefault()}
      className={cn(
        "relative aspect-video w-full overflow-hidden rounded-lg bg-black text-white [&:fullscreen]:aspect-auto [&:fullscreen]:h-screen [&:fullscreen]:rounded-none",
        controlsHidden && "cursor-none",
      )}
    >
      {/* The element never receives the pointer: no browser menu or control can reach it. */}
      <video
        ref={(node) => {
          mediaRef.current = node;
        }}
        aria-label={title}
        controlsList="nodownload nofullscreen noremoteplayback"
        disablePictureInPicture
        disableRemotePlayback
        playsInline
        preload="metadata"
        tabIndex={-1}
        className="pointer-events-none size-full object-contain select-none"
        {...events}
      />
      {/* What the pointer does reach: tap or click to play and pause. */}
      <div
        aria-hidden="true"
        data-player-shield=""
        onClick={togglePlay}
        onContextMenu={(event) => event.preventDefault()}
        onDragStart={(event) => event.preventDefault()}
        className="absolute inset-0 z-[5]"
      />
      <MovingWatermark viewer={viewer} />
      {ready && view.buffering ? (
        <p
          role="status"
          className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center"
        >
          <LoaderCircle className="size-10 motion-safe:animate-spin" aria-hidden="true" />
          <span className="sr-only">Buffering…</span>
        </p>
      ) : null}
      {overlay ? (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/60">
          {overlay}
        </div>
      ) : null}
      {controls}
    </div>
  );
}
