import { useId } from "react";

import { cn } from "@/lib/utils";

/**
 * The WINGZHub motif, drawn here and nowhere else: a wing whose feathers are
 * rays of first light, and the path of a flight taking off. Original artwork
 * as inline SVG: no image files, no script, and the colours follow the theme
 * through the design tokens.
 *
 * Everything in this file is decoration (`aria-hidden`): no meaning is carried
 * by it alone.
 */

const round = (n: number) => Math.round(n * 10) / 10;

/** One feather: a slim leaf from the origin along the x axis, `length` long. */
function featherPath(length: number, width: number): string {
  const l = length;
  const w = width;
  return [
    `M0 0`,
    `C${round(l * 0.22)} ${round(-w)} ${round(l * 0.72)} ${round(-w * 0.95)} ${round(l)} 0`,
    `C${round(l * 0.7)} ${round(w * 0.42)} ${round(l * 0.25)} ${round(w * 0.5)} 0 0Z`,
  ].join("");
}

interface Feather {
  angle: number;
  length: number;
  width: number;
}

/** A fan of feathers from `from` degrees to `to`, the longest at the outside. */
function fan(
  count: number,
  from: number,
  to: number,
  longest: number,
  shortest: number,
): Feather[] {
  return Array.from({ length: count }, (_, i) => {
    const t = count === 1 ? 0 : i / (count - 1);
    // Ease the lengths so the wing has a shoulder, not a straight edge.
    const length = longest - (longest - shortest) * t ** 1.6;
    return {
      angle: round(from + (to - from) * t),
      length: round(length),
      width: round(length * 0.085),
    };
  });
}

function Gradients({ id }: { id: string }) {
  return (
    <defs>
      <linearGradient id={`${id}-ray`} x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" className="[stop-color:var(--sun-1)]" />
        <stop offset="0.55" className="[stop-color:var(--sun-2)]" />
        <stop offset="1" className="[stop-color:var(--sun-3)]" />
      </linearGradient>
      <radialGradient id={`${id}-sun`} cx="0.35" cy="0.35" r="0.75">
        <stop offset="0" className="[stop-color:var(--sun-1)]" />
        <stop offset="0.7" className="[stop-color:var(--sun-2)]" />
        <stop offset="1" className="[stop-color:var(--sun-3)]" />
      </radialGradient>
      <radialGradient id={`${id}-orb`}>
        <stop offset="0" className="[stop-color:var(--sun-1)]" stopOpacity="0.42" />
        <stop offset="1" className="[stop-color:var(--sun-1)]" stopOpacity="0" />
      </radialGradient>
      <radialGradient id={`${id}-orb2`}>
        <stop offset="0" className="[stop-color:var(--sun-3)]" stopOpacity="0.26" />
        <stop offset="1" className="[stop-color:var(--sun-3)]" stopOpacity="0" />
      </radialGradient>
    </defs>
  );
}

/** A small bird: two strokes, as a child draws one. */
function Bird({
  x,
  y,
  size = 1,
  className,
}: {
  x: number;
  y: number;
  size?: number;
  className?: string;
}) {
  return (
    <path
      transform={`translate(${x} ${y}) scale(${size})`}
      d="M-11 2C-8-4-3-5 0 1C3-5 8-4 11 2"
      fill="none"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn("stroke-text", className)}
    />
  );
}

/**
 * The small mark: a five-feather wing. Used beside headings and in empty
 * corners; takes its size from the class name.
 */
export function WingMark({ className }: { className?: string }) {
  const id = useId();
  const feathers = fan(5, -4, -76, 40, 22);
  return (
    <svg viewBox="0 0 48 48" aria-hidden="true" className={cn("size-6", className)}>
      <Gradients id={id} />
      <g transform="translate(5 43)">
        {feathers.map((f) => (
          <path
            key={f.angle}
            d={featherPath(f.length, f.length * 0.13)}
            transform={`rotate(${f.angle})`}
            fill={`url(#${id}-ray)`}
          />
        ))}
      </g>
    </svg>
  );
}

