import { LinkTabs, type TabLink } from "@/components/ui/tabs";

export const COUNSELLING_PATHS = {
  sessions: "/admin/counselling",
  availability: "/admin/counselling/availability",
  bookings: "/admin/counselling/bookings",
  trainers: "/admin/counselling/trainers",
} as const;

/**
 * The counselling sub-pages. Trainers get their own two; admins also get every
 * booking and the list of trainers. Hiding a tab is presentation only: those
 * pages and the API refuse a trainer on their own.
 */
export function CounsellingTabs({
  current,
  admin,
}: {
  current: keyof typeof COUNSELLING_PATHS;
  admin: boolean;
}) {
  const tabs: TabLink[] = [
    { href: COUNSELLING_PATHS.sessions, label: "My sessions" },
    { href: COUNSELLING_PATHS.availability, label: "My availability" },
  ];
  if (admin) {
    tabs.push(
      { href: COUNSELLING_PATHS.bookings, label: "All bookings" },
      { href: COUNSELLING_PATHS.trainers, label: "Trainers" },
    );
  }
  return <LinkTabs label="Counselling pages" tabs={tabs} current={COUNSELLING_PATHS[current]} />;
}
