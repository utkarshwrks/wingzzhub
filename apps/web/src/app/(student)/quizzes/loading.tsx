import { PageSkeleton } from "@/components/ui/page-skeleton";

/** The page's own heading at once, then the outline of what is coming. */
export default function QuizzesLoading() {
  return (
    <PageSkeleton
      title="Quizzes"
      description="One attempt each. The timer starts when you press Start."
      shape="cards"
    />
  );
}
