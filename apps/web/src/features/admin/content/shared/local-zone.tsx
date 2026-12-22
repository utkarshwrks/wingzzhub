"use client";

import { useSyncExternalStore } from "react";

import { localZoneLabel } from "./format";

const subscribe = () => () => {};
let cached: string | null = null;
const read = () => (cached ??= localZoneLabel());

/** This device's time zone, known only in the browser ("" while the page is still server-made). */
export function useLocalZone(): string {
  return useSyncExternalStore(subscribe, read, () => "");
}

/** Says which time zone the times on the screen are in. */
export function LocalZoneNote({ className }: { className?: string }) {
  const zone = useLocalZone();
  return (
    <p className={className ?? "text-muted text-sm"}>
      Times are shown in your device&apos;s time zone{zone ? `: ${zone}` : ""}.
    </p>
  );
}
