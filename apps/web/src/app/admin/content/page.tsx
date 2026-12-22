import type { Metadata } from "next";

import { CoursesScreen } from "@/features/admin/content/courses-screen";
import { requireAdmin } from "@/features/admin/require-role";

export const metadata: Metadata = { title: "Content" };

export default async function ContentPage() {
  await requireAdmin();
  return <CoursesScreen />;
}
