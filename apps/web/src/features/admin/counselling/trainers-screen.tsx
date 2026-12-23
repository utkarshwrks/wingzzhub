"use client";

import { useQuery } from "@tanstack/react-query";
import { Users } from "lucide-react";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState } from "@/components/ui/state";
import { DataTable, type Column } from "@/components/ui/table";
import { api, unwrap } from "@/lib/api/client";

import { counsellingKeys, type Scope, type TrainerState } from "./api";
import { AvailabilityEditor } from "./availability-editor";
import { COUNSELLING_PATHS } from "./counselling-tabs";
import { notBookableReasons } from "./rules";

const trainerHref = (id: string) => `${COUNSELLING_PATHS.trainers}/${id}`;

export const TRAINER_COLUMNS: Column<TrainerState>[] = [
  {
    id: "name",
    header: "Name",
    primary: true,
    cell: (t) => (
      <Link href={trainerHref(t.user_id)} className="underline-offset-4 hover:underline">
        {t.full_name}
      </Link>
    ),
  },
  { id: "role", header: "Role", cell: (t) => (t.role === "admin" ? "Admin" : "Trainer") },
  {
    id: "bookable",
    header: "Students can book",
    cell: (t) =>
      t.bookable ? (
        <Badge tone="success">Yes</Badge>
      ) : (
        <span className="inline-flex flex-col items-end gap-1 md:items-start">
          <Badge tone="neutral">No</Badge>
          <span className="text-muted text-xs">{notBookableReasons(t).join(" · ")}</span>
        </span>
      ),
  },
  { id: "windows", header: "Weekly hours", align: "right", cell: (t) => t.weekly_windows },
  { id: "upcoming", header: "Upcoming", align: "right", cell: (t) => t.upcoming_bookings },
];

/** Every trainer and admin, and whether students can book them. Admins only. */
export function TrainersScreen() {
  const trainers = useQuery({
    queryKey: counsellingKeys.trainers,
    queryFn: () => unwrap(api.GET("/api/v1/admin/counselling/trainers")),
  });
  return (
    <div className="flex flex-col gap-5">
      <p className="text-muted text-sm">
        A trainer can be booked when their account is active, bookings are switched on, and they
        have a meeting link and weekly hours. Open a trainer to set these up for them.
      </p>
      <QueryState
        query={trainers}
        what="list of trainers"
        isEmpty={(data) => data.items.length === 0}
        empty={
          <EmptyState
            icon={<Users aria-hidden="true" />}
            title="No trainers yet"
            description="Add a trainer on the Team page first."
          />
        }
      >
        {(data) => (
          <DataTable
            caption="Trainers"
            columns={TRAINER_COLUMNS}
            rows={data.items}
            rowKey={(t) => t.user_id}
            actions={(t) => (
              <Button asChild size="sm" variant="secondary" className="h-11">
                <Link href={trainerHref(t.user_id)}>
                  Set up
                  <span className="sr-only"> counselling for {t.full_name}</span>
                </Link>
              </Button>
            )}
          />
        )}
      </QueryState>
    </div>
  );
}

/** One trainer's profile, hours and exceptions, edited by an admin. */
export function TrainerScreen({ userId }: { userId: string }) {
  const scope: Scope = { kind: "trainer", userId };
  const profile = useQuery({
    queryKey: counsellingKeys.profile(scope),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/admin/counselling/trainers/{user_id}/profile", {
          params: { path: { user_id: userId } },
        }),
      ),
  });
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={profile.data ? `Counselling: ${profile.data.full_name}` : "Counselling set-up"}
        description="Change this trainer's profile, weekly hours, time off and extra hours."
        back={{ href: COUNSELLING_PATHS.trainers, label: "Trainers" }}
      />
      {/* A trainer who does not exist is one "not found", not three. */}
      <QueryState query={profile} what="trainer">
        {() => <AvailabilityEditor scope={scope} />}
      </QueryState>
    </div>
  );
}
