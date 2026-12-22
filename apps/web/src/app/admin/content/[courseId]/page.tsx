import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { CourseScreen } from "@/features/admin/content/course-screen";
import { isUuid } from "@/features/admin/content/shared/format";
import { requireAdmin } from "@/features/admin/require-role";

export const metadata: Metadata = { title: "Course" };

export default async function CoursePage({ params }: { params: Promise<{ courseId: string }> }) {
  await requireAdmin();
  const { courseId } = await params;
  if (!isUuid(courseId)) notFound();
  return <CourseScreen courseId={courseId} />;
}
