import { StudentHome } from "@/features/home/student-home";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export default async function HomePage() {
  const me = await requireMe();
  const api = await serverApi();
  const courses = await call(() => api.GET("/api/v1/courses"));
  return <StudentHome me={me} courses={courses} />;
}
