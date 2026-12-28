import { PageSkeleton } from "@/components/ui/page-skeleton";

/**
 * Shown the moment a staff page is asked for, inside the frame, until the
 * page itself arrives. Without it a click in the menu showed nothing until
 * the server had answered. It holds no admin label, link or data.
 */
export default function AdminLoading() {
  return <PageSkeleton />;
}
