import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRef } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { INTENT_DELAY_MS } from "@/components/ui/intent-link";

/**
 * What was rebuilt by hand, or loaded later, to keep the script a student
 * page downloads small: class-name joining, the account menu, the phone
 * "More" sheet, the button-as-link helper, navigation links, and the public
 * settings check. Each keeps the behaviour of what it replaced.
 */

const { path } = vi.hoisted(() => ({ path: { current: "/" } }));
vi.mock("next/navigation", () => ({ usePathname: () => path.current }));
// The shared stand-in for links drops `prefetch`; these tests need to see it.
vi.mock("next/link", async () => {
  const { createElement } = await import("react");
  return {
    default: ({
      href,
      prefetch,
      children,
      ...rest
    }: {
      href: string;
      prefetch?: boolean | null;
      children: unknown;
    }) =>
      createElement("a", { href, "data-prefetch": String(prefetch), ...rest }, children as never),
  };
});

import { MoreMenu } from "@/components/shell/more-menu";
import { NavLink } from "@/components/shell/nav-link";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dropdown,
  DropdownContent,
  DropdownItem,
  DropdownLabel,
  DropdownSeparator,
  DropdownTrigger,
} from "@/components/ui/dropdown";
import { Input, Textarea } from "@/components/ui/field";
import { Slot } from "@/components/ui/slot";
import { EmptyState } from "@/components/ui/state";
import { DataTable } from "@/components/ui/table";
import { parsePublicEnv } from "@/env";
import { cn } from "@/lib/utils";

const SRC = join(process.cwd(), "src");
const classes = (el: Element) => el.className.split(/\s+/);

describe("joining class names", () => {
  it("joins, and skips what is switched off", () => {
    expect(cn("a", false, undefined, null, "b", ["c", 0 && "d"])).toBe("a b c");
  });

  it.each([
    // [given, expected]
    ["h-9 px-3 h-11", "px-3 h-11"],
    ["h-11 px-4 h-auto p-0", "h-auto p-0"],
    ["h-11 px-4 h-auto self-start px-0 py-1", "h-auto self-start px-0 py-1"],
    ["px-4 py-10 py-6", "px-4 py-6"],
    ["size-11 h-9", "size-11 h-9"],
    ["h-9 w-9 size-11", "size-11"],
    ["w-full w-28", "w-28"],
    ["min-h-28 min-h-20", "min-h-20"],
    ["sm:max-w-md sm:max-w-2xl", "sm:max-w-2xl"],
    ["gap-3 gap-2", "gap-2"],
    ["gap-x-4 gap-y-1", "gap-x-4 gap-y-1"],
    ["gap-x-4 gap-y-1 gap-2", "gap-2"],
    ["text-sm text-base", "text-base"],
    ["text-base leading-relaxed text-sm", "text-sm"],
    ["text-muted text-text", "text-text"],
    ["border-border bg-surface border-accent bg-accent-soft", "border-accent bg-accent-soft"],
  ])("a later class replaces an earlier one for the same setting: %s", (given, expected) => {
    expect(cn(given)).toBe(expected);
  });

  it.each([
    // Different settings that only look alike: nothing is dropped.
    "text-sm text-muted text-center",
    "border border-2 border-t border-dashed border-border",
    "h-11 min-h-11 max-h-40",
    "px-3 py-2 pt-1",
    "text-muted hover:text-text",
    "border-border-strong disabled:border-border aria-[invalid=true]:border-danger",
    "bg-surface sm:bg-surface-2 hover:bg-surface-2",
    "bg-gradient-to-t bg-black",
    "shadow-card shadow-none rounded-md rounded-t-xl",
  ])("classes for different settings are all kept: %s", (given) => {
    expect(cn(given)).toBe(given);
  });

  it("a class with a condition replaces only one with the same condition", () => {
    expect(cn("h-9 sm:h-10 h-11")).toBe("sm:h-10 h-11");
    expect(cn("sm:max-w-md max-w-lg sm:max-w-xl")).toBe("max-w-lg sm:max-w-xl");
  });

  it("no general merging library is used any more", () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(Object.keys(pkg.dependencies)).not.toContain("tailwind-merge");
    expect(readFileSync(join(SRC, "lib/utils.ts"), "utf8")).not.toMatch(/tailwind-merge/);
  });
});

