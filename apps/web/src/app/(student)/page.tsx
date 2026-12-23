import { Suspense } from "react";

import { Alert } from "@/components/ui/alert";
import { SlowNotice } from "@/components/ui/slow-notice";
import { DashboardSkeleton } from "@/features/home/dashboard/dashboard";
import { ProgressSection } from "@/features/home/dashboard/section";
import { early, seed } from "@/features/home/server-load";
import {
  Explore,
  HomeHeader,
  HomeStack,
  MoreCourses,
  MyCourses,
  MyCoursesSkeleton,
} from "@/features/home/student-home";
import { Toppers } from "@/features/home/toppers";
import {
  call,
  getDashboard,
  serverApi,
  type CourseCard,
  type Dashboard as DashboardData,
  type Me,
} from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

/**
 * Student home.
 *
 * The greeting and the section tiles need only "who is signed in", so they
 * are sent as soon as that is known. The course catalogue and last week's
 * toppers are asked for at the same time and each fills its own place when it
 * arrives: one slow answer never holds the rest of the page back, and never
 * blanks it.
 *
 * An enrolled student gets the progress dashboard (`features/home/dashboard/`)
 * between the greeting and the tiles. It is asked for with the rest and
 * streamed into its own place. If it cannot be loaded, the plain list of
 * their courses is shown instead, with a line saying so.
 */
export default async function HomePage() {
  // Asked for before "who is signed in" has answered, so the two overlap. The
  // sign-in check still has its say first, below. A failure here gives
  // `undefined` (or leaves for the sign-in page if the session has ended).
  const coursesLoading = early(() =>
    seed(async () => {
      const api = await serverApi();
      return call(() => api.GET("/api/v1/courses"));
    }),
  );
  const progressLoading = early(() => seed(getDashboard));
  const me = await requireMe();
  const enrolled = me.role === "student" && me.enrollments.some((e) => e.has_access);
  const leaderboard = me.features.find((f) => f.key === "leaderboard");
  const showToppers = Boolean(leaderboard?.allowed) && leaderboard?.mode !== "coming_soon";

  return (
    <HomeStack>
      <HomeHeader me={me} />
      {enrolled ? (
        <Suspense fallback={<DashboardSkeleton />}>
          <Progress me={me} loading={progressLoading} courses={coursesLoading} />
        </Suspense>
      ) : (
        <Suspense
          fallback={
            <>
              <MyCoursesSkeleton me={me} />
              <SlowNotice className="-mt-4" />
            </>
          }
        >
          <CoursesFirst me={me} loading={coursesLoading} />
        </Suspense>
      )}
      {showToppers ? (
        // An extra: nothing is shown while it loads, or if it fails.
        <Suspense fallback={null}>
          <LastWeek />
        </Suspense>
      ) : null}
      <Explore me={me} compact={enrolled} />
      <Suspense fallback={null}>
        <CoursesRest me={me} loading={coursesLoading} />
      </Suspense>
    </HomeStack>
  );
}

/** The dashboard, or the plain course list when there is none to show. */
async function Progress({
  me,
  loading,
  courses,
}: {
  me: Me;
  loading: Promise<DashboardData | undefined>;
  courses: Promise<CourseCard[] | undefined>;
}) {
  return (
    <ProgressSection data={await loading} fallback={<CoursesFirst me={me} loading={courses} />} />
  );
}

async function CoursesFirst({
  me,
  loading,
}: {
  me: Me;
  loading: Promise<CourseCard[] | undefined>;
}) {
  const courses = await loading;
  return (
    <>
      <MyCourses me={me} courses={courses} />
      {courses ? null : (
        <Alert tone="warning" live={false} title="We could not load the course list">
          Your own courses are shown above and still open. To see the rest,{" "}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- a full page load on purpose: a link to the page we are on would not ask the server again */}
          <a href="/" className="font-semibold underline underline-offset-4">
            load the page again
          </a>
          .
        </Alert>
      )}
    </>
  );
}

async function CoursesRest({
  me,
  loading,
}: {
  me: Me;
  loading: Promise<CourseCard[] | undefined>;
}) {
  const courses = await loading;
  return courses ? <MoreCourses me={me} courses={courses} /> : null;
}

async function LastWeek() {
  const toppers = await seed(async () => {
    const api = await serverApi();
    return call(() =>
      api.GET("/api/v1/leaderboard/toppers", { params: { query: { days: 7, top: 3 } } }),
    );
  });
  return <Toppers quizzes={toppers ?? []} />;
}
