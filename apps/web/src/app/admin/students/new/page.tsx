import type { Metadata } from "next";

import { PageHeader } from "@/components/ui/page-header";
import { LinkTabs } from "@/components/ui/tabs";
import { AddStudentForm } from "@/features/admin/add-student-form";
import { requireAdmin } from "@/features/admin/require-role";
import { UpgradeUser } from "@/features/admin/students/upgrade-user";
import { call, serverApi } from "@/lib/api/server";

export const metadata: Metadata = { title: "Add student" };

const NEW = "/admin/students/new";
const EXISTING = "/admin/students/new?from=existing";

export default async function NewStudentPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string | string[] }>;
}) {
  await requireAdmin();
  const existing = (await searchParams).from === "existing";

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-5">
      <PageHeader
        title="Add student"
        back={{ href: "/admin/students", label: "All students" }}
        description={
          existing
            ? "For someone who already signed up on their own. Enrolling them in a course makes them a student; they keep their password."
            : "Creates the account with a temporary password. The student must choose their own password when they first sign in."
        }
      />
      <LinkTabs
        label="How to add"
        tabs={[
          { href: NEW, label: "New account" },
          { href: EXISTING, label: "Existing free account" },
        ]}
        current={existing ? EXISTING : NEW}
      />
      {existing ? <UpgradeUser /> : <NewAccount />}
    </div>
  );
}

async function NewAccount() {
  const api = await serverApi();
  const courses = await call(() => api.GET("/api/v1/courses"));
  return (
    <div className="max-w-xl">
      <AddStudentForm courses={courses.map((c) => ({ id: c.id, title: c.title }))} />
    </div>
  );
}