describe("the primitives still take a caller's override", () => {
  it("button: sizes, and a height or padding given by the caller wins", () => {
    expect(buttonVariants({ size: "sm" })).toContain("h-9");
    render(
      <>
        <Button size="sm" className="h-11">
          Tall small
        </Button>
        <Button variant="link" className="h-auto p-0">
          Inline link
        </Button>
        <Button>Plain</Button>
      </>,
    );
    const tall = classes(screen.getByRole("button", { name: "Tall small" }));
    expect(tall).toContain("h-11");
    expect(tall).not.toContain("h-9");
    expect(tall).toEqual(expect.arrayContaining(["touch-target", "px-3.5", "text-sm"]));

    const inline = classes(screen.getByRole("button", { name: "Inline link" }));
    expect(inline).toEqual(expect.arrayContaining(["h-auto", "p-0", "text-base", "text-accent"]));
    expect(inline).not.toContain("h-11");
    expect(inline).not.toContain("px-5");

    expect(classes(screen.getByRole("button", { name: "Plain" }))).toEqual(
      expect.arrayContaining(["h-11", "px-5", "text-base", "bg-primary", "text-on-primary"]),
    );
  });

  it("inputs: a narrow input, and a text area with its own height", () => {
    render(
      <>
        <Input aria-label="Narrow" className="w-28 tabular-nums" />
        <Input aria-label="Full" />
        <Textarea aria-label="Short" className="min-h-20" />
        <Textarea aria-label="Fixed" className="h-44 resize-none" />
        <Textarea aria-label="Default" />
      </>,
    );
    const narrow = classes(screen.getByLabelText("Narrow"));
    expect(narrow).toContain("w-28");
    expect(narrow).not.toContain("w-full");
    expect(classes(screen.getByLabelText("Full"))).toEqual(
      expect.arrayContaining(["h-11", "w-full", "px-3", "text-base", "border-border-strong"]),
    );

    // A text area is never the one-line height of an input.
    for (const name of ["Short", "Fixed", "Default"]) {
      expect(classes(screen.getByLabelText(name))).not.toContain("h-11");
    }
    const short = classes(screen.getByLabelText("Short"));
    expect(short).toEqual(expect.arrayContaining(["h-auto", "min-h-20", "py-2.5"]));
    expect(short).not.toContain("min-h-28");
    const fixed = classes(screen.getByLabelText("Fixed"));
    expect(fixed).toEqual(expect.arrayContaining(["h-44", "min-h-28"]));
    expect(fixed).not.toContain("h-auto");
    expect(classes(screen.getByLabelText("Default"))).toEqual(
      expect.arrayContaining(["h-auto", "min-h-28", "w-full"]),
    );
  });

  it("card, empty state and badge", () => {
    render(
      <>
        <Card data-testid="card" className="border-accent bg-accent-soft p-5" />
        <EmptyState title="Nothing yet" className="py-6" />
        <Badge tone="success">Done</Badge>
      </>,
    );
    const card = classes(screen.getByTestId("card"));
    expect(card).toEqual(expect.arrayContaining(["border", "border-accent", "bg-accent-soft"]));
    expect(card).not.toContain("border-border");
    expect(card).not.toContain("bg-surface");

    const empty = classes(screen.getByRole("heading", { name: "Nothing yet" }).parentElement!);
    expect(empty).toEqual(expect.arrayContaining(["px-4", "py-6"]));
    expect(empty).not.toContain("py-10");

    expect(classes(screen.getByText("Done"))).toEqual(
      expect.arrayContaining(["px-2.5", "py-0.5", "text-xs", "bg-success-soft", "text-success"]),
    );
  });

  it("table: alignment, the main column and a row's own classes", () => {
    render(
      <DataTable
        caption="Fees"
        columns={[
          { id: "name", header: "Name", primary: true, cell: (r: { name: string }) => r.name },
          { id: "paid", header: "Paid", align: "right", className: "w-24", cell: () => "100" },
        ]}
        rows={[{ name: "Asha" }]}
        rowKey={(r) => r.name}
        rowClassName={() => "bg-accent-soft"}
      />,
    );
    const table = screen.getByRole("table");
    const [name, paid] = within(table).getAllByRole("cell");
    expect(classes(name!)).toEqual(expect.arrayContaining(["px-4", "py-3", "font-semibold"]));
    expect(classes(paid!)).toEqual(
      expect.arrayContaining(["px-4", "py-3", "text-right", "tabular-nums", "w-24"]),
    );
    expect(classes(within(table).getAllByRole("row")[1]!)).toEqual(
      expect.arrayContaining(["hover:bg-surface-2", "bg-accent-soft"]),
    );
  });
});

