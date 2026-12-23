"use client";

import type { QueryClient } from "@tanstack/react-query";
import { KeyRound, LogOut } from "lucide-react";

import { Avatar } from "@/components/ui/avatar";
import {
  Dropdown,
  DropdownContent,
  DropdownItem,
  DropdownLabel,
  DropdownSeparator,
  DropdownTrigger,
} from "@/components/ui/dropdown";
import { signOutAction } from "@/lib/auth/actions";
import { tabQueryClient } from "@/lib/tab-query-client";

/**
 * Signs out and leaves nothing of this account behind in the tab.
 *
 * Everything loaded for this user (lists of students, fees, drafts, one-time
 * passwords still held by a finished request) is dropped first, then the
 * session is ended on the server, and the tab finishes with a full page load.
 * A full load, rather than a move inside the app, throws away every piece of
 * in-memory state, so the next person to sign in on this browser starts clean.
 * The page is replaced even if the server call fails: the login page is safe
 * to show, and a session that could not be ended is still refused there.
 */
export async function leaveSession({
  client,
  signOut = signOutAction,
  go = (path: string) => window.location.replace(path),
}: {
  /** The tab's query client, or null when no page of this visit has loaded data in the browser. */
  client: QueryClient | null;
  signOut?: () => Promise<unknown>;
  go?: (path: string) => void;
}): Promise<void> {
  try {
    await client?.cancelQueries();
    client?.clear();
    // Loaded only now: the upload helper is not needed until someone signs
    // out, and the login page forgets the notes again in case this fails.
    const { forgetUploads } = await import("@/lib/uploads/upload");
    forgetUploads();
    await signOut();
  } catch {
    // Nothing useful to show: the login page is the next stop either way.
  } finally {
    client?.clear();
    go("/login");
  }
}

export function UserMenu({ name, email }: { name: string; email: string }) {
  return (
    <Dropdown>
      <DropdownTrigger className="tap-target inline-flex items-center justify-center rounded-full">
        <Avatar name={name} />
        <span className="sr-only">Account menu for {name}</span>
      </DropdownTrigger>
      <DropdownContent>
        <DropdownLabel>
          <span className="block font-semibold">{name}</span>
          <span className="text-muted block truncate">{email}</span>
        </DropdownLabel>
        <DropdownSeparator />
        <DropdownItem href="/change-password">
          <KeyRound aria-hidden="true" />
          Change password
        </DropdownItem>
        <DropdownItem onSelect={() => void leaveSession({ client: tabQueryClient() })}>
          <LogOut aria-hidden="true" />
          Sign out
        </DropdownItem>
      </DropdownContent>
    </Dropdown>
  );
}
