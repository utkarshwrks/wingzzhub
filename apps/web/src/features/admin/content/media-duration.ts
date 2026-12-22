/**
 * The length of a video or audio file in whole seconds, read in the browser
 * from the file's own metadata with a media element that is never shown.
 * Null when the browser cannot tell (the lesson is still saved without it).
 */
export function readMediaDuration(
  file: File,
  kind: "video" | "audio",
  timeoutMs = 10_000,
): Promise<number | null> {
  return new Promise((resolve) => {
    let url: string;
    try {
      url = URL.createObjectURL(file);
    } catch {
      resolve(null);
      return;
    }
    const media = document.createElement(kind);
    let settled = false;
    const finish = (seconds: number | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      media.removeAttribute("src");
      media.load();
      URL.revokeObjectURL(url);
      resolve(seconds);
    };
    const timer = window.setTimeout(() => finish(null), timeoutMs);
    media.preload = "metadata";
    media.muted = true;
    media.onloadedmetadata = () => {
      const seconds = Math.round(media.duration);
      finish(Number.isFinite(seconds) && seconds > 0 && seconds <= 864_000 ? seconds : null);
    };
    media.onerror = () => finish(null);
    media.src = url;
  });
}
