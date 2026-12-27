import type { Metadata } from "next";

import { requireAdmin } from "@/features/admin/require-role";
import { MoviesScreen } from "@/features/admin/weekly/movies-screen";

export const metadata: Metadata = { title: "Movies" };

export default async function AdminMoviesPage() {
  await requireAdmin();
  return <MoviesScreen />;
}
