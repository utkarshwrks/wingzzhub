import type { Metadata } from "next";

import { FeatureAccessEditor } from "@/features/admin/feature-access-editor";
import { requireAdmin } from "@/features/admin/require-role";
import { call, serverApi } from "@/lib/api/server";

export const metadata: Metadata = { title: "Access" };

export default async function FeaturesPage() {
  await requireAdmin();
  const api = await serverApi();
  const [features, courses] = await Promise.all([
    call(() => api.GET("/api/v1/admin/features")),
    call(() => api.GET("/api/v1/courses")),
  ]);
  return (
    <div className="flex flex-col gap-5">
      <header>
        <h1 className="text-2xl font-bold sm:text-3xl">Who can use what</h1>
        <p className="text-muted mt-1">
          Changes apply as soon as you press Save. The server checks these rules on every request.
        </p>
      </header>
      <FeatureAccessEditor
        features={features}
        courses={courses.map((c) => ({ id: c.id, title: c.title }))}
      />
    </div>
  );
}
