"use client";

import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/field";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";

type Feature = components["schemas"]["FeatureSetting"];
type Mode = Feature["mode"];

const MODES: { value: Mode; label: string }[] = [
  { value: "all_users", label: "Everyone signed in" },
  { value: "enrolled", label: "Enrolled students" },
  { value: "courses", label: "Students of certain courses" },
  { value: "coming_soon", label: "Coming soon (closed)" },
];

function FeatureRow({
  feature,
  courses,
}: {
  feature: Feature;
  courses: { id: string; title: string }[];
}) {
  const [saved, setSaved] = useState({ mode: feature.mode, courseIds: feature.course_ids });
  const [mode, setMode] = useState<Mode>(feature.mode);
  const [courseIds, setCourseIds] = useState<string[]>(feature.course_ids);

  const save = useMutation({
    mutationFn: () =>
      unwrap(
        api.PUT("/api/v1/admin/features/{feature_key}", {
          params: { path: { feature_key: feature.key } },
          body: { mode, course_ids: mode === "courses" ? courseIds : [] },
        }),
      ),
    onSuccess: (next) => {
      setSaved({ mode: next.mode, courseIds: next.course_ids });
      setCourseIds(next.course_ids);
    },
  });

  const dirty =
    mode !== saved.mode ||
    (mode === "courses" && [...courseIds].sort().join() !== [...saved.courseIds].sort().join());
  const incomplete = mode === "courses" && courseIds.length === 0;
  const selectId = `mode-${feature.key}`;

  return (
    <li className="flex flex-col gap-3 p-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <label htmlFor={selectId} className="font-semibold">
          {feature.title}
        </label>
        <Select
          id={selectId}
          value={mode}
          onChange={(e) => setMode(e.target.value as Mode)}
          className="sm:w-72"
        >
          {MODES.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </Select>
      </div>
      {mode === "courses" ? (
        <fieldset>
          <legend className="text-muted mb-1 text-sm">Open to students of</legend>
          <div className="flex flex-wrap gap-x-5">
            {courses.map((c) => (
              <label key={c.id} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-5 accent-(--accent)"
                  checked={courseIds.includes(c.id)}
                  onChange={(e) =>
                    setCourseIds((ids) =>
                      e.target.checked ? [...ids, c.id] : ids.filter((id) => id !== c.id),
                    )
                  }
                />
                {c.title}
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
      {save.error instanceof ApiError ? <Alert tone="danger">{save.error.message}</Alert> : null}
      {dirty ? (
        <div className="flex items-center gap-3">
          <Button
            size="sm"
            loading={save.isPending}
            disabled={incomplete}
            onClick={() => save.mutate()}
          >
            Save
          </Button>
          {incomplete ? (
            <span className="text-muted text-sm">Choose at least one course.</span>
          ) : null}
        </div>
      ) : save.isSuccess ? (
        <p role="status" className="text-success text-sm font-medium">
          Saved
        </p>
      ) : null}
    </li>
  );
}

export function FeatureAccessEditor({
  features,
  courses,
}: {
  features: Feature[];
  courses: { id: string; title: string }[];
}) {
  return (
    <ul className="divide-border border-border bg-surface divide-y rounded-lg border">
      {features.map((feature) => (
        <FeatureRow key={feature.key} feature={feature} courses={courses} />
      ))}
    </ul>
  );
}