describe("a link that looks like a button (asChild)", () => {
  it("gives the child the classes and props, keeping the child's own", () => {
    render(
      <Button asChild variant="secondary" className="mt-2" aria-label="Open the course">
        <a href="#english" className="underline" data-kind="course">
          English
        </a>
      </Button>,
    );
    const link = screen.getByRole("link", { name: "Open the course" });
    expect(link.tagName).toBe("A");
    expect(link).toHaveAttribute("href", "#english");
    expect(link).toHaveAttribute("data-kind", "course");
    expect(classes(link)).toEqual(
      expect.arrayContaining(["h-11", "bg-surface", "mt-2", "underline"]),
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("runs both click handlers, the child's first, and keeps both refs", () => {
    const order: string[] = [];
    const outer = createRef<HTMLElement>();
    const inner = createRef<HTMLAnchorElement>();
    const { unmount } = render(
      <Slot ref={outer as never} onClick={() => order.push("slot")} style={{ color: "red" }}>
        <a href="#x" ref={inner} onClick={() => order.push("child")} style={{ margin: 0 }}>
          Go
        </a>
      </Slot>,
    );
    const link = screen.getByRole("link", { name: "Go" });
    fireEvent.click(link);
    expect(order).toEqual(["child", "slot"]);
    expect(outer.current).toBe(link);
    expect(inner.current).toBe(link);
    expect(link.style.color).toBe("red");
    expect(link.style.margin).toBe("0px");
    unmount();
    expect(outer.current).toBeNull();
    expect(inner.current).toBeNull();
  });

  it("renders nothing for anything but one element", () => {
    const { container } = render(<Slot className="x">just text</Slot>);
    expect(container).toBeEmptyDOMElement();
  });

  it("does not load the library version", () => {
    expect(readFileSync(join(SRC, "components/ui/button.tsx"), "utf8")).not.toMatch(/@radix-ui/);
  });
});

describe("the account menu", () => {
  const signOut = vi.fn();
  beforeEach(() => signOut.mockReset());

  const menu = () => (
    <>
      <button type="button">Before</button>
      <Dropdown>
        <DropdownTrigger>Account menu for Asha</DropdownTrigger>
        <DropdownContent>
          <DropdownLabel>Asha Verma</DropdownLabel>
          <DropdownSeparator />
          <DropdownItem href="/change-password">Change password</DropdownItem>
          <DropdownItem onSelect={signOut}>Sign out</DropdownItem>
        </DropdownContent>
      </Dropdown>
      <button type="button">After</button>
    </>
  );
  const trigger = () => screen.getByRole("button", { name: "Account menu for Asha" });
  const item = (name: string) => screen.getByRole("menuitem", { name });
  const key = (k: string) => fireEvent.keyDown(document.activeElement!, { key: k });

  it("is closed at first, and the button says so", () => {
    render(menu());
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger()).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger()).toHaveAttribute("aria-expanded", "false");
    expect(trigger()).not.toHaveAttribute("aria-controls");
  });

  it("a click opens it, named after its button, with no item chosen yet", () => {
    render(menu());
    fireEvent.click(trigger(), { detail: 1 });
    const list = screen.getByRole("menu");
    expect(trigger()).toHaveAttribute("aria-expanded", "true");
    expect(trigger()).toHaveAttribute("aria-controls", list.id);
    expect(list).toHaveAttribute("aria-labelledby", trigger().id);
    expect(document.activeElement).toBe(list);
    expect(within(list).getAllByRole("menuitem")).toHaveLength(2);
    expect(within(list).getByRole("separator")).toBeInTheDocument();
    expect(item("Change password")).toHaveAttribute("href", "/change-password");
    // A second click closes it.
    fireEvent.click(trigger(), { detail: 1 });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("Enter or Space on the button opens it on the first item; the up arrow on the last", () => {
    render(menu());
    trigger().focus();
    // A click made by the keyboard has no pointer detail.
    fireEvent.click(trigger(), { detail: 0 });
    expect(document.activeElement).toBe(item("Change password"));
    key("Escape");
    expect(screen.queryByRole("menu")).toBeNull();

    key("ArrowUp");
    expect(document.activeElement).toBe(item("Sign out"));
    key("Escape");
    key("ArrowDown");
    expect(document.activeElement).toBe(item("Change password"));
  });

  it("arrows, Home, End and a typed letter move between the items", () => {
    render(menu());
    fireEvent.click(trigger(), { detail: 1 });
    key("ArrowDown");
    expect(document.activeElement).toBe(item("Change password"));
    key("ArrowDown");
    expect(document.activeElement).toBe(item("Sign out"));
    key("ArrowDown");
    expect(document.activeElement).toBe(item("Sign out"));
    key("ArrowUp");
    expect(document.activeElement).toBe(item("Change password"));
    key("End");
    expect(document.activeElement).toBe(item("Sign out"));
    key("Home");
    expect(document.activeElement).toBe(item("Change password"));
    key("s");
    expect(document.activeElement).toBe(item("Sign out"));
    key("c");
    expect(document.activeElement).toBe(item("Change password"));
  });

  it("Escape closes it and gives focus back to the button", () => {
    render(menu());
    fireEvent.click(trigger(), { detail: 0 });
    key("Escape");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger());
    expect(trigger()).toHaveAttribute("aria-expanded", "false");
  });

  it("Tab closes it, from the button's place in the page", () => {
    render(menu());
    fireEvent.click(trigger(), { detail: 0 });
    key("Tab");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it("a press or a focus anywhere else closes it and leaves focus there", () => {
    render(menu());
    fireEvent.click(trigger(), { detail: 1 });
    fireEvent.pointerDown(screen.getByRole("button", { name: "After" }));
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.click(trigger(), { detail: 1 });
    // A press inside the menu is not "elsewhere".
    fireEvent.pointerDown(item("Sign out"));
    expect(screen.getByRole("menu")).toBeInTheDocument();
    act(() => screen.getByRole("button", { name: "Before" }).focus());
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Before" }));
  });

  it("choosing an item runs it once and closes the menu", () => {
    render(menu());
    fireEvent.click(trigger(), { detail: 1 });
    fireEvent.click(item("Sign out"));
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("Space follows a link item, as Enter does", () => {
    render(menu());
    fireEvent.click(trigger(), { detail: 0 });
    const link = item("Change password");
    const followed = vi.fn((event: Event) => event.preventDefault());
    link.addEventListener("click", followed);
    fireEvent.keyDown(link, { key: " " });
    expect(followed).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("the pointer highlights the item it is over", () => {
    render(menu());
    fireEvent.click(trigger(), { detail: 1 });
    fireEvent.pointerMove(item("Sign out"));
    expect(document.activeElement).toBe(item("Sign out"));
  });

  it("the frame's menus load no menu or dialog library", () => {
    for (const file of [
      "components/ui/dropdown.tsx",
      "components/shell/user-menu.tsx",
      "components/shell/more-menu.tsx",
      "components/shell/app-shell.tsx",
      "components/shell/nav-link.tsx",
    ]) {
      const source = readFileSync(join(SRC, file), "utf8");
      expect(source, file).not.toMatch(/@radix-ui|components\/ui\/dialog/);
    }
  });
});

describe("the phone 'More' sheet is a real modal", () => {
  beforeEach(() => {
    path.current = "/";
  });
  const page = () => (
    <>
      <main>
        <a href="#behind">Behind the sheet</a>
      </main>
      <nav>
        <MoreMenu label="Sections">
          <a href="#quizzes">Quizzes</a>
          <a href="#fees">Fees</a>
        </MoreMenu>
      </nav>
    </>
  );
  const more = () => screen.getByRole("button", { name: "More", hidden: true });
  const open = () => {
    more().focus();
    fireEvent.click(more());
    return screen.getByRole("dialog");
  };

  it("the button says what it opens and whether it is open", () => {
    render(page());
    expect(more()).toHaveAttribute("aria-haspopup", "dialog");
    expect(more()).toHaveAttribute("aria-expanded", "false");
    const sheet = open();
    expect(more()).toHaveAttribute("aria-expanded", "true");
    expect(more()).toHaveAttribute("aria-controls", sheet.id);
  });

  it("is a modal dialog named by its title, with focus moved inside", () => {
    render(page());
    const sheet = open();
    expect(sheet).toHaveAttribute("aria-modal", "true");
    expect(sheet).toHaveAccessibleName("Sections");
    expect(within(sheet).getByRole("heading", { level: 2, name: "Sections" })).toBeInTheDocument();
    expect(document.activeElement).toBe(within(sheet).getByRole("button", { name: "Close" }));
  });

  it("puts the rest of the page out of reach while open, and back when closed", () => {
    const { container } = render(page());
    expect(container).not.toHaveAttribute("inert");
    const sheet = open();
    // The page (everything but the sheet) cannot be clicked, focused or read.
    expect(container).toHaveAttribute("inert");
    expect(container.contains(sheet)).toBe(false);
    expect(sheet.closest("[inert]")).toBeNull();
    expect(document.documentElement.style.overflow).toBe("hidden");

    fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(container).not.toHaveAttribute("inert");
    expect(document.documentElement.style.overflow).toBe("");
  });

  it("leaves alone what was already out of reach", () => {
    const { container } = render(page());
    container.setAttribute("inert", "");
    const sheet = open();
    fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    expect(container).toHaveAttribute("inert");
  });

  it("Tab goes round inside the sheet in both directions", () => {
    render(page());
    const sheet = open();
    const close = within(sheet).getByRole("button", { name: "Close" });
    const last = within(sheet).getByRole("link", { name: "Fees" });

    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(document.activeElement).toBe(close);

    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);

    // In the middle Tab is left to the browser.
    const middle = within(sheet).getByRole("link", { name: "Quizzes" });
    middle.focus();
    const event = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    middle.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it.each([
    ["Escape", () => fireEvent.keyDown(document.activeElement!, { key: "Escape" })],
    ["the Close button", () => fireEvent.click(screen.getByRole("button", { name: "Close" }))],
    [
      "a tap outside the sheet",
      () => fireEvent.click(screen.getByRole("dialog").previousElementSibling!),
    ],
  ])("%s closes it and gives focus back to the More button", (_name, close) => {
    render(page());
    open();
    close();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(more());
    expect(more()).toHaveAttribute("aria-expanded", "false");
  });
});

describe("navigation links fetch ahead only when someone means to use them", () => {
  beforeEach(() => {
    path.current = "/";
  });

  /** The pointer arrives and stays for longer than the pause. */
  const rest = (el: Element) => {
    vi.useFakeTimers();
    try {
      fireEvent.pointerEnter(el);
      act(() => void vi.advanceTimersByTime(INTENT_DELAY_MS));
    } finally {
      vi.useRealTimers();
    }
  };

  it("a pointer only passing over it fetches nothing", () => {
    vi.useFakeTimers();
    try {
      render(<NavLink href="/quizzes">Quizzes</NavLink>);
      const link = screen.getByRole("link", { name: "Quizzes" });
      fireEvent.pointerEnter(link);
      act(() => void vi.advanceTimersByTime(INTENT_DELAY_MS - 1));
      expect(link).toHaveAttribute("data-prefetch", "false");
      fireEvent.pointerLeave(link);
      act(() => void vi.advanceTimersByTime(INTENT_DELAY_MS * 5));
      expect(link).toHaveAttribute("data-prefetch", "false");
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["the pointer rests on it", rest],
    ["a finger touches it", (el: Element) => fireEvent.touchStart(el)],
    ["the keyboard reaches it", (el: Element) => fireEvent.focus(el)],
  ])("not when it appears, but once %s", (_name, intend) => {
    render(<NavLink href="/quizzes">Quizzes</NavLink>);
    const link = screen.getByRole("link", { name: "Quizzes" });
    expect(link).toHaveAttribute("data-prefetch", "false");
    intend(link);
    // `null` hands the link back to the framework's own fetching ahead.
    expect(link).toHaveAttribute("data-prefetch", "null");
  });

  it("still marks the current page, and its colour replaces the resting one", () => {
    path.current = "/quizzes/abc";
    render(
      <>
        <NavLink
          href="/quizzes"
          className="text-muted px-3"
          activeClassName="bg-surface-2 text-text"
        >
          Quizzes
        </NavLink>
        <NavLink href="/" className="text-muted px-3" activeClassName="text-text">
          Home
        </NavLink>
        <NavLink href="/soon" disabled className="text-muted">
          Soon
        </NavLink>
      </>,
    );
    const current = screen.getByRole("link", { name: "Quizzes" });
    expect(current).toHaveAttribute("aria-current", "page");
    expect(classes(current)).toEqual(expect.arrayContaining(["px-3", "bg-surface-2", "text-text"]));
    expect(classes(current)).not.toContain("text-muted");

    const other = screen.getByRole("link", { name: "Home" });
    expect(other).not.toHaveAttribute("aria-current");
    expect(classes(other)).toContain("text-muted");

    expect(screen.queryByRole("link", { name: "Soon" })).toBeNull();
    expect(screen.getByText("Soon")).toHaveAttribute("aria-disabled", "true");
  });
});

describe("the public settings are checked without the validation library", () => {
  const good = {
    NEXT_PUBLIC_SUPABASE_URL: "https://example-project.supabase.co",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test_key_for_unit_tests",
    NEXT_PUBLIC_SITE_URL: "http://localhost:3000",
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: undefined,
    NEXT_PUBLIC_GOOGLE_AUTH_ENABLED: undefined,
  };

  it("accepts good values and fills in what may be left out", () => {
    expect(parsePublicEnv(good)).toEqual({
      ...good,
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
      NEXT_PUBLIC_GOOGLE_AUTH_ENABLED: false,
    });
    expect(
      parsePublicEnv({ ...good, NEXT_PUBLIC_GOOGLE_AUTH_ENABLED: "true" })
        .NEXT_PUBLIC_GOOGLE_AUTH_ENABLED,
    ).toBe(true);
  });

  it.each([
    [{ NEXT_PUBLIC_SUPABASE_URL: undefined }, "NEXT_PUBLIC_SUPABASE_URL: must be a URL"],
    [{ NEXT_PUBLIC_SUPABASE_URL: "not a url" }, "NEXT_PUBLIC_SUPABASE_URL: must be a URL"],
    [{ NEXT_PUBLIC_SITE_URL: "" }, "NEXT_PUBLIC_SITE_URL: must be a URL"],
    [
      { NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "short" },
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: must be at least 20 characters",
    ],
    [
      { NEXT_PUBLIC_GOOGLE_AUTH_ENABLED: "yes" },
      'NEXT_PUBLIC_GOOGLE_AUTH_ENABLED: must be "true" or "false"',
    ],
  ])("refuses to start on a bad value: %j", (change, problem) => {
    expect(() => parsePublicEnv({ ...good, ...change })).toThrow(
      `Invalid public environment configuration: ${problem}`,
    );
  });

  it("names every problem at once", () => {
    expect(() =>
      parsePublicEnv({ ...good, NEXT_PUBLIC_SITE_URL: undefined, NEXT_PUBLIC_SUPABASE_URL: "x" }),
    ).toThrow(/NEXT_PUBLIC_SUPABASE_URL: must be a URL; NEXT_PUBLIC_SITE_URL: must be a URL/);
  });

  it("the file the sign-in pages load does not import the library", () => {
    expect(readFileSync(join(SRC, "env.ts"), "utf8")).not.toMatch(/from "zod"/);
  });
});
