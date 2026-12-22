import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { LessonEditor } from "@/features/admin/content/lesson-editor";
import { isUuid } from "@/features/admin/content/shared/format";
import { requireAdmin } from "@/features/admin/require-role";

export const metadata: Metadata = { title: "Edit lesson" };

export default async function LessonPage({ params }: { params: Promise<{ lessonId: string }> }) {
  await requireAdmin();
  const { lessonId } = await params;
  if (!isUuid(lessonId)) notFound();
  return <LessonEditor lessonId={lessonId} />;
}
