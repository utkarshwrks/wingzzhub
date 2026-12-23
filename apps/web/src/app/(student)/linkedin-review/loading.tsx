import { PageSkeleton } from "@/components/ui/page-skeleton";

/** The page's own heading at once, then the outline of what is coming. */
export default function LinkedinReviewLoading() {
  return (
    <PageSkeleton
      title="LinkedIn review"
      description="Send your profile link and a trainer will tell you how to improve it."
      shape="panel"
    />
  );
}
