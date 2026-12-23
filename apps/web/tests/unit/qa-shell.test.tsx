import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Link from "next/link";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Regression tests for the Phase 2 QA pass: the parts every screen shares
 * (the shell, dialogs, buttons, tables, error wording).
 */

const { get, path } = vi.hoisted(() => ({ get: vi.fn(), path: { current: "/" } }));

vi.mock("@/lib/api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/client")>();
  return { ...actual, api: { GET: get } };
});
vi.mock("next/navigation", () => ({ usePathname: () => path.current }));

import { DeviceWatch, leaveFor } from "@/components/shell/device-watch";
import { MoreMenu } from "@/components/shell/more-menu";
import { buttonVariants } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, focusAfterClose } from "@/components/ui/dialog";
import { LoadProblem } from "@/components/ui/state";
import { DataTable, focusTableRow } from "@/components/ui/table";
import { pointTo } from "@/lib/utils";

const answer = (status: number, body: unknown) =>
  status >= 400
    ? { error: body, response: new Response(null, { status }) }
    : { data: body, response: new Response(null, { status }) };
const blocked = () =>
  answer(403, {
    error: { code: "account_blocked", message: "Your access is on hold.", details: [] },
  });

describe("an open tab is cut off when the session can no longer be used", () => {
  beforeEach(() => get.mockReset());

  it("reads the API's answer", () => {
    expect(leaveFor(403, "account_blocked", undefined)).toBe("/auth/expired?reason=blocked");
    expect(leaveFor(401, "session_revoked", undefined)).toBe("/auth/expired");
    expect(leaveFor(401, "profile_missing", undefined)).toBe("/auth/expired");
    expect(leaveFor(401, undefined, undefined)).toBe("/auth/expired");
    expect(leaveFor(200, undefined, false)).toBe("/auth/expired?reason=device");
    // Still usable, or a passing fault: stay.
    expect(leaveFor(200, undefined, true)).toBeNull();
    expect(leaveFor(403, "password_change_required", undefined)).toBeNull();
    expect(leaveFor(403, "forbidden", undefined)).toBeNull();
    expect(leaveFor(429, "rate_limited", undefined)).toBeNull();
    expect(leaveFor(503, "server_error", undefined)).toBeNull();
  });

  it("a blocked student is sent to the 'on hold' sign-out within one check interval", async () => {
    vi.useFakeTimers();
    try {
      get.mockResolvedValue(answer(200, { current: true }));
      const onLeave = vi.fn();
      render(<DeviceWatch onLeave={onLeave} />);
      await act(() => vi.advanceTimersByTimeAsync(45_000));
      expect(get).toHaveBeenCalledTimes(1);
      expect(onLeave).not.toHaveBeenCalled();

      get.mockResolvedValue(blocked());
      await act(() => vi.advanceTimersByTimeAsync(45_000));
      expect(onLeave).toHaveBeenCalledExactlyOnceWith("/auth/expired?reason=blocked");

      // Having left, it does not keep asking.
      await act(() => vi.advanceTimersByTimeAsync(120_000));
      expect(onLeave).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["focus", () => window.dispatchEvent(new Event("focus"))],
    ["becoming visible", () => document.dispatchEvent(new Event("visibilitychange"))],
  ])("checks at once on %s, without waiting for the interval", async (_name, trigger) => {
    get.mockResolvedValue(blocked());
    const onLeave = vi.fn();
    render(<DeviceWatch onLeave={onLeave} />);
    expect(get).not.toHaveBeenCalled();
    trigger();
    await waitFor(() => expect(onLeave).toHaveBeenCalledWith("/auth/expired?reason=blocked"));
  });

  it("the login page has the words for it", () => {
    const login = readFileSync(join(process.cwd(), "src/app/(auth)/login/page.tsx"), "utf8");
    expect(login).toContain('blocked: "Your access is on hold. Please contact WINGZ Academy."');
    const route = readFileSync(join(process.cwd(), "src/app/auth/expired/route.ts"), "utf8");
    expect(route).toContain('asked === "blocked"');
  });
});

describe("the phone 'More' sheet", () => {
  beforeEach(() => {
    path.current = "/";
  });
  const sheet = () => (
    <MoreMenu label="Sections">
      <Link href="/quizzes">Quizzes</Link>
    </MoreMenu>
  );
  const isOpen = () => screen.queryByRole("dialog") !== null;

  it("closes when the address changes and stays closed on Back", () => {
    const { rerender } = render(sheet());
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(isOpen()).toBe(true);

    path.current = "/quizzes";
    rerender(sheet());
    expect(isOpen()).toBe(false);

    // Back to the page the sheet was opened on: it must not come back.
    path.current = "/";
    rerender(sheet());
    expect(isOpen()).toBe(false);
  });

  it.each([
    ["the page is shown again from the browser's history cache", "pageshow"],
    ["Back or Forward is pressed", "popstate"],
  ])("closes when %s", (_name, type) => {
    render(sheet());
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(isOpen()).toBe(true);
    const event = new Event(type);
    if (type === "pageshow") Object.defineProperty(event, "persisted", { value: true });
    act(() => {
      window.dispatchEvent(event);
    });
    expect(isOpen()).toBe(false);
  });

  it("closes when a section is chosen, even the one already shown", () => {
    render(sheet());
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    const link = screen.getByRole("link", { name: "Quizzes" });
    link.addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(link);
    expect(isOpen()).toBe(false);
  });
});

describe("focus after a dialog closes", () => {
  function Preview() {
    const [open, setOpen] = useState(false);
    return (
      <section aria-label="Files">
        <button type="button" onClick={() => setOpen(true)}>
          Preview notes
        </button>
        {/* No trigger element, like the asset preview: opened from state. */}
        <Dialog open={open} onOpenChange={setOpen}>
          {open ? <DialogContent title="Notes">The file</DialogContent> : null}
        </Dialog>
      </section>
    );
  }

  it("Escape in a dialog that has no trigger returns focus to the button that opened it", async () => {
    render(<Preview />);
    const opener = screen.getByRole("button", { name: "Preview notes" });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  function Lessons() {
    const [lessons, setLessons] = useState(["Tenses", "Articles"]);
    return (
      <section>
        <h3 id="module-heading" tabIndex={-1}>
          Grammar
        </h3>
        <ul>
          {lessons.map((lesson) => (
            <li key={lesson}>
              {lesson}
              <ConfirmButton
                title={`Delete ${lesson}?`}
                description="This cannot be undone."
                confirmLabel="Delete lesson"
                returnFocusTo={() => document.getElementById("module-heading")}
                onConfirm={async () => setLessons((all) => all.filter((l) => l !== lesson))}
              >
                Delete {lesson}
              </ConfirmButton>
            </li>
          ))}
        </ul>
      </section>
    );
  }

  it("after 'Delete lesson' the row is gone and focus is on the module heading, not the page", async () => {
    render(<Lessons />);
    const opener = screen.getByRole("button", { name: "Delete Tenses" });
    opener.focus();
    fireEvent.click(opener);
    fireEvent.click(await screen.findByRole("button", { name: "Delete lesson" }));
    await waitFor(() => expect(screen.queryByText("Tenses")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Grammar" })),
    );
    expect(document.activeElement).not.toBe(document.body);
  });

  it("with nowhere named, focus goes to the nearest part of the page that still exists", () => {
    document.body.innerHTML = `<main><section id="list"><ul><li><button id="gone">x</button></li></ul></section></main>`;
    const gone = document.getElementById("gone")!;
    const list = document.getElementById("list")!;
    const around = [gone.parentElement!.parentElement!, list];
    gone.parentElement!.parentElement!.remove();
    expect(focusAfterClose(gone, around)).toBe(list);
    expect(document.activeElement).toBe(list);
    // Nothing left at all: say so, and let the dialog library do what it does.
    list.remove();
    expect(focusAfterClose(gone, around)).toBeNull();
    document.body.innerHTML = "";
  });
});

describe("tables", () => {
  const rows = [
    { id: "a", name: "First" },
    { id: "b", name: "Second" },
  ];
  it("a row can be focused by its key, e.g. the first row 'Load more' added", () => {
    const { container } = render(
      <DataTable
        caption="Log"
        columns={[{ id: "name", header: "Name", primary: true, cell: (r) => r.name }]}
        rows={rows}
        rowKey={(r) => r.id}
      />,
    );
    expect(focusTableRow("b")).toBe(true);
    expect(document.activeElement).toHaveAttribute("data-row-key", "b");
    expect(document.activeElement).toHaveTextContent("Second");
    expect(focusTableRow("missing")).toBe(false);
    // Both copies of the table (phone cards and the real table) can take it.
    expect(container.querySelectorAll('[data-row-key="b"][tabindex="-1"]')).toHaveLength(2);
  });

  it("the audit log focuses the first new entry after 'Load more'", () => {
    const source = readFileSync(
      join(process.cwd(), "src/features/admin/audit/audit-screen.tsx"),
      "utf8",
    );
    expect(source).toMatch(/fetchNextPage\(\)\.then\(/);
    expect(source).toContain("focusTableRow(first.id)");
  });
});

describe("touch targets", () => {
  const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");

  it("small buttons and reorder arrows grow to 44 px under a finger or on a narrow screen", () => {
    const rule = /@utility touch-target \{[\s\S]*?\n\}/.exec(css)?.[0] ?? "";
    expect(rule).toContain("@media (pointer: coarse), (width < 40rem)");
    expect(rule).toContain("min-height: 2.75rem");
    expect(rule).toContain("min-width: 2.75rem");
    expect(buttonVariants({ size: "sm" })).toContain("touch-target");
    // Desktop density is unchanged.
    expect(buttonVariants({ size: "sm" })).toContain("h-9");
    const reorder = readFileSync(
      join(process.cwd(), "src/features/admin/content/shared/reorder-list.tsx"),
      "utf8",
    );
    expect(reorder).toMatch(/const moveButton =\s*"touch-target /);
  });

  it("every other button size is already 44 px or more", () => {
    expect(buttonVariants({ size: "md" })).toContain("h-11");
    expect(buttonVariants({ size: "lg" })).toContain("h-12");
    expect(buttonVariants({ size: "icon" })).toContain("size-11");
  });
});

describe("error wording follows the noun", () => {
  it.each([
    ["course", "this course", "that course"],
    ["courses", "these courses", "those courses"],
    ["quizzes", "these quizzes", "those quizzes"],
    ["results", "these results", "those results"],
    ["answers", "these answers", "those answers"],
    ["quiz", "this quiz", "that quiz"],
    ["list of students", "this list of students", "that list of students"],
    ["list of payments", "this list of payments", "that list of payments"],
    ["course list", "this course list", "that course list"],
    ["fees table", "this fees table", "that fees table"],
    ["audit log", "this audit log", "that audit log"],
    ["LinkedIn review", "this LinkedIn review", "that LinkedIn review"],
    ["practice history", "this practice history", "that practice history"],
    ["dashboard", "this dashboard", "that dashboard"],
    ["class", "this class", "that class"],
    ["status", "this status", "that status"],
  ])("%s", (what, near, far) => {
    expect(pointTo(what)).toBe(near);
    expect(pointTo(what, true)).toBe(far);
  });

  it("the load-problem screens use it", () => {
    const { rerender } = render(<LoadProblem kind="unavailable" what="courses" />);
    expect(screen.getByRole("heading")).toHaveTextContent("We could not load these courses");
    rerender(<LoadProblem kind="not_found" what="courses" />);
    expect(screen.getByRole("heading")).toHaveTextContent("We could not find those courses");
    expect(screen.getByText(/^They may have been removed/)).toBeInTheDocument();
    rerender(<LoadProblem kind="forbidden" what="course" />);
    expect(screen.getByRole("heading")).toHaveTextContent("You do not have access to this course");
  });
});
