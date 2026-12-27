import { PageSkeleton } from "@/components/ui/page-skeleton";

export default function NoticeBoardLoading() {
  return (
    <PageSkeleton
      title="Notice board"
      description="Topics of the week: GD topics, reading practice and new words."
      shape="cards"
    />
  );
}
