import type { Metadata } from "next";

import { AddStudentForm } from "@/features/admin/add-student-form";
import { call, serverApi } from "@/lib/api/server";

export const metadata: Metadata = { title: "Add student" };

export default async function NewStudentPage() {
  const api = await serverApi();
  const courses = await call(() => api.GET("/api/v1/courses"));
  return (
    <div className="mx-auto flex max-w-xl flex-col gap-5">
      <header>
        <h1 className="text-2xl font-bold sm:text-3xl">Add student</h1>
        <p className="text-muted mt-1">
          Creates the account with a temporary password. The student must choose their own password
          when they first sign in.
        </p>
      </header>
      <AddStudentForm courses={courses.map((c) => ({ id: c.id, title: c.title }))} />
    </div>
  );
}
