import { PageSkeleton } from "@/components/ui/page-skeleton";

/** The page's own heading at once, then the outline of what is coming. */
export default function AiPracticeLoading() {
  return (
    <PageSkeleton
      title="AI practice"
      description="Practise interviews and speaking with an AI coach, and get feedback straight away."
      shape="cards"
    />
  );
}
