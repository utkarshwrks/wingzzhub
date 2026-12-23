import { PageSkeleton } from "@/components/ui/page-skeleton";

/** The page's own heading at once, then the outline of what is coming. */
export default function QuestionBankLoading() {
  return (
    <PageSkeleton
      title="Question bank"
      description="Questions to practise, by company and topic. Try each one before you look at the answer."
      shape="list"
    />
  );
}
