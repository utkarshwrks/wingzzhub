import { Hammer, Lock } from "lucide-react";
import { notFound } from "next/navigation";

import { featureHref, featureNavState } from "@/components/shell/nav";
import { EmptyState } from "@/components/ui/state";
import { lockedCopy } from "@/features/home/access";
import { requireMe } from "@/lib/auth/guard";

/**
 * Sections whose screens arrive in later phases. The menu already links to
 * them, so each gets an honest page instead of a 404.
 */
export default async function SectionPage({ params }: { params: Promise<{ section: string }> }) {
  const { section } = await params;
  const me = await requireMe();
  const feature = me.features.find((f) => featureHref(f.key) === `/${section}`);
  if (!feature) notFound();

  if (featureNavState(feature) === "locked") {
    const copy = lockedCopy(
      feature,
      me.enrollments.some((e) => e.has_access),
    );
    return (
      <EmptyState
        heading="h1"
        icon={<Lock aria-hidden="true" />}
        title={copy.title}
        description={copy.description}
      />
    );
  }
  return (
    <EmptyState
      heading="h1"
      icon={<Hammer aria-hidden="true" />}
      title={`${feature.title} is coming soon`}
      description="We are building this section. It will appear here when it is ready."
    />
  );
}
