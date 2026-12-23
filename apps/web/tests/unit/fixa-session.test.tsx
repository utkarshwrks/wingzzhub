import fs from "node:fs";
import path from "node:path";

import {
  QueryClient,
  QueryClientProvider,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ConfirmButton } from "@/components/ui/confirm-dialog";
import { QueryState } from "@/components/ui/query-state";
import { ToastProvider } from "@/components/ui/toast";
import { ExportLink } from "@/features/admin/fees/fees-screen";
import { feesExportHref, FEES_EXPORT_PATH, parseFeeFilters } from "@/features/admin/fees/filters";
import { reviewDrafts } from "@/features/admin/reviews/review-screen";
import { StudentActions } from "@/features/admin/student-actions";
import { ApiError } from "@/lib/api/errors";

const post = vi.hoisted(() => vi.fn());
const signOutAction = vi.hoisted(() => vi.fn());
const forgetUploads = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api/client", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/api/client")>();
  return { ...original, api: { POST: post, GET: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn() } };
});
vi.mock("@/lib/auth/actions", () => ({ signOutAction }));
vi.mock("@/lib/uploads/upload", () => ({ forgetUploads }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/admin/fees",
  useSearchParams: () => new URLSearchParams(""),
}));

const SRC = path.resolve(import.meta.dirname, "../../src");
const newClient = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
const within = (client: QueryClient, ui: ReactNode) =>
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>{ui}</ToastProvider>
    </QueryClientProvider>,
  );

beforeEach(() => {
  post.mockReset();
  signOutAction.mockReset();
  forgetUploads.mockReset();
});

describe("signing out", () => {
  it("clears everything loaded for this account, then does a full page load", async () => {
    const { leaveSession } = await import("@/components/shell/user-menu");
    const client = newClient();
    client.setQueryData(["admin", "students"], [{ full_name: "Asha Verma" }]);
    reviewDrafts.set(client, "s1", "half-written feedback");
    const order: string[] = [];
    signOutAction.mockImplementation(async () => {
      // By the time the server is asked, nothing of the account is left in memory.
      order.push(`signOut:${client.getQueryCache().getAll().length}`);
    });
    const go = vi.fn((to: string) => order.push(`go:${to}`));

    await leaveSession({ client, go });

    expect(order).toEqual(["signOut:0", "go:/login"]);
    expect(forgetUploads).toHaveBeenCalledTimes(1);
    expect(client.getQueryCache().getAll()).toHaveLength(0);
    expect(client.getMutationCache().getAll()).toHaveLength(0);
    expect(reviewDrafts.get(client, "s1")).toBeUndefined();
  });

  it("still leaves with a full page load when the server call fails", async () => {
    const { leaveSession } = await import("@/components/shell/user-menu");
    const client = newClient();
    client.setQueryData(["admin", "fees"], { total: "1" });
    signOutAction.mockRejectedValue(new Error("offline"));
    const go = vi.fn();
    await leaveSession({ client, go });
    expect(go).toHaveBeenCalledWith("/login");
    expect(client.getQueryCache().getAll()).toHaveLength(0);
  });

  it("the menu item uses it, and never a soft redirect", () => {
    const source = fs.readFileSync(path.join(SRC, "components/shell/user-menu.tsx"), "utf8");
    expect(source).toContain("onSelect={() => void leaveSession({ client: tabQueryClient() })}");
    expect(source).toContain("window.location.replace(path)");
    expect(source).not.toMatch(/router\.(push|replace)/);
  });
});

describe("review feedback drafts", () => {
  it("live in the session's query client, per submission", () => {
    const client = newClient();
    const other = newClient();
    reviewDrafts.set(client, "s1", "Good summary, fix the dates.");
    expect(reviewDrafts.get(client, "s1")).toBe("Good summary, fix the dates.");
    expect(reviewDrafts.get(client, "s2")).toBeUndefined();
    // Another session (another client) never sees it.
    expect(reviewDrafts.get(other, "s1")).toBeUndefined();
    reviewDrafts.drop(client, "s1");
    expect(reviewDrafts.get(client, "s1")).toBeUndefined();
  });

  it("are not kept in any module-level variable", () => {
    const source = fs.readFileSync(
      path.join(SRC, "features/admin/reviews/review-screen.tsx"),
      "utf8",
    );
    expect(source).not.toMatch(/^(const|let|var) \w+ = new (Map|Set|WeakMap)\b/m);
    expect(source).not.toMatch(/^(let|var) /m);
  });
});

describe("temporary passwords", () => {
  it("are dropped from the request cache when the dialog closes", async () => {
    post.mockResolvedValue({
      data: { temporary_password: "Temp-Pass-4821" },
      response: new Response(null, { status: 200 }),
    });
    const client = newClient();
    within(
      client,
      <StudentActions
        id="0b6f4c1e-0000-4000-8000-000000000002"
        name="Asha Verma"
        email="asha@example.com"
        blocked={false}
        onChanged={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Reset password" }));
    fireEvent.click(
      within_dialog().find((b) => b.textContent === "Reset password") as HTMLButtonElement,
    );
    expect(await screen.findByTestId("temp-password")).toHaveTextContent("Temp-Pass-4821");
    const held = () =>
      JSON.stringify(
        client
          .getMutationCache()
          .getAll()
          .map((m) => m.state.data),
      );
    expect(held()).toContain("Temp-Pass-4821");

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByTestId("temp-password")).not.toBeInTheDocument());
    await waitFor(() => expect(held()).not.toContain("Temp-Pass-4821"));
  });

  it.each([
    "features/admin/add-student-form.tsx",
    "features/admin/team/team-screen.tsx",
    "features/admin/student-actions.tsx",
  ])("%s resets the request that returned one and does not keep it", (file) => {
    const source = fs.readFileSync(path.join(SRC, file), "utf8");
    expect(source).toMatch(/gcTime: 0,/);
    expect(source).toMatch(/(create|resetPassword)\.reset\(\)/);
  });
});

