import { AppShell } from "@/components/shell/app-shell";
import { studentNav } from "@/components/shell/nav";
import { Watermark } from "@/components/shell/watermark";
import { ProgressSection } from "@/features/home/dashboard/section";
import {
  Explore,
  HomeHeader,
  HomeStack,
  MoreCourses,
  StudentHome,
} from "@/features/home/student-home";

import { COURSES, DASHBOARD, GENERAL_USER, STUDENT } from "../fixtures";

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
        {me.role === "student" ? (
          // What an enrolled student sees: the page's own parts, with made-up progress.
          <HomeStack>
            <HomeHeader me={me} />
            <ProgressSection data={DASHBOARD} fallback={null} />
            <Explore me={me} compact />
            <MoreCourses me={me} courses={courses} />
          </HomeStack>
        ) : (
          <StudentHome me={me} courses={courses} />
        )}
      </AppShell>
      {me.role === "student" ? <Watermark name={me.full_name} phone={me.phone} /> : null}
    </>
  );
}
