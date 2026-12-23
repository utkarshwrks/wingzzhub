import { PageSkeleton } from "@/components/ui/page-skeleton";

/**
 * For pages that have no placeholder of their own: the outline of a page
 * (title, then cards), so nothing jumps when the real one arrives.
 */
export default function StudentLoading() {
  return <PageSkeleton />;
}
