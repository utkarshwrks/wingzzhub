import { PageSkeleton } from "@/components/ui/page-skeleton";

/** The page's own heading at once, then the outline of what is coming. */
export default function LeaderboardLoading() {
  return (
    <PageSkeleton
      title="Leaderboard"
      description="Ranked by score, then by the faster time."
      shape="list"
    />
  );
}
