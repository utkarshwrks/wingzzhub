import { AppShell } from "@/components/shell/app-shell";
import { ADMIN_NAV } from "@/components/shell/nav";
import { AdminDashboard } from "@/features/admin/dashboard";

import { OVERVIEW, RECENT_STUDENTS } from "../fixtures";

export default function DesignAdmin() {
  return (
    <AppShell
      nav={ADMIN_NAV}
      user={{ name: "WINGZ Admin", email: "admin@example.com" }}
      homeHref="/design/admin"
      area="Admin"
      navLabel="Admin sections"
    >
      <AdminDashboard overview={OVERVIEW} recent={RECENT_STUDENTS} />
    </AppShell>
  );
}
