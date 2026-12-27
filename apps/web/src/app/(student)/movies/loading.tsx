import { PageSkeleton } from "@/components/ui/page-skeleton";

export default function MoviesLoading() {
  return (
    <PageSkeleton
      title="Movies"
      description="Films picked by WINGZ Academy to build your English."
      shape="cards"
    />
  );
}
