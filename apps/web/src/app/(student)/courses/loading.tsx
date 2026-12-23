import { PageSkeleton } from "@/components/ui/page-skeleton";

/** The page's own heading at once, then the outline of what is coming. */
export default function CoursesLoading() {
  return (
    <PageSkeleton
      title="Courses"
      description="Courses open when WINGZ Academy enrols you."
      shape="cards"
    />
  );
}
