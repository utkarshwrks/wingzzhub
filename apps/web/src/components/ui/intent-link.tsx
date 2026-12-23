"use client";

import Link from "next/link";
import { useState, type ComponentProps } from "react";

/**
 * A link that fetches its page in advance only once someone shows they mean
 * to use it: the pointer comes over it, a finger touches it, or the keyboard
 * reaches it. The tap that follows is still answered from that head start.
 *
 * An ordinary link fetches ahead as soon as it is on screen. Where many links
 * are on screen at once (the frame's menus, the tiles on the home page) that
 * is a dozen or more requests competing with the page's own content on a slow
 * connection, most of them for pages that will not be opened.
 */
export function IntentLink(props: Omit<ComponentProps<typeof Link>, "prefetch">) {
  const [wanted, setWanted] = useState(false);
  const want = wanted ? undefined : () => setWanted(true);
  return (
    <Link
      {...props}
      // `null` is the framework's own behaviour; `false` is no fetching ahead.
      prefetch={wanted ? null : false}
      onPointerEnter={want}
      onTouchStart={want}
      onFocus={want}
    />
  );
}
