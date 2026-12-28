import { BriefcaseBusiness, FileUser } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { Alert } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { EmptyState } from "@/components/ui/state";
import { LinkTabs } from "@/components/ui/tabs";
import { hrefWith, oneOf, pageParam } from "@/features/corners/filters";
import { ExternalLink } from "@/features/home/external-link";
import { featureGate, PageProblem } from "@/features/home/locked";
import { load } from "@/features/home/server-load";
import { JobCard } from "@/features/opportunities/job-card";
import { DESCRIPTION, TITLE } from "@/features/opportunities/logic";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: TITLE };

const PAGE_SIZE = 20;
type Query = Record<string, string | string[] | undefined>;

export default async function OpportunitiesPage({
  searchParams,
}: {
  searchParams: Promise<Query>;
}) {
  const [me, query] = await Promise.all([requireMe(), searchParams]);
  const gate = featureGate(me.features, "opportunities");
  if (gate) return gate;

  const tab = oneOf(query.tab, ["internships", "jobs"] as const) ?? "internships";
  const location = oneOf(query.location, ["india", "any"] as const) ?? "india";
  const remote = oneOf(query.remote, ["true", "false"] as const);
  const kind =
    tab === "jobs" ? oneOf(query.kind, ["full_time", "part_time", "contract"] as const) : undefined;
  const skill =
    typeof query.skill === "string" ? query.skill.trim().slice(0, 40) || undefined : undefined;
  const allLevels = query.levels === "all";
  const page = pageParam(query.page);
  const filters = {
    tab: tab === "jobs" ? tab : undefined,
    location: location === "any" ? location : undefined,
    remote,
    kind,
    skill,
    levels: allLevels ? "all" : undefined,
  };
  const filtered = Boolean(filters.location || remote || kind || skill || allLevels);

  const header = (
    <>
      <PageHeader
        title={TITLE}
        description={DESCRIPTION}
        actions={
          <Link
            href="/opportunities/profile"
            className={buttonVariants({ variant: "secondary", size: "sm" })}
          >
            <FileUser aria-hidden="true" />
            My career profile
          </Link>
        }
      />
      <LinkTabs
        label="Kinds of opening"
        tabs={[
          { href: "/opportunities", label: "Internships" },
          { href: "/opportunities?tab=jobs", label: "Jobs" },
        ]}
        current={tab === "jobs" ? "/opportunities?tab=jobs" : "/opportunities"}
      />
    </>
  );

  const api = await serverApi();
  const loaded = await load(() =>
    call(() =>
      api.GET("/api/v1/opportunities", {
        params: {
          query: {
            tab,
            location,
            remote: remote === undefined ? undefined : remote === "true",
            kind,
            skill,
            all_levels: allLevels,
            limit: PAGE_SIZE,
            offset: (page - 1) * PAGE_SIZE,
          },
        },
      }),
    ),
  );
  if (!loaded.ok) {
    return (
      <div className="flex flex-col gap-5">
        {header}
        <PageProblem
          problem={loaded.problem}
          what="internships and jobs"
          lockedTitle="Internships and jobs are for enrolled students"
        />
      </div>
    );
  }
  const data = loaded.data;
  const now = new Date();
  const what = tab === "jobs" ? "jobs" : "internships";

  return (
    <div className="flex flex-col gap-5">
      {header}
      {data.profile_state === "none" ? (
        <Alert tone="info" title="Add your resume to see what fits you">
          <p>
            Upload your resume, paste its text or fill in a short form. You review everything before
            it is used, and you can delete it at any time. Until then, these are the newest
            openings.
          </p>
          <p className="mt-3">
            <Link href="/opportunities/profile" className={buttonVariants({ size: "sm" })}>
              Add my resume
            </Link>
          </p>
        </Alert>
      ) : data.profile_state === "off" ? (
        <Alert tone="info" title="Your career profile is not being used">
          <p>
            Tick &ldquo;Use my resume to suggest opportunities&rdquo; in your career profile to see
            matches. Until then, these are the newest openings.
          </p>
          <p className="mt-3">
            <Link
              href="/opportunities/profile"
              className={buttonVariants({ variant: "secondary", size: "sm" })}
            >
              Open my career profile
            </Link>
          </p>
        </Alert>
      ) : data.matched === 0 && data.items.length > 0 ? (
        <Alert tone="info">
          Nothing here is a close fit for your profile yet, so these are the newest {what}, marked
          &ldquo;Recent&rdquo;. New openings are checked several times a day.
        </Alert>
      ) : null}

      <form
        method="get"
        action="/opportunities"
        // As many columns as fit with each control wide enough for its text.
        className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] gap-3"
      >
        {tab === "jobs" ? <input type="hidden" name="tab" value="jobs" /> : null}
        <Field id="f-location" label="Open to">
          <Select id="f-location" name="location" defaultValue={location}>
            <option value="india">India or worldwide</option>
            <option value="any">Any country</option>
          </Select>
        </Field>
        <Field id="f-remote" label="Remote">
          <Select id="f-remote" name="remote" defaultValue={remote ?? ""}>
            <option value="">Remote or on site</option>
            <option value="true">Remote only</option>
            <option value="false">On site only</option>
          </Select>
        </Field>
        {tab === "jobs" ? (
          <Field id="f-kind" label="Type">
            <Select id="f-kind" name="kind" defaultValue={kind ?? ""}>
              <option value="">Any type</option>
              <option value="full_time">Full time</option>
              <option value="part_time">Part time</option>
              <option value="contract">Contract</option>
            </Select>
          </Field>
        ) : null}
        <Field id="f-levels" label="Level">
          <Select id="f-levels" name="levels" defaultValue={allLevels ? "all" : ""}>
            <option value="">Entry level</option>
            <option value="all">All levels</option>
          </Select>
        </Field>
        <Field id="f-skill" label="Skill">
          <Input
            id="f-skill"
            name="skill"
            defaultValue={skill ?? ""}
            maxLength={40}
            placeholder="For example SQL"
            autoComplete="off"
          />
        </Field>
        <div className="flex items-end gap-2">
          <button type="submit" className={buttonVariants({ variant: "secondary" })}>
            Apply filters
          </button>
          {filtered ? (
            <Link
              href={hrefWith("/opportunities", { tab: filters.tab })}
              className={buttonVariants({ variant: "ghost" })}
            >
              Clear
            </Link>
          ) : null}
        </div>
      </form>

      {data.items.length === 0 ? (
        <EmptyState
          icon={<BriefcaseBusiness aria-hidden="true" />}
          title={filtered ? `No ${what} match these filters` : `No ${what} are open right now`}
          description={
            filtered
              ? "Try fewer filters."
              : "Openings are checked several times a day. Look again soon."
          }
        />
      ) : (
        <ul className="flex flex-col gap-3">
          {data.items.map((job) => (
            <li key={job.id}>
              <JobCard job={job} now={now} />
            </li>
          ))}
        </ul>
      )}
      <Pagination
        page={page}
        pageSize={PAGE_SIZE}
        total={data.page.total}
        href={(p) => hrefWith("/opportunities", { ...filters, page: p > 1 ? p : undefined })}
      />

      {data.search_links.length > 0 ? (
        <Card className="flex flex-col gap-2 p-4">
          <h2 className="font-semibold">Look on other sites too</h2>
          <p className="text-muted text-sm">
            These open the site&apos;s own job search in a new tab with your target role filled in.
            Nothing from those sites is shown or stored here.
          </p>
          <ul className="flex flex-wrap gap-2">
            {data.search_links.map((link) => (
              <li key={link.site}>
                <ExternalLink
                  href={link.url}
                  className={buttonVariants({ variant: "secondary", size: "sm" })}
                >
                  {link.label}
                </ExternalLink>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}
