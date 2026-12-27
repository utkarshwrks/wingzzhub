import { PageSkeleton } from "@/components/ui/page-skeleton";

export default function FunFactLoading() {
  return (
    <PageSkeleton
      title="Fun Fact"
      description="Quick word games. Ten questions a round."
      shape="cards"
    />
  );
}
