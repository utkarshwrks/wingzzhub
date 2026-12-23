import type { ReactNode } from "react";

import { Alert } from "@/components/ui/alert";

import { Dashboard } from "./dashboard";
import type { Dashboard as DashboardData } from "./grid";

/**
 * The progress dashboard's place on the home page.
 *
 * - Loaded, with courses: the dashboard.
 * - Loaded, but with no course open today: the plain home (`fallback`), which
 *   already says what to do about that.
 * - Not loaded (`undefined`): the plain home again, under a calm line saying
 *   progress could not be shown. Nothing the student can open is taken away.
 */
export function ProgressSection({
  data,
  fallback,
}: {
  data: DashboardData | undefined;
  fallback: ReactNode;
}) {
  if (data && data.courses.length > 0) return <Dashboard data={data} />;
  return (
    <>
      {data ? null : (
        <Alert tone="warning" live={false} title="We could not load your progress">
          Your courses are below and still open.{" "}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- a full page load on purpose: a link to the page we are on would not ask the server again */}
          <a href="/" className="font-semibold underline underline-offset-4">
            Load the page again
          </a>{" "}
          to see your progress.
        </Alert>
      )}
      {fallback}
    </>
  );
}
