import { StudentHome } from "@/features/home/student-home";
import { early } from "@/features/home/server-load";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export default async function HomePage() {
  // Asking for the courses does not have to wait for "who is signed in":
  // both are asked for at the same time. The sign-in check still has its say
  // first, below.
  const coursesLoading = early(async () => {
    const api = await serverApi();
    return call(() => api.GET("/api/v1/courses"));
  });
  const me = await requireMe();
  const api = await serverApi();
  const leaderboard = me.features.find((f) => f.key === "leaderboard");
  const showToppers = Boolean(leaderboard?.allowed) && leaderboard?.mode !== "coming_soon";

  const [courses, toppers] = await Promise.all([
    coursesLoading,
    // An extra: if it fails for any reason, home still renders without it.
    showToppers
      ? call(() =>
          api.GET("/api/v1/leaderboard/toppers", { params: { query: { days: 7, top: 3 } } }),
        ).catch(() => [])
      : [],
  ]);
  return <StudentHome me={me} courses={courses} toppers={toppers} />;
}
