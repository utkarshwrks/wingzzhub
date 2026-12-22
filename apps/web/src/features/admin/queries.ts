"use client";

import { useQuery } from "@tanstack/react-query";

import { api, unwrap } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";

export type Schemas = components["schemas"];

export interface CourseOption {
  id: string;
  title: string;
  /** Drafts can be given to a student before they are published. */
  draft: boolean;
}

/** Query keys for the people screens, so one change can refresh the others. */
export const adminKeys = {
  overview: ["admin", "overview"] as const,
  courses: ["admin", "course-options"] as const,
  students: ["admin", "students"] as const,
  student: (id: string) => ["admin", "student", id] as const,
  devices: (id: string) => ["admin", "student", id, "devices"] as const,
  studentPayments: (id: string) => ["admin", "student", id, "payments"] as const,
  users: ["admin", "users"] as const,
  fees: ["admin", "fees"] as const,
  payments: ["admin", "payments"] as const,
  team: ["admin", "team"] as const,
  audit: ["admin", "audit"] as const,
  queue: ["staff", "submissions"] as const,
  submission: (id: string) => ["staff", "submission", id] as const,
};

/** Every course, drafts included, for filters and for enrolling a student. Admins only. */
export function useAdminCourses() {
  return useQuery({
    queryKey: adminKeys.courses,
    queryFn: async (): Promise<CourseOption[]> => {
      const courses = await unwrap(api.GET("/api/v1/admin/courses"));
      return courses.map((c) => ({ id: c.id, title: c.title, draft: !c.is_published }));
    },
    staleTime: 5 * 60_000,
  });
}
