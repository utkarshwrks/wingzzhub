import { AppShell } from "@/components/shell/app-shell";
import { studentNav } from "@/components/shell/nav";
import { Watermark } from "@/components/shell/watermark";
import { StudentHome } from "@/features/home/student-home";

import { COURSES, GENERAL_USER, STUDENT } from "../fixtures";

export default async function DesignHome({
  searchParams,
}: {
  searchParams: Promise<{ as?: string }>;
}) {
  const me = (await searchParams).as === "user" ? GENERAL_USER : STUDENT;
  const courses = me.role === "user" ? COURSES.map((c) => ({ ...c, has_access: false })) : COURSES;
  return (
    <>
      <AppShell
        nav={studentNav(me.features)}
        user={{ name: me.full_name, email: me.email }}
        homeHref="/design/home"
        navLabel="Sections"
      >
        <StudentHome me={me} courses={courses} />
      </AppShell>
      {me.role === "student" ? <Watermark name={me.full_name} phone={me.phone} /> : null}
    </>
  );
}
