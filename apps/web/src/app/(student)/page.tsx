import { StudentHome } from "@/features/home/student-home";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export default async function HomePage() {
  const me = await requireMe();
  const api = await serverApi();
  const leaderboard = me.features.find((f) => f.key === "leaderboard");
  const showToppers = Boolean(leaderboard?.allowed) && leaderboard?.mode !== "coming_soon";

  const [courses, toppers] = await Promise.all([
    call(() => api.GET("/api/v1/courses")),
    // An extra: if it fails for any reason, home still renders without it.
    showToppers
      ? call(() =>
          api.GET("/api/v1/leaderboard/toppers", { params: { query: { days: 7, top: 3 } } }),
        ).catch(() => [])
      : [],
  ]);
  return <StudentHome me={me} courses={courses} toppers={toppers} />;
}
