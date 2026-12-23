import { PageSkeleton } from "@/components/ui/page-skeleton";

/** The page's own heading at once, then the outline of what is coming. */
export default function CompaniesLoading() {
  return (
    <PageSkeleton
      title="Companies"
      description="How each company hires: the rounds, what they test, and tips."
      shape="cards"
    />
  );
}
