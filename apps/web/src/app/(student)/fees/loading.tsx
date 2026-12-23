import { PageSkeleton } from "@/components/ui/page-skeleton";

/** The page's own heading at once, then the outline of what is coming. */
export default function FeesLoading() {
  return (
    <PageSkeleton
      title="My fees"
      description="What you owe, what you have paid, and when."
      shape="panel"
    />
  );
}
