import logo from "@/assets/logo-96.webp";
import { cn } from "@/lib/utils";

/**
 * The academy's mark. A plain image of a fixed small file (96 px, made from
 * `public/logo.png`): it is never shown larger than 36 px, so the image
 * component and its resizing service would only add script to every page.
 */
export function Logo({
  size = 36,
  withName = true,
  className,
}: {
  size?: number;
  withName?: boolean;
  className?: string;
}) {
  return (
    <span className={cn("inline-flex items-center gap-2.5", className)}>
      {/* eslint-disable-next-line @next/next/no-img-element -- see above: fixed small file, no resizing needed */}
      <img
        src={logo.src}
        alt=""
        width={size}
        height={size}
        className="ring-border rounded-full ring-1"
      />
      {withName ? (
        <span className="font-display text-xl leading-none font-semibold">
          WINGZ<span className="text-accent">Hub</span>
        </span>
      ) : null}
    </span>
  );
}
