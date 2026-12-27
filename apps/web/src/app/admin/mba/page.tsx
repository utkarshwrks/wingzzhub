import type { Metadata } from "next";

import { requireStaff } from "@/features/admin/require-role";
import { isMbaSection } from "@/features/admin/weekly/mba-forms";
import { MbaScreen } from "@/features/admin/weekly/mba-screen";

export const metadata: Metadata = { title: "MBA corner" };

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ section?: string | string[] }>;
}) {
  const me = await requireStaff();
  const { section } = await searchParams;
  const asked = typeof section === "string" ? section : undefined;
  return (
    <MbaScreen
      key={isMbaSection(asked) ? asked : "case-studies"}
      section={isMbaSection(asked) ? asked : "case-studies"}
      canDelete={me.role === "admin"}
    />
  );
}
