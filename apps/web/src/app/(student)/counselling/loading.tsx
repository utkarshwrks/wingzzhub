import { PageSkeleton } from "@/components/ui/page-skeleton";

/** The page's own heading at once, then the outline of what is coming. */
export default function CounsellingLoading() {
  return (
    <PageSkeleton
      title="Counselling"
      description="Book a one-to-one session with a trainer, and see the sessions you have."
      shape="panel"
    />
  );
}
