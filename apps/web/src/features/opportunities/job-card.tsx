import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

import { ExternalLink } from "../home/external-link";

import {
  applyHref,
  closesIn,
  KIND_LABEL,
  placeOf,
  postedAgo,
  STRENGTH_LABEL,
  STRENGTH_TONE,
  strengthOf,
  type Opportunity,
} from "./logic";

/**
 * "Apply" opens the source's own link in a new tab, unchanged. The platform
 * never submits an application and never sends the resume anywhere.
 */
export function ApplyLink({
  job,
  size = "sm",
}: {
  job: Pick<Opportunity, "apply_url" | "apply_email" | "title" | "company">;
  size?: "sm" | "md";
}) {
  const href = applyHref(job);
  if (!href) return null;
  const mail = href.startsWith("mailto:");
  return (
    <a
      href={href}
      target={mail ? undefined : "_blank"}
      rel="noopener noreferrer nofollow"
      className={buttonVariants({ variant: "primary", size })}
      aria-label={`${mail ? "Apply by email" : "Apply"}: ${job.title} at ${job.company}${mail ? "" : " (opens in a new tab)"}`}
    >
      {mail ? "Apply by email" : "Apply"}
    </a>
  );
}

/** Where the listing came from. Listings from Himalayas always link back to it. */
export function SourceLine({
  job,
}: {
  job: Pick<Opportunity, "source" | "source_name" | "listing_url">;
}) {
  if (job.source === "academy") return <span>Posted by the academy</span>;
  return (
    <ExternalLink
      href={job.listing_url ?? (job.source === "himalayas" ? "https://himalayas.app" : null)}
      className="text-accent"
    >
      via {job.source_name}
    </ExternalLink>
  );
}

export function SkillList({
  label,
  skills,
  tone,
}: {
  label: string;
  skills: string[];
  tone?: "success";
}) {
  if (skills.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-sm">
      <span className="text-muted">{label}</span>
      {skills.map((skill) => (
        <Badge key={skill} tone={tone}>
          {skill}
        </Badge>
      ))}
    </div>
  );
}

export function JobCard({ job, now }: { job: Opportunity; now: Date }) {
  const strength = strengthOf(job.strength);
  const closes = closesIn(job.closes_at, now);
  return (
    <Card className="flex flex-col gap-2 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="min-w-0 font-semibold break-words">
          <Link href={`/opportunities/${job.id}`} className="underline-offset-4 hover:underline">
            {job.title}
          </Link>
        </h2>
        {strength ? (
          <Badge tone={STRENGTH_TONE[strength]}>{STRENGTH_LABEL[strength]}</Badge>
        ) : (
          <Badge>Recent</Badge>
        )}
      </div>
      <p className="text-sm break-words">
        {job.company} · {KIND_LABEL[job.kind]} · {placeOf(job)}
        {job.salary_text ? ` · ${job.salary_text}` : ""}
      </p>
      <SkillList label="You have" skills={job.matched_skills.slice(0, 8)} tone="success" />
      <SkillList label="To build" skills={job.missing_skills.slice(0, 6)} />
      <p className="text-muted flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span>{postedAgo(job.posted_at, now)}</span>
        {closes ? <span>{closes}</span> : null}
        <SourceLine job={job} />
      </p>
      <div className={cn("mt-1 flex flex-wrap gap-2")}>
        <ApplyLink job={job} />
        <Link
          href={`/opportunities/${job.id}`}
          className={buttonVariants({ variant: "secondary", size: "sm" })}
          aria-label={`Details: ${job.title} at ${job.company}`}
        >
          Details
        </Link>
      </div>
    </Card>
  );
}
