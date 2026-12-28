import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

let pathname = "/courses";
vi.mock("next/navigation", () => ({ usePathname: () => pathname }));
vi.mock("next/link", () => ({
  default: (props: Record<string, unknown>) => {
    const rest = { ...props };
    delete rest.prefetch;
    return <a {...(rest as object)} />;
  },
}));

import { NavLink } from "@/components/shell/nav-link";

function Menu() {
  return (
    <nav>
      {["/courses", "/movies", "/writing"].map((href) => (
        <NavLink key={href} href={href} className="item" activeClassName="lit">
          {href}
        </NavLink>
      ))}
    </nav>
  );
}
const lit = () =>
  screen
    .getAllByRole("link")
    .filter((a) => a.className.includes("lit"))
    .map((a) => a.textContent);

describe("NavLink", () => {
  beforeEach(() => {
    pathname = "/courses";
  });

  it("lights only the last link clicked, and nothing stays lit after the page arrives", () => {
    const view = render(<Menu />);
    expect(lit()).toEqual(["/courses"]);
    fireEvent.click(screen.getByText("/movies"), { button: 0 });
    expect(lit()).toEqual(["/movies"]);
    fireEvent.click(screen.getByText("/writing"), { button: 0 });
    expect(lit()).toEqual(["/writing"]);

    pathname = "/writing";
    act(() => view.rerender(<Menu />));
    expect(lit()).toEqual(["/writing"]);

    // Coming back to the page the clicks were made on lights none of them again.
    pathname = "/courses";
    act(() => view.rerender(<Menu />));
    expect(lit()).toEqual(["/courses"]);
  });
});
