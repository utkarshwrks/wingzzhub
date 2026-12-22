import "server-only";

import { notFound } from "next/navigation";

import type { Me } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

/**
 * Role checks for pages under /admin. The layout cannot see which page is
 * being asked for, so every admin page calls one of these first.
 *
 * Anyone without the role gets the ordinary "not found" page: the screen is
 * never rendered for them, and they cannot tell that it exists. The API
 * enforces the same rule again on every request.
 */

/** Admins only. Call at the top of every admin page that trainers must not see. */
export async function requireAdmin(): Promise<Me> {
  const me = await requireMe();
  if (me.role !== "admin") notFound();
  return me;
}

/** Admins and trainers: the review queue, counselling and question bank pages. */
export async function requireStaff(): Promise<Me> {
  const me = await requireMe();
  if (me.role !== "admin" && me.role !== "trainer") notFound();
  return me;
}
