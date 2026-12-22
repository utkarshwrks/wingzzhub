import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { LoadProblem } from "@/components/ui/state";
import { UUID_PATTERN } from "@/features/admin/format";
import { requireStaff } from "@/features/admin/require-role";
import { ReviewScreen } from "@/features/admin/reviews/review-screen";

export const metadata: Metadata = { title: "Review" };

/** Open to admins and trainers. Only an admin is given the delete button. */
export default async function ReviewPage({ params }: { params: Promise<{ id: string }> }) {
  const me = await requireStaff();
  const { id } = await params;
  if (!UUID_PATTERN.test(id)) {
    return (
      <LoadProblem
        kind="not_found"
        what="submission"
        action={
          <Button asChild variant="secondary">
            <Link href="/admin/reviews">
              <ArrowLeft aria-hidden="true" />
              Review queue
            </Link>
          </Button>
        }
      />
    );
  }
  return <ReviewScreen id={id} canDelete={me.role === "admin"} />;
}
