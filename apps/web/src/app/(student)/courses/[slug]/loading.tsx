import { PageSkeleton } from "@/components/ui/page-skeleton";

/** One item inside a section: its own outline, not the section's heading. */
export default function ItemLoading() {
  return <PageSkeleton shape="list" />;
}
