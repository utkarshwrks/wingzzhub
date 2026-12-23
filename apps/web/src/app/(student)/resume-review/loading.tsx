import { PageSkeleton } from "@/components/ui/page-skeleton";

/** The page's own heading at once, then the outline of what is coming. */
export default function ResumeReviewLoading() {
  return (
    <PageSkeleton
      title="Resume review"
      description="Upload your resume and a trainer will send you feedback."
      shape="panel"
    />
  );
}
