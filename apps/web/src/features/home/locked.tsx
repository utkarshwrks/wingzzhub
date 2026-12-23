import { ArrowLeft, Hammer, Lock } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { featureNavState } from "@/components/shell/nav";
import { Button } from "@/components/ui/button";
import { EmptyState, LoadProblem } from "@/components/ui/state";
import type { components } from "@/lib/api/schema";

import { lockedCopy } from "./access";

type FeatureState = components["schemas"]["FeatureState"];

/** "This opens when the academy enrols you": a normal state, not an error. */
export function LockedSection({
  title,
  description = "Contact WINGZ Academy to enrol.",
  action,
  heading,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  /** "h1" when nothing else is on the page. */
  heading?: "h1" | "h2";
}) {
  return (
    <EmptyState
      heading={heading}
      icon={<Lock aria-hidden="true" />}
      title={title}
      description={description}
      action={action}
    />
  );
}

export function BackButton({ href, label }: { href: string; label: string }) {
  return (
    <Button asChild variant="secondary">
      <Link href={href}>
        <ArrowLeft aria-hidden="true" />
        {label}
      </Link>
    </Button>
  );
}

/**
 * What to show instead of a section the API has said is closed to this user
 * (from the feature list in `/me`). Presentation only: the API checks the
 * same rule on every call, and pages also handle its refusal.
 */
export function featureGate(
  features: FeatureState[],
  key: string,
  /** Whether the person has a course they can use now. Leave out when not known. */
  enrolled?: boolean,
): ReactNode | null {
  const feature = features.find((f) => f.key === key);
  if (!feature) return null;
  const state = featureNavState(feature);
  if (state === "soon") {
    return (
      <EmptyState
        heading="h1"
        icon={<Hammer aria-hidden="true" />}
        title={`${feature.title} is coming soon`}
        description="We are building this section. It will appear here when it is ready."
      />
    );
  }
  if (state === "locked") {
    const copy = lockedCopy(feature, enrolled);
    return <LockedSection heading="h1" title={copy.title} description={copy.description} />;
  }
  return null;
}

/** The screen for a first load that was refused or found nothing. */
export function PageProblem({
  problem,
  what,
  lockedTitle,
  lockedDescription,
  action,
}: {
  problem: "locked" | "forbidden" | "not_found";
  what: string;
  lockedTitle: string;
  /** Defaults to "Contact WINGZ Academy to enrol." */
  lockedDescription?: string;
  action?: ReactNode;
}) {
  if (problem === "locked") {
    return (
      <LockedSection
        heading="h1"
        title={lockedTitle}
        description={lockedDescription}
        action={action}
      />
    );
  }
  return <LoadProblem kind={problem} what={what} action={action} />;
}
