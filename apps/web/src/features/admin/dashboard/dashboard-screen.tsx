"use client";

import { useQuery } from "@tanstack/react-query";

import { PageHeader } from "@/components/ui/page-header";
import { QueryState } from "@/components/ui/query-state";
import { Skeleton } from "@/components/ui/state";
import { api, unwrap } from "@/lib/api/client";

import { AdminDashboard } from "../dashboard";
import { adminKeys } from "../queries";

/** Loads the dashboard's numbers and shows them, with loading and retry states. */
export function DashboardScreen() {
  const dashboard = useQuery({
    queryKey: adminKeys.overview,
    queryFn: async () => {
      const [overview, students] = await Promise.all([
        unwrap(api.GET("/api/v1/admin/overview")),
        unwrap(api.GET("/api/v1/admin/students", { params: { query: { limit: 5 } } })),
      ]);
      return { overview, recent: students.items };
    },
  });

  return (
    <QueryState
      query={dashboard}
      what="dashboard"
      loading={
        <div role="status" aria-label="Loading dashboard" className="flex flex-col gap-6">
          <PageHeader title="Dashboard" description="WINGZ Academy at a glance." />
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {Array.from({ length: 8 }, (_, i) => (
              <Skeleton key={i} className="h-28 w-full" />
            ))}
          </div>
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-56 w-full" />
        </div>
      }
    >
      {(data) => <AdminDashboard overview={data.overview} recent={data.recent} />}
    </QueryState>
  );
}
