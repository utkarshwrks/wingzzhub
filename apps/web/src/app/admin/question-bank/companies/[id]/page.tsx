import type { Metadata } from "next";

import { LoadProblem } from "@/components/ui/state";
import { UUID_PATTERN } from "@/features/admin/format";
import {
  DeleteCompanyControl,
  DeleteRoundControl,
} from "@/features/admin/question-bank/admin-only/delete-controls";
import { BackToBank } from "@/features/admin/question-bank/back-link";
import { CompanyDetailScreen } from "@/features/admin/question-bank/company-detail";
import { requireStaff } from "@/features/admin/require-role";

export const metadata: Metadata = { title: "Company" };

/** Open to admins and trainers. Only an admin is given the delete buttons. */
export default async function StaffCompanyPage({ params }: { params: Promise<{ id: string }> }) {
  const me = await requireStaff();
  const { id } = await params;
  if (!UUID_PATTERN.test(id)) {
    return <LoadProblem kind="not_found" what="company" action={<BackToBank tab="companies" />} />;
  }
  // Decided here, on the server: a trainer's page is sent without the controls.
  const admin = me.role === "admin";
  return (
    <CompanyDetailScreen
      id={id}
      adminActions={admin ? <DeleteCompanyControl id={id} /> : null}
      roundAdminActions={admin ? <DeleteRoundControl /> : null}
    />
  );
}
