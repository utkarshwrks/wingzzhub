import { PageSkeleton } from "@/components/ui/page-skeleton";

/** The page's own heading at once, then the outline of what is coming. */
export default function LibraryLoading() {
  return (
    <PageSkeleton
      title="Library"
      description="Reading and watching picked by WINGZ Academy. Links open in a new tab."
      shape="list"
    />
  );
}
