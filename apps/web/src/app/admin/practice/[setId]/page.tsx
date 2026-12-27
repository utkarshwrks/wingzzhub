import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { requireStaff } from "@/features/admin/require-role";
import { PracticeSetScreen } from "@/features/admin/weekly/practice-set-screen";
import { isUuid } from "@/features/home/access";

export const metadata: Metadata = { title: "Practice set" };

export default async function Page({ params }: { params: Promise<{ setId: string }> }) {
  const me = await requireStaff();
  const { setId } = await params;
  if (!isUuid(setId)) notFound();
  return <PracticeSetScreen setId={setId} canDelete={me.role === "admin"} />;
}
