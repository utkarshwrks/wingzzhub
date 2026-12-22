import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import MediaPlayer from "@/features/learn/media-player";
import {
  clampVolume,
  createLinkRefresher,
  createPositionSaver,
  LinkRetriesExhausted,
  PLAYBACK_SPEEDS,
  playerKeyAction,
  resumePoint,
  seekTarget,
  seekValueText,
  spokenTime,
  validSpeed,
} from "@/features/learn/player-logic";

const post = vi.hoisted(() => vi.fn());
const put = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({
  api: { POST: post, PUT: put },
  unwrap: async (request: Promise<{ data: unknown }>) => (await request).data,
}));

type Save = (position: number, leaving: boolean) => Promise<void>;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("saving the playback position", () => {
  function setup(initial: number | null = null) {
    let clock = 0;
    const save = vi.fn().mockResolvedValue(undefined);
    const saver = createPositionSaver({ save, now: () => clock, initial });
    return { saver, save, at: (ms: number) => (clock = ms) };
  }

  it("saves at most once every ten seconds while playing", async () => {
    const { saver, save, at } = setup();
    // A <video> fires timeupdate about four times a second.
    for (let ms = 0; ms <= 35_000; ms += 250) {
      at(ms);
      saver.tick(ms / 1000);
      await flush();
    }
    expect(save.mock.calls.map((c) => c[0])).toEqual([10, 20, 30]);
  });

  it("saves at once on pause, but not the same second twice", async () => {
    const { saver, save, at } = setup();
    at(0);
    saver.tick(0);
    at(4_000);
    saver.flush(4.6);
    await flush();
    saver.flush(4.9);
    saver.flush(4.2);
    await flush();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(4, false);
  });

  it("does not send the position the API already has", async () => {
    const { saver, save } = setup(42);
    saver.flush(42.3);
    await flush();
    expect(save).not.toHaveBeenCalled();
  });

  it("never runs two saves at once: the newest position waits and replaces older ones", async () => {
    let clock = 0;
    const releases: (() => void)[] = [];
    const save = vi.fn<Save>(() => new Promise<void>((resolve) => releases.push(resolve)));
    const saver = createPositionSaver({ save, now: () => clock });
    saver.flush(5);
    saver.flush(6);
    saver.flush(7);
    expect(save).toHaveBeenCalledTimes(1);
    releases[0]!();
    await flush();
    expect(save.mock.calls.map((c) => c[0])).toEqual([5, 7]);
    clock = 1;
  });

  it("sends a leaving save straight away, marked to outlive the page", () => {
    const save = vi.fn<Save>(() => new Promise<void>(() => {}));
    const saver = createPositionSaver({ save, now: () => 0 });
    saver.flush(5);
    saver.flush(9, { leaving: true });
    expect(save.mock.calls).toEqual([
      [5, false],
      [9, true],
    ]);
  });

  it("tries a failed save again on a later tick", async () => {
    let clock = 0;
    const save = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
    const onError = vi.fn();
    const saver = createPositionSaver({ save, now: () => clock, onError });
    saver.tick(0);
    clock = 10_000;
    saver.tick(10);
    await flush();
    expect(onError).toHaveBeenCalledTimes(1);
    clock = 20_000;
    saver.tick(10);
    await flush();
    expect(save.mock.calls.map((c) => c[0])).toEqual([10, 10]);
  });
});

describe("refreshing an expired media link", () => {
  it("hands out fresh links, and gives up after too many in a row", async () => {
    const fetchLink = vi.fn().mockResolvedValue("/api/v1/media?token=abc");
    const refresher = createLinkRefresher({ fetchLink, maxAttempts: 3 });
    await refresher.next();
    await refresher.next();
    await refresher.next();
    await expect(refresher.next()).rejects.toBeInstanceOf(LinkRetriesExhausted);
    expect(fetchLink).toHaveBeenCalledTimes(3);
  });

  it("starts counting again once playback succeeds, or the student retries", async () => {
    const fetchLink = vi.fn().mockResolvedValue("/api/v1/media?token=abc");
    const refresher = createLinkRefresher({ fetchLink, maxAttempts: 2 });
    await refresher.next();
    await refresher.next();
    refresher.succeeded();
    await refresher.next();
    await refresher.next();
    await expect(refresher.next()).rejects.toBeInstanceOf(LinkRetriesExhausted);
    refresher.reset();
    await expect(refresher.next()).resolves.toBe("/api/v1/media?token=abc");
  });

  it("puts the playhead back where it was, but not at the very end", () => {
    expect(resumePoint(125, 600)).toBe(125);
    expect(resumePoint(599, 600)).toBe(0);
    expect(resumePoint(null, 600)).toBe(0);
    expect(resumePoint(-4, 600)).toBe(0);
    expect(resumePoint(125, Number.NaN)).toBe(125);
  });
});

