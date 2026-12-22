import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LessonAssets } from "@/features/learn/lesson-assets";
import type { components } from "@/lib/api/schema";

type AssetInfo = components["schemas"]["AssetInfo"];

const calls = vi.hoisted(() => ({ POST: vi.fn() }));
vi.mock("@/lib/api/client", () => ({
  api: calls,
  unwrap: async (request: Promise<{ data?: unknown }>) => (await request).data,
}));
vi.mock("next/dynamic", () => ({ default: () => () => null }));

const pdf = {
  id: "asset-1",
  kind: "pdf",
  title: "Worksheet",
  size_bytes: 2048,
  duration_seconds: null,
  external_url: null,
  position_seconds: null,
} as unknown as AssetInfo;
const viewer = { name: "Asha Verma", phone: null };

describe("opening a lesson file", () => {
  const tab = { opener: {} as unknown, location: { replace: vi.fn() }, close: vi.fn() };
  let open: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    tab.location.replace.mockReset();
    tab.close.mockReset();
    calls.POST.mockReset();
    open = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
  });
  afterEach(() => open.mockRestore());

  const press = () => {
    render(<LessonAssets assets={[pdf]} viewer={viewer} />);
    fireEvent.click(screen.getByRole("button", { name: /Open PDF/ }));
  };

  it("opens a media link on our own site", async () => {
    calls.POST.mockResolvedValue({ data: { url: "/api/v1/media?token=abc.DEF_1-2" } });
    press();
    await waitFor(() =>
      expect(tab.location.replace).toHaveBeenCalledWith("/api/v1/media?token=abc.DEF_1-2"),
    );
    expect(tab.opener).toBeNull();
  });

  it.each([
    "//evil.example/api/v1/media?token=abc",
    "https://evil.example/api/v1/media?token=abc",
    "http://localhost:3000/api/v1/media?token=abc",
    "/auth/expired",
    "/auth/expired?reason=/api/v1/media?token=abc",
    "/api/v1/media/../admin/fees/export.csv?token=abc",
    "/api/v1/admin/fees/export.csv",
    "javascript:alert(1)",
    "/api/v1/media?token=",
    "",
  ])("refuses %s and closes the tab", async (url) => {
    calls.POST.mockResolvedValue({ data: { url } });
    press();
    expect(await screen.findByRole("alert")).toHaveTextContent(/could not open this file/);
    expect(tab.location.replace).not.toHaveBeenCalled();
    expect(tab.close).toHaveBeenCalled();
  });
});
