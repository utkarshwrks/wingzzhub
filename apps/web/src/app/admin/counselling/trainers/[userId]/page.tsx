import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { LoadProblem } from "@/components/ui/state";
import { TrainerScreen } from "@/features/admin/counselling/trainers-screen";
import { UUID_PATTERN } from "@/features/admin/format";
import { requireAdmin } from "@/features/admin/require-role";

export const metadata: Metadata = { title: "Trainer counselling set-up" };

/** Admins only: change any trainer's profile, hours and exceptions. */
export default async function CounsellingTrainerPage({
  params,
}: {
  params: Promise<{ userId: string }>;
}) {
  await requireAdmin();
  const { userId } = await params;
  if (!UUID_PATTERN.test(userId)) {
    return (
      <LoadProblem
        kind="not_found"
        what="trainer"
        action={
          <Button asChild variant="secondary">
            <Link href="/admin/counselling/trainers">
              <ArrowLeft aria-hidden="true" />
              Trainers
            </Link>
          </Button>
        }
      />
    );
  }
  return <TrainerScreen userId={userId} />;
}
