import type { Metadata } from "next";

import { isLibraryKind } from "@/features/admin/library/kinds";
import { LibraryScreen } from "@/features/admin/library/library-screen";
import { requireAdmin } from "@/features/admin/require-role";

export const metadata: Metadata = { title: "Library" };

export default async function LibraryPage({
  searchParams,
}: {
  searchParams: Promise<{ kind?: string }>;
}) {
  await requireAdmin();
  const { kind } = await searchParams;
  return <LibraryScreen kind={isLibraryKind(kind) ? kind : "newsletter"} />;
}
