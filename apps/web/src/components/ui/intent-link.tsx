"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ComponentProps } from "react";

/** How long the pointer must rest on a link before its page is fetched ahead. */
export const INTENT_DELAY_MS = 120;

/**
 * A link that fetches its page in advance only once someone shows they mean
 * to use it: the pointer rests on it, a finger touches it, or the keyboard
 * reaches it. The tap that follows is still answered from that head start.
 *
 * An ordinary link fetches ahead as soon as it is on screen. Where many links
 * are on screen at once (the frame's menus, the tiles on the home page) that
 * is a dozen or more requests competing with the page's own content on a slow
 * connection, most of them for pages that will not be opened.
 *
 * The pointer has to rest for a moment: a sweep across the menu on the way to
 * something else passes over every link in it, and each fetch-ahead makes the
 * server ask the API who is signed in. Without the pause that was a burst of
 * up to nine such questions at once.
 */
export function IntentLink(props: Omit<ComponentProps<typeof Link>, "prefetch">) {
  const [wanted, setWanted] = useState(false);
  const resting = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = () => {
    if (resting.current) clearTimeout(resting.current);
    resting.current = null;
  };
  useEffect(() => cancel, []);
  const want = wanted ? undefined : () => setWanted(true);
  return (
    <Link
      {...props}
      // `null` is the framework's own behaviour; `false` is no fetching ahead.
      prefetch={wanted ? null : false}
      onPointerEnter={
        wanted
          ? undefined
          : (event) => {
              // A finger is already a decision; `onTouchStart` deals with it.
              if (event.pointerType === "touch") return;
              cancel();
              resting.current = setTimeout(() => setWanted(true), INTENT_DELAY_MS);
            }
      }
      onPointerLeave={cancel}
      onTouchStart={want}
      onFocus={want}
    />
  );
}
