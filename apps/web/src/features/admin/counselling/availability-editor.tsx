"use client";

import { useQuery } from "@tanstack/react-query";

import { Card, CardBody } from "@/components/ui/card";
import { QueryState } from "@/components/ui/query-state";

import { counsellingKeys, hoursApi, type Scope } from "./api";
import { Exceptions } from "./exceptions";
import { ProfileForm } from "./profile-form";
import { WeeklyHours } from "./weekly-hours";

/**
 * A trainer's counselling set-up: profile, weekly hours, and time off or
 * extra hours. The trainer's own screen and the admin's screen for any
 * trainer are this one component with a different scope.
 */
export function AvailabilityEditor({ scope }: { scope: Scope }) {
  const calls = hoursApi(scope);
  const profile = useQuery({ queryKey: counsellingKeys.profile(scope), queryFn: calls.profile });
  const windows = useQuery({ queryKey: counsellingKeys.windows(scope), queryFn: calls.windows });
  const exceptions = useQuery({
    queryKey: counsellingKeys.exceptions(scope),
    queryFn: calls.exceptions,
  });

  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby="availability-profile" className="flex flex-col gap-3">
        <h2 id="availability-profile" className="text-lg font-semibold">
          Profile
        </h2>
        <Card>
          <CardBody>
            <QueryState query={profile} what="profile">
              {(data) => (
                // A fresh form when another trainer's profile is opened.
                <ProfileForm key={data.user_id} scope={scope} profile={data} />
              )}
            </QueryState>
          </CardBody>
        </Card>
      </section>

      <section aria-labelledby="availability-hours" className="flex flex-col gap-3">
        <h2 id="availability-hours" className="text-lg font-semibold">
          Weekly hours
        </h2>
        <QueryState query={windows} what="list of weekly hours">
          {(data) => <WeeklyHours scope={scope} windows={data.items} />}
        </QueryState>
      </section>

      <section aria-labelledby="availability-exceptions" className="flex flex-col gap-3">
        <h2 id="availability-exceptions" className="text-lg font-semibold">
          Time off and extra hours
        </h2>
        <QueryState query={exceptions} what="list of time off and extra hours">
          {(data) => <Exceptions scope={scope} entries={data.items} />}
        </QueryState>
      </section>
    </div>
  );
}
