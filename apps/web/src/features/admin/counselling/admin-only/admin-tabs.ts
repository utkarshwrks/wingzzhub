import type { TabLink } from "@/components/ui/tabs";

import { COUNSELLING_PATHS } from "../counselling-tabs";

/**
 * The counselling tabs only an admin has. A server page under `src/app/admin`
 * adds them after it has checked the role; nothing a trainer loads imports
 * this file (`tests/unit/admin-only-imports.test.ts`).
 */
export const ADMIN_COUNSELLING_TABS: readonly TabLink[] = [
  { href: COUNSELLING_PATHS.bookings, label: "All bookings" },
  { href: COUNSELLING_PATHS.trainers, label: "Trainers" },
];
