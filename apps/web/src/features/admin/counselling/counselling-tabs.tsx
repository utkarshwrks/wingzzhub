import { LinkTabs, type TabLink } from "@/components/ui/tabs";

export const COUNSELLING_PATHS = {
  sessions: "/admin/counselling",
  availability: "/admin/counselling/availability",
  bookings: "/admin/counselling/bookings",
  trainers: "/admin/counselling/trainers",
} as const;

/**
 * The counselling sub-pages. Every trainer and admin gets their own two. The
 * admin's extra tabs are not known here: the server page adds them, for an
 * admin only, from the `admin-only` folder. Hiding a tab is presentation
 * only; those pages and the API refuse a trainer on their own.
 */
export function CounsellingTabs({
  current,
  adminTabs = [],
}: {
  current: keyof typeof COUNSELLING_PATHS;
  /** Tabs for admins only, passed by the page after it has checked the role. */
  adminTabs?: readonly TabLink[];
}) {
  const tabs: TabLink[] = [
    { href: COUNSELLING_PATHS.sessions, label: "My sessions" },
    { href: COUNSELLING_PATHS.availability, label: "My availability" },
    ...adminTabs,
  ];
  return <LinkTabs label="Counselling pages" tabs={tabs} current={COUNSELLING_PATHS[current]} />;
}
