import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Me } from "@/lib/api/server";

const { requireMe } = vi.hoisted(() => ({ requireMe: vi.fn() }));

vi.mock("@/lib/auth/guard", () => ({ requireMe }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

import { requireAdmin, requireStaff } from "@/features/admin/require-role";

function signedInAs(role: Me["role"]) {
  requireMe.mockResolvedValue({ id: "u1", role, full_name: "Test", email: "t@example.com" });
}

describe("admin role helper", () => {
  beforeEach(() => requireMe.mockReset());

  it("lets an admin into admin pages and into the review queue", async () => {
    signedInAs("admin");
    await expect(requireAdmin()).resolves.toMatchObject({ role: "admin" });
    await expect(requireStaff()).resolves.toMatchObject({ role: "admin" });
  });

  it("lets a trainer into the review queue only", async () => {
    signedInAs("trainer");
    await expect(requireStaff()).resolves.toMatchObject({ role: "trainer" });
    await expect(requireAdmin()).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it.each(["student", "user"] as const)("answers a %s with not found everywhere", async (role) => {
    signedInAs(role);
    await expect(requireAdmin()).rejects.toThrow("NEXT_NOT_FOUND");
    await expect(requireStaff()).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("asks the API who is signed in, every time", async () => {
    signedInAs("admin");
    await requireAdmin();
    await requireStaff();
    expect(requireMe).toHaveBeenCalledTimes(2);
  });
});