/**
 * The large composition for the landing page: the sun low in one corner, a
 * wing of light opening from it, and a flight path rising beside it. A
 * photograph is set in front of it by the page.
 */
export function HeroBackdrop({ className }: { className?: string }) {
  const id = useId();
  const outer = fan(10, -6, -88, 470, 300);
  const inner = fan(7, -14, -80, 250, 150);
  return (
    <svg
      viewBox="0 0 520 560"
      aria-hidden="true"
      className={cn("h-auto w-full overflow-visible", className)}
    >
      <Gradients id={id} />

      {/* Soft light in the air. */}
      <circle cx="120" cy="430" r="270" fill={`url(#${id}-orb)`} />
      <circle cx="430" cy="110" r="190" fill={`url(#${id}-orb2)`} />

      {/* The wing: long feathers behind, short ones in front. */}
      <g transform="translate(58 498)">
        {outer.map((f, i) => (
          <path
            key={`o${f.angle}`}
            d={featherPath(f.length, f.width)}
            transform={`rotate(${f.angle})`}
            fill={`url(#${id}-ray)`}
            opacity={round(0.45 + (i / outer.length) * 0.4)}
          />
        ))}
        {inner.map((f) => (
          <path
            key={`i${f.angle}`}
            d={featherPath(f.length, f.width * 1.25)}
            transform={`rotate(${f.angle})`}
            fill={`url(#${id}-ray)`}
          />
        ))}
      </g>
      <circle cx="58" cy="498" r="50" fill={`url(#${id}-sun)`} />

      {/* The flight: it starts low and leaves by the top of the frame. */}
      <path
        d="M70 440C140 400 60 330 108 262C146 208 96 150 150 66"
        pathLength={1}
        fill="none"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeDasharray="1"
        className="stroke-text motion-safe:animate-draw"
      />
      <g className="motion-safe:animate-drift">
        <Bird x={160} y={46} size={1.5} />
        <Bird x={118} y={22} size={0.9} className="stroke-muted" />
        <Bird x={196} y={12} size={0.7} className="stroke-muted" />
      </g>
      {[
        [70, 440],
        [108, 262],
      ].map(([x, y]) => (
        <g key={`${y}`}>
          <circle cx={x} cy={y} r="9" className="fill-bg" />
          <circle cx={x} cy={y} r="5" className="fill-text" />
        </g>
      ))}
    </svg>
  );
}

/** A quieter version for the side of the sign-in pages and section corners. */
export function WingArt({
  className,
  plain = false,
}: {
  className?: string;
  /** Only the wing: no light around it, no flight path. For busy corners. */
  plain?: boolean;
}) {
  const id = useId();
  const outer = fan(8, -2, -86, 330, 150);
  return (
    <svg
      viewBox="0 0 400 380"
      aria-hidden="true"
      className={cn("h-auto w-full overflow-visible", className)}
    >
      <Gradients id={id} />
      {plain ? null : <circle cx="120" cy="300" r="220" fill={`url(#${id}-orb)`} />}
      <g transform="translate(40 340)">
        {outer.map((f, i) => (
          <path
            key={f.angle}
            d={featherPath(f.length, f.width)}
            transform={`rotate(${f.angle})`}
            fill={`url(#${id}-ray)`}
            opacity={round(0.55 + (i / outer.length) * 0.4)}
          />
        ))}
      </g>
      <circle cx="40" cy="340" r="44" fill={`url(#${id}-sun)`} />
      {plain ? null : (
        <>
          <path
            d="M96 318C170 300 196 236 250 200C296 170 320 120 352 62"
            pathLength={1}
            fill="none"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeDasharray="1"
            className="stroke-text motion-safe:animate-draw"
          />
          <Bird x={360} y={46} size={1.3} />
          <Bird x={326} y={28} size={0.8} className="stroke-muted" />
        </>
      )}
    </svg>
  );
}

/** A thin line of sunrise under a heading or between sections. */
export function SunLine({ className }: { className?: string }) {
  return (
    <span aria-hidden="true" className={cn("bg-sunrise block h-1 w-12 rounded-full", className)} />
  );
}
