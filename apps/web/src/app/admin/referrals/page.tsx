import type { Metadata } from "next";

import { ReferralsScreen } from "@/features/admin/referrals/referrals-screen";
import { requireAdmin } from "@/features/admin/require-role";

export const metadata: Metadata = { title: "Referral codes" };

export default async function ReferralsPage() {
  await requireAdmin();
  return <ReferralsScreen />;
}
