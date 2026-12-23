import type { Metadata } from "next";
import Link from "next/link";

import { QueryProvider } from "@/app/providers";
import { Alert } from "@/components/ui/alert";
import { PageHeader } from "@/components/ui/page-header";
import { CounsellingScreen } from "@/features/counselling/counselling-screen";
import { loadCounsellingSeed } from "@/features/counselling/server-seed";
import { featureGate } from "@/features/home/locked";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "Counselling" };

export default async function CounsellingPage() {
  const me = await requireMe();
  const gate = featureGate(me.features, "counselling");
  if (gate) return gate;

  // Booking is for students: the API refuses a trainer or an admin who tries
  // to book. Staff are pointed to their own counselling pages instead of a
  // booking form that could only fail. (A link, not an import: nothing from
  // the staff screens is loaded here.)
  if (me.role === "admin" || me.role === "trainer") {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Counselling" description="This page is where students book sessions." />
        <Alert tone="info" live={false} title="You are signed in as staff">
          <p>
            Staff cannot book sessions here. To see the sessions booked with you and set your hours,
            go to{" "}
            <Link href="/admin/counselling" className="font-semibold underline underline-offset-4">
              Counselling for staff
            </Link>
            .
          </p>
        </Alert>
      </div>
    );
  }

  // Slots and bookings change while the page is open, so the screen loads and
  // reloads them in the browser. The API checks the feature again on each call.
  // The server asks once first, so the page arrives with the sessions and
  // the open times already on it; whatever it could not get, the screen asks
  // for itself.
  const initial = await loadCounsellingSeed();

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Counselling"
        description="Book a one-to-one session with a trainer, and see the sessions you have."
      />
      <QueryProvider>
        <CounsellingScreen initial={initial} />
      </QueryProvider>
    </div>
  );
}