describe("player controls logic", () => {
  it("says a time the way a screen reader should", () => {
    expect(spokenTime(0)).toBe("0 seconds");
    expect(spokenTime(1)).toBe("1 second");
    expect(spokenTime(130.9)).toBe("2 minutes 10 seconds");
    expect(spokenTime(840)).toBe("14 minutes");
    expect(spokenTime(3900)).toBe("1 hour 5 minutes");
    expect(spokenTime(Number.NaN)).toBe("0 seconds");
    expect(spokenTime(-4)).toBe("0 seconds");
  });

  it("describes the seek slider as a position out of the whole", () => {
    expect(seekValueText(130, 840)).toBe("2 minutes 10 seconds of 14 minutes");
    expect(seekValueText(900, 840)).toBe("14 minutes of 14 minutes");
    // Length not known yet.
    expect(seekValueText(12, Number.NaN)).toBe("12 seconds");
    expect(seekValueText(12, 0)).toBe("12 seconds");
  });

  it("keeps a seek inside the file", () => {
    expect(seekTarget(100, 5, 600)).toBe(105);
    expect(seekTarget(100, -5, 600)).toBe(95);
    expect(seekTarget(2, -5, 600)).toBe(0);
    expect(seekTarget(598, 5, 600)).toBe(600);
    expect(seekTarget(Number.NaN, 5, 600)).toBe(5);
    expect(seekTarget(100, 5, Number.NaN)).toBe(105);
  });

  it("offers speeds from 0.75 to 2 and refuses any other", () => {
    expect(PLAYBACK_SPEEDS[0]).toBe(0.75);
    expect(PLAYBACK_SPEEDS[PLAYBACK_SPEEDS.length - 1]).toBe(2);
    expect(validSpeed(1.5)).toBe(1.5);
    expect(validSpeed(16)).toBe(1);
    expect(clampVolume(1.4)).toBe(1);
    expect(clampVolume(-1)).toBe(0);
    expect(clampVolume(0.35)).toBe(0.35);
  });

  it("maps the keyboard shortcuts", () => {
    expect(playerKeyAction(" ", "player")).toEqual({ type: "toggle" });
    expect(playerKeyAction("k", "player")).toEqual({ type: "toggle" });
    expect(playerKeyAction("K", "button")).toEqual({ type: "toggle" });
    expect(playerKeyAction("ArrowLeft", "player")).toEqual({ type: "seekBy", seconds: -5 });
    expect(playerKeyAction("ArrowRight", "button")).toEqual({ type: "seekBy", seconds: 5 });
    expect(playerKeyAction("m", "player")).toEqual({ type: "mute" });
    expect(playerKeyAction("f", "seek")).toEqual({ type: "fullscreen" });
    expect(playerKeyAction("Home", "seek")).toEqual({ type: "seekTo", edge: "start" });
    expect(playerKeyAction("End", "seek")).toEqual({ type: "seekTo", edge: "end" });
    expect(playerKeyAction("ArrowUp", "seek")).toEqual({ type: "seekBy", seconds: 5 });
    expect(playerKeyAction("ArrowDown", "seek")).toEqual({ type: "seekBy", seconds: -5 });
  });

  it("leaves keys alone where the browser already gives them a meaning", () => {
    // Space on a button presses that button.
    expect(playerKeyAction(" ", "button")).toBeNull();
    // Arrows on the volume slider change the volume.
    expect(playerKeyAction("ArrowLeft", "volume")).toBeNull();
    expect(playerKeyAction("ArrowRight", "volume")).toBeNull();
    // Home and End scroll the page unless the seek slider has focus.
    expect(playerKeyAction("Home", "player")).toBeNull();
    expect(playerKeyAction("End", "button")).toBeNull();
    // Every key belongs to the open speed menu.
    for (const key of [" ", "k", "m", "f", "ArrowLeft", "Home"]) {
      expect(playerKeyAction(key, "select")).toBeNull();
    }
    expect(playerKeyAction("x", "player")).toBeNull();
    expect(playerKeyAction("Tab", "player")).toBeNull();
  });
});

