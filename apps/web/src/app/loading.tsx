import { WingMark } from "@/components/brand/art";
import { SlowNotice } from "@/components/ui/slow-notice";

/**
 * Shown only between pages that have no frame of their own (the signed-in
 * areas send their frame at once: see their layouts). Quiet on purpose.
 */
export default function Loading() {
  return (
    <div className="flex min-h-[70dvh] flex-col items-center justify-center gap-4 p-6">
      <div role="status" aria-label="Loading">
        <WingMark className="size-12 motion-safe:animate-pulse" />
      </div>
      <SlowNotice />
    </div>
  );
}
