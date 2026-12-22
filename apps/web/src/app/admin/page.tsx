import type { Metadata } from "next";

import { AdminDashboard } from "@/features/admin/dashboard";
import { call, serverApi } from "@/lib/api/server";

export const metadata: Metadata = { title: "Admin" };

export default async function AdminPage() {
  const api = await serverApi();
  const [overview, students] = await Promise.all([
    call(() => api.GET("/api/v1/admin/overview")),
    call(() => api.GET("/api/v1/admin/students", { params: { query: { limit: 5 } } })),
  ]);
  return <AdminDashboard overview={overview} recent={students.items} />;
}