function within_dialog(): HTMLElement[] {
  return Array.from(screen.getByRole("dialog").querySelectorAll("button"));
}

describe("QueryState", () => {
  function Screen({ load }: { load: () => Promise<string> }) {
    const query = useQuery({ queryKey: ["thing"], queryFn: load });
    return (
      <>
        <QueryState query={query as UseQueryResult<string>} what="lesson">
          {(data) => <textarea aria-label="Notes" defaultValue={data} />}
        </QueryState>
        <button onClick={() => void query.refetch()}>reload</button>
      </>
    );
  }

  it("keeps loaded data on screen when a background refresh fails, with a retry", async () => {
    const load = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce("first")
      .mockRejectedValueOnce(new ApiError(503, null))
      .mockResolvedValueOnce("second");
    within(newClient(), <Screen load={load} />);
    const notes = await screen.findByLabelText("Notes");
    fireEvent.change(notes, { target: { value: "typed by the admin" } });

    fireEvent.click(screen.getByText("reload"));
    expect(await screen.findByText(/could not refresh this lesson/i)).toBeInTheDocument();
    // Same element, same typed text: the screen was not replaced by an error page.
    expect(screen.getByLabelText("Notes")).toBe(notes);
    expect(notes).toHaveValue("typed by the admin");
    expect(screen.queryByText(/could not load/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(screen.queryByText(/could not refresh this lesson/i)).not.toBeInTheDocument(),
    );
    expect(screen.getByLabelText("Notes")).toBe(notes);
  });

  it("says so, without a retry, when the thing has gone", async () => {
    const load = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce("first")
      .mockRejectedValueOnce(new ApiError(404, null));
    within(newClient(), <Screen load={load} />);
    await screen.findByLabelText("Notes");
    fireEvent.click(screen.getByText("reload"));
    expect(await screen.findByText(/may have been removed/i)).toBeInTheDocument();
    expect(screen.getByLabelText("Notes")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });

  it("still shows the error screen when nothing was ever loaded", async () => {
    const load = vi.fn<() => Promise<string>>().mockRejectedValue(new ApiError(503, null));
    within(newClient(), <Screen load={load} />);
    expect(await screen.findByText("We could not load this lesson")).toBeInTheDocument();
    expect(screen.queryByLabelText("Notes")).not.toBeInTheDocument();
  });
});

describe("ConfirmButton", () => {
  it("shows a failed confirm inside the dialog and stays open", async () => {
    const onConfirm = vi.fn().mockRejectedValue(new Error("nope"));
    const { rerender } = render(
      <ConfirmButton
        title="Delete it?"
        description="Gone for good."
        confirmLabel="Delete"
        onConfirm={onConfirm}
      >
        Delete thing
      </ConfirmButton>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete thing" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    });
    rerender(
      <ConfirmButton
        title="Delete it?"
        description="Gone for good."
        confirmLabel="Delete"
        onConfirm={onConfirm}
        error="It is in use and cannot be deleted."
      >
        Delete thing
      </ConfirmButton>,
    );
    const dialog = screen.getByRole("dialog");
    expect(dialog).toContainElement(screen.getByRole("alert"));
    expect(screen.getByRole("alert")).toHaveTextContent("It is in use and cannot be deleted.");
  });
});

describe("CSV export link", () => {
  it("has no search text in the page; the address is built at the click and removed after", () => {
    vi.useFakeTimers();
    try {
      const filters = parseFeeFilters(new URLSearchParams("state=due"));
      let seen: string | null = null;
      render(
        <div
          onClick={(event) => {
            // What the browser would follow, read at the moment of the click.
            seen = (event.target as HTMLElement).closest("a")!.getAttribute("href");
            event.preventDefault();
          }}
        >
          <ExportLink
            path={FEES_EXPORT_PATH}
            build={() => feesExportHref(filters, "asha@example.com")}
            label="Export fees (CSV)"
          />
        </div>,
      );
      const link = screen.getByRole("link", { name: "Export fees (CSV)" });
      expect(link).toHaveAttribute("href", "/api/v1/admin/fees/export.csv");
      expect(link).toHaveAttribute("download");

      fireEvent.click(link);
      expect(seen).toBe("/api/v1/admin/fees/export.csv?q=asha%40example.com&state=due");
      act(() => {
        vi.runAllTimers();
      });
      expect(link).toHaveAttribute("href", "/api/v1/admin/fees/export.csv");
    } finally {
      vi.useRealTimers();
    }
  });

  it("search text never reaches the address bar from the students or fees screens", () => {
    for (const file of [
      "features/admin/students/filters.ts",
      "features/admin/fees/filters.ts",
      "features/admin/url-params.ts",
    ]) {
      const source = fs.readFileSync(path.join(SRC, file), "utf8");
      expect(source).not.toMatch(/params\.(set|get)\("q"/);
      expect(source).not.toContain("readText");
    }
  });
});