describe("MediaPlayer", () => {
  const viewer = { name: "Asha Verma", phone: "+91 98765 43210" };

  it("keeps the watermark inside the player box and locks the player down", () => {
    const { container } = render(
      <MediaPlayer
        assetId="a1"
        kind="video"
        title="Lesson video"
        initialPosition={200}
        viewer={viewer}
      />,
    );
    const video = container.querySelector("video")!;
    const box = video.parentElement!;
    const mark = box.querySelector("[data-player-watermark]")!;
    expect(mark).toHaveTextContent("Asha Verma · +91 98765 43210");
    expect(mark).toHaveAttribute("aria-hidden", "true");
    expect(video.getAttribute("controlslist")).toContain("nodownload");
    expect(video.getAttribute("controlslist")).toContain("nofullscreen");
    expect(video).toHaveAttribute("disablepictureinpicture");
    expect(video).toHaveAttribute("playsinline");
    expect(video).toHaveAttribute("preload", "metadata");
    // The browser's own controls (and their "save" and fullscreen entries) are never shown,
    // and the element itself cannot be pointed at: a transparent layer sits over it.
    expect(video).not.toHaveAttribute("controls");
    expect(video.className).toContain("pointer-events-none");
    expect(box.querySelector("[data-player-shield]")).not.toBeNull();
    expect(fireEvent.contextMenu(box.querySelector("[data-player-shield]")!)).toBe(false);
    // Nothing is asked of the API before the student presses play.
    expect(post).not.toHaveBeenCalled();
    // Nothing is fetched before the student asks for it.
    expect(video).not.toHaveAttribute("src");
    // The context menu ("Save video as") is blocked on the whole box.
    expect(fireEvent.contextMenu(video)).toBe(false);
    expect(screen.getByRole("button", { name: "Resume from 3:20" })).toBeInTheDocument();
  });

  it("offers audio with a play button and no download", () => {
    const { container } = render(
      <MediaPlayer
        assetId="a2"
        kind="audio"
        title="Listening"
        initialPosition={null}
        viewer={viewer}
      />,
    );
    const audio = container.querySelector("audio")!;
    expect(audio.getAttribute("controlslist")).toContain("nodownload");
    expect(audio).not.toHaveAttribute("controls");
    expect(screen.getByRole("button", { name: "Play audio" })).toBeInTheDocument();
  });

  describe("once playing", () => {
    const LINK = "/api/v1/media?token=abc.DEF_123";
    let play: ReturnType<typeof vi.fn>;
    let pause: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      post.mockReset().mockResolvedValue({ data: { url: LINK } });
      put.mockReset().mockResolvedValue({ data: {} });
      play = vi.fn().mockResolvedValue(undefined);
      pause = vi.fn();
      vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(play as never);
      vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(pause as never);
      vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    });
    afterEach(() => vi.restoreAllMocks());

    async function startPlayer(kind: "video" | "audio" = "video") {
      const utils = render(
        <MediaPlayer
          assetId="a1"
          kind={kind}
          title="Lesson"
          initialPosition={null}
          viewer={viewer}
        />,
      );
      const media = utils.container.querySelector<HTMLMediaElement>(kind)!;
      fireEvent.click(screen.getByRole("button", { name: `Play ${kind}` }));
      await act(flush);
      let paused = true;
      Object.defineProperty(media, "duration", { configurable: true, value: 600 });
      Object.defineProperty(media, "paused", { configurable: true, get: () => paused });
      const setPaused = (value: boolean) => {
        paused = value;
        fireEvent(media, new Event(value ? "pause" : "play"));
      };
      fireEvent(media, new Event("loadedmetadata"));
      return { ...utils, media, setPaused };
    }

    it("asks for the link only on Play, and shows its own labelled controls", async () => {
      const { media } = await startPlayer();
      expect(post).toHaveBeenCalledTimes(1);
      expect(media.getAttribute("src")).toBe(LINK);
      expect(media).not.toHaveAttribute("controls");
      expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Mute" })).toBeInTheDocument();
      expect(screen.getByRole("slider", { name: "Volume" })).toBeInTheDocument();
      expect(screen.getByRole("combobox", { name: "Playback speed" })).toBeInTheDocument();
      const seek = screen.getByRole("slider", { name: "Seek" });
      expect(seek).toHaveAttribute("max", "600");
      expect(seek).toHaveAttribute("aria-valuetext", "0 seconds of 10 minutes");
    });

    it("never gives the element a link that is not a media link on our own site", async () => {
      for (const url of [
        "//evil.example/api/v1/media?token=abc",
        "https://evil.example/api/v1/media?token=abc",
        "/auth/expired",
        "javascript:alert(1)",
      ]) {
        post.mockReset().mockResolvedValue({ data: { url } });
        const { container, unmount } = render(
          <MediaPlayer
            assetId="a1"
            kind="video"
            title="Lesson"
            initialPosition={null}
            viewer={viewer}
          />,
        );
        fireEvent.click(screen.getByRole("button", { name: "Play video" }));
        await act(flush);
        expect(container.querySelector("video")).not.toHaveAttribute("src");
        expect(screen.getByRole("alert")).toHaveTextContent("We could not load this file");
        unmount();
      }
    });

    it("has no full screen button where a page element cannot go full screen (iPhone)", async () => {
      await startPlayer();
      // jsdom, like iPhone Safari, has no element fullscreen.
      expect(document.fullscreenEnabled).not.toBe(true);
      expect(screen.queryByRole("button", { name: "Full screen" })).toBeNull();
    });

    it("offers full screen on the watermarked box, never on the bare video", async () => {
      const request = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(document, "fullscreenEnabled", { configurable: true, value: true });
      Object.defineProperty(HTMLElement.prototype, "requestFullscreen", {
        configurable: true,
        value: request,
      });
      try {
        const { media } = await startPlayer();
        fireEvent.click(screen.getByRole("button", { name: "Full screen" }));
        expect(request).toHaveBeenCalledTimes(1);
        const box = request.mock.contexts[0] as HTMLElement;
        expect(box).not.toBe(media);
        expect(box.querySelector("[data-player-watermark]")).not.toBeNull();
      } finally {
        delete (document as { fullscreenEnabled?: boolean }).fullscreenEnabled;
        delete (HTMLElement.prototype as { requestFullscreen?: unknown }).requestFullscreen;
      }
    });

    it("plays and pauses from the button, a tap on the picture, and Space or K", async () => {
      const { media, container, setPaused } = await startPlayer();
      play.mockClear();
      fireEvent.click(screen.getByRole("button", { name: "Play" }));
      expect(play).toHaveBeenCalledTimes(1);
      setPaused(false);
      expect(screen.getByRole("button", { name: "Pause" })).toBeInTheDocument();

      fireEvent.click(container.querySelector("[data-player-shield]")!);
      expect(pause).toHaveBeenCalledTimes(1);
      setPaused(true);

      const box = media.parentElement!;
      fireEvent.keyDown(box, { key: " " });
      expect(play).toHaveBeenCalledTimes(2);
      fireEvent.keyDown(box, { key: "k" });
      expect(play).toHaveBeenCalledTimes(3);
    });

    it("seeks with the arrow keys, Home and End, and announces the position", async () => {
      const { media } = await startPlayer();
      const box = media.parentElement!;
      const seek = screen.getByRole("slider", { name: "Seek" });
      media.currentTime = 100;
      fireEvent.keyDown(box, { key: "ArrowRight" });
      expect(media.currentTime).toBe(105);
      fireEvent.keyDown(seek, { key: "ArrowLeft" });
      fireEvent.keyDown(seek, { key: "ArrowLeft" });
      expect(media.currentTime).toBe(95);
      expect(seek).toHaveAttribute("aria-valuetext", "1 minute 35 seconds of 10 minutes");
      fireEvent.keyDown(seek, { key: "End" });
      expect(media.currentTime).toBe(600);
      fireEvent.keyDown(seek, { key: "Home" });
      expect(media.currentTime).toBe(0);
      fireEvent.change(seek, { target: { value: "240" } });
      expect(media.currentTime).toBe(240);
      // With a modifier the key is the browser's (for example Alt+Left = back).
      fireEvent.keyDown(box, { key: "ArrowRight", altKey: true });
      expect(media.currentTime).toBe(240);
    });

    it("mutes with M, and changes volume and speed", async () => {
      const { media } = await startPlayer();
      fireEvent.keyDown(media.parentElement!, { key: "m" });
      expect(media.muted).toBe(true);
      expect(screen.getByRole("button", { name: "Unmute" })).toBeInTheDocument();
      fireEvent.change(screen.getByRole("slider", { name: "Volume" }), {
        target: { value: "0.4" },
      });
      expect(media.volume).toBeCloseTo(0.4);
      expect(media.muted).toBe(false);
      expect(screen.getByRole("slider", { name: "Volume" })).toHaveAttribute(
        "aria-valuetext",
        "40 percent",
      );
      fireEvent.change(screen.getByRole("combobox", { name: "Playback speed" }), {
        target: { value: "1.5" },
      });
      expect(media.playbackRate).toBe(1.5);
    });

    it("hides the controls during playback and brings them back on activity", async () => {
      vi.useFakeTimers();
      try {
        const { media, container, setPaused } = await (async () => {
          const utils = render(
            <MediaPlayer
              assetId="a1"
              kind="video"
              title="Lesson"
              initialPosition={null}
              viewer={viewer}
            />,
          );
          const video = utils.container.querySelector("video")!;
          fireEvent.click(screen.getByRole("button", { name: "Play video" }));
          await act(() => vi.advanceTimersByTimeAsync(1));
          let paused = true;
          Object.defineProperty(video, "duration", { configurable: true, value: 600 });
          Object.defineProperty(video, "paused", { configurable: true, get: () => paused });
          fireEvent(video, new Event("loadedmetadata"));
          return {
            ...utils,
            media: video,
            setPaused: (value: boolean) => {
              paused = value;
              fireEvent(video, new Event(value ? "pause" : "play"));
            },
          };
        })();
        const controls = container.querySelector("[data-player-controls]")!;
        setPaused(false);
        expect(controls.className).not.toContain("opacity-0");
        act(() => void vi.advanceTimersByTime(3_100));
        expect(controls.className).toContain("opacity-0");
        fireEvent.pointerMove(media.parentElement!);
        expect(controls.className).not.toContain("opacity-0");
        act(() => void vi.advanceTimersByTime(3_100));
        expect(controls.className).toContain("opacity-0");
        fireEvent.keyDown(media.parentElement!, { key: "Tab" });
        expect(controls.className).not.toContain("opacity-0");
        // Paused: they stay.
        setPaused(true);
        act(() => void vi.advanceTimersByTime(10_000));
        expect(controls.className).not.toContain("opacity-0");
      } finally {
        vi.useRealTimers();
      }
    });

    it("shows a buffering state while the picture is waiting for data", async () => {
      const { media } = await startPlayer();
      fireEvent(media, new Event("waiting"));
      expect(screen.getByRole("status")).toHaveTextContent("Buffering");
      fireEvent(media, new Event("playing"));
      expect(screen.queryByRole("status")).toBeNull();
    });

    it("gives audio the same controls, without full screen", async () => {
      const { media } = await startPlayer("audio");
      expect(media).not.toHaveAttribute("controls");
      expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();
      expect(screen.getByRole("slider", { name: "Seek" })).toBeInTheDocument();
      expect(screen.getByRole("combobox", { name: "Playback speed" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Full screen" })).toBeNull();
      media.currentTime = 30;
      fireEvent.keyDown(media.parentElement!, { key: "ArrowRight" });
      expect(media.currentTime).toBe(35);
    });
  });
});
