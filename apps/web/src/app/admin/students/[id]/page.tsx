import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { LoadProblem } from "@/components/ui/state";
import { UUID_PATTERN } from "@/features/admin/format";
import { requireAdmin } from "@/features/admin/require-role";
import { StudentScreen } from "@/features/admin/students/student-screen";

export const metadata: Metadata = { title: "Student" };

export default async function StudentPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const { id } = await params;
  if (!UUID_PATTERN.test(id)) {
    return (
      <LoadProblem
        kind="not_found"
        what="student"
        action={
          <Button asChild variant="secondary">
            <Link href="/admin/students">
              <ArrowLeft aria-hidden="true" />
              All students
            </Link>
          </Button>
        }
      />
    );
  }
  return <StudentScreen id={id} />;
}
