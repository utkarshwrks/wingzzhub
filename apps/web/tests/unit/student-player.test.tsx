import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import MediaPlayer from "@/features/learn/media-player";
import {
  createLinkRefresher,
  createPositionSaver,
  LinkRetriesExhausted,
  resumePoint,
} from "@/features/learn/player-logic";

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
    expect(container.querySelector("audio")!.getAttribute("controlslist")).toContain("nodownload");
    expect(screen.getByRole("button", { name: "Play audio" })).toBeInTheDocument();
  });
});
