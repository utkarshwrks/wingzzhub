import { PageSkeleton } from "@/components/ui/page-skeleton";
import { DESCRIPTION, TITLE } from "@/features/opportunities/logic";

export default function OpportunitiesLoading() {
  return <PageSkeleton title={TITLE} description={DESCRIPTION} shape="cards" />;
}
