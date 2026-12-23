import { readFileSync } from "node:fs";
import { join } from "node:path";

import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { landing, type LandingContent } from "@/content/landing";
import { LandingPage } from "@/features/landing/landing-page";

/*
 * The public landing page. It is built from one content file; the academy's
 * own material (founder, method, photographs, placed students, feedback,
 * figures, contact) is optional and each part appears only when filled in.
 */

/** The page with none of the academy's optional material. */
const BARE: LandingContent = {
  ...landing,
  academy: { name: "WINGZ Academy" },
  method: undefined,
  founder: {},
  room: { ...landing.room, photos: [] },
  placements: { ...landing.placements, items: [] },
  feedback: { title: landing.feedback.title, items: [] },
  stats: [],
  contact: {},
};

const hrefs = (container: HTMLElement) =>
  [...container.querySelectorAll("a")].map((a) => a.getAttribute("href") ?? "");

const INTERNAL = new Set(["/login", "/signup"]);

describe("the landing page with nothing optional", () => {
  it("is complete: one top heading, the courses, what is inside, and both actions", () => {
    const { container } = render(<LandingPage content={BARE} year={2026} />);

    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Find your voice. Expand your possibilities.",
    );
    expect(screen.getByRole("banner")).toBeInTheDocument();
    expect(screen.getByRole("main")).toBeInTheDocument();
    expect(screen.getByRole("contentinfo")).toHaveTextContent("© 2026 WINGZ Academy");

    for (const name of [
      "Spoken English",
      "Communication",
      "Verbal Ability",
      "Campus Placement",
      "IELTS Preparation",
    ]) {
      expect(screen.getByRole("heading", { level: 3, name })).toBeInTheDocument();
    }
    expect(screen.getByText(/questions reported by candidates/)).toBeInTheDocument();
    expect(screen.getByText(/It is practice, not a promise of results/)).toBeInTheDocument();

    expect(screen.getAllByRole("link", { name: "Sign in" }).length).toBeGreaterThanOrEqual(2);
    expect(
      screen.getAllByRole("link", { name: "Create a free account" }).length,
    ).toBeGreaterThanOrEqual(2);

    // No empty shells of the optional sections, and no picture to load.
    for (const title of ["Placed students", "What our students say", "In the room"]) {
      expect(screen.queryByRole("heading", { name: title })).toBeNull();
    }
    expect(screen.queryByText("The founder")).toBeNull();
    expect(screen.queryByText("Contact")).toBeNull();
    expect(container.querySelector("img[src*='founder'], img[src*='room']")).toBeNull();
  });

  it("links only to sign-in and sign-up, and to places on the page itself", () => {
    const { container } = render(<LandingPage content={BARE} year={2026} />);
    const links = hrefs(container);
    expect(links.length).toBeGreaterThan(4);
    for (const href of links) {
      if (href.startsWith("#")) {
        expect(container.querySelector(`[id="${href.slice(1)}"]`), href).not.toBeNull();
      } else {
        expect(INTERNAL.has(href), href).toBe(true);
      }
    }
  });

  it("headings go down one level at a time", () => {
    const { container } = render(<LandingPage content={BARE} year={2026} />);
    const levels = [...container.querySelectorAll("h1,h2,h3,h4")].map((h) => Number(h.tagName[1]));
    expect(levels[0]).toBe(1);
    levels.reduce((previous, level) => {
      expect(level - previous).toBeLessThanOrEqual(1);
      return level;
    });
  });
});

describe("the landing page as published", () => {
  it("shows the founder, the method, placed students, feedback and contact", () => {
    render(<LandingPage content={landing} year={2026} />);

    expect(screen.getByRole("heading", { level: 2, name: "Mukta Dengra" })).toBeInTheDocument();
    expect(screen.getAllByText("Founder, WINGZ Academy").length).toBeGreaterThanOrEqual(1);
    expect(
      screen.getByRole("heading", { name: "Beyond Training. Towards Transformation." }),
    ).toBeInTheDocument();
    expect(screen.getByText("Experience before explanation")).toBeInTheDocument();

    const placed = screen.getByRole("region", { name: "Placed students" });
    expect(within(placed).getAllByRole("listitem")).toHaveLength(landing.placements.items.length);

    const said = screen.getByRole("region", { name: "What our students say" });
    expect(within(said).getAllByRole("figure")).toHaveLength(3);
    // A rating is never shown without how many responses it comes from.
    expect(within(said).getByText("5.0")).toBeInTheDocument();
    expect(within(said).getByText("from 3 responses")).toBeInTheDocument();

    expect(screen.getByRole("link", { name: "+91 7987819240" })).toHaveAttribute(
      "href",
      "tel:+917987819240",
    );
  });

  it("a rating without its number of responses is left out", () => {
    render(
      <LandingPage
        content={{ ...landing, feedback: { ...landing.feedback, responses: undefined } }}
        year={2026}
      />,
    );
    expect(screen.queryByText("5.0")).toBeNull();
  });

  it("figures appear when the academy supplies some", () => {
    render(
      <LandingPage
        content={{ ...BARE, stats: [{ value: "13", label: "years of experience" }] }}
        year={2026}
      />,
    );
    const figures = screen.getByRole("region", { name: "WINGZ Academy in numbers" });
    expect(within(figures).getByText("13")).toBeInTheDocument();
    expect(within(figures).getByText("years of experience")).toBeInTheDocument();
  });

  it("inside the site it links only to sign-in and sign-up; outside, only to the academy's own places", () => {
    const { container } = render(<LandingPage content={landing} year={2026} />);
    const allowedOutside = [
      "https://www.wingzacademy.online/",
      "https://www.instagram.com/mukta_dengra/",
      "https://wa.me/917987819240",
      "tel:+917987819240",
    ];
    for (const href of hrefs(container)) {
      if (href.startsWith("#")) continue;
      if (href.startsWith("/")) expect(INTERNAL.has(href), href).toBe(true);
      else expect(allowedOutside, href).toContain(href);
    }
    // A link that leaves the site says so, and gives the other site nothing.
    for (const link of container.querySelectorAll<HTMLAnchorElement>('a[target="_blank"]')) {
      expect(link.rel).toBe("noopener noreferrer");
      expect(link).toHaveTextContent(/opens in a new tab/);
    }
  });

  it("every picture is a local file with a description and a fixed size", () => {
    const { container } = render(<LandingPage content={landing} year={2026} />);
    const pictures = [...container.querySelectorAll("img")];
    expect(pictures.length).toBeGreaterThan(3);
    for (const img of pictures) {
      expect(img.getAttribute("src")).not.toMatch(/^(https?:)?\/\//);
      expect(img.hasAttribute("width") && img.hasAttribute("height")).toBe(true);
      // The logo is decoration beside the name; every photograph is described.
      if (img.getAttribute("alt") === "") expect(img.closest("header, footer")).not.toBeNull();
    }
    // Only the picture at the top is fetched eagerly.
    expect(pictures.filter((img) => img.getAttribute("loading") === "eager")).toHaveLength(1);
  });
});

describe("what the landing page is built from", () => {
  const read = (file: string) => readFileSync(join(process.cwd(), "src", file), "utf8");

  it("asks the API for nothing and runs no script of its own", () => {
    for (const file of ["features/landing/landing-page.tsx", "app/welcome/page.tsx"]) {
      const text = read(file);
      expect(text).not.toMatch(/^"use client"/m);
      expect(text).not.toMatch(/serverApi|requireMe|getMe|fetch\(|@\/lib\/api|@\/lib\/supabase/);
      expect(text).not.toMatch(/dangerouslySetInnerHTML/);
    }
  });

  it("student feedback is quoted as published, trimmed only with an ellipsis", () => {
    for (const item of landing.feedback.items) {
      expect(item.quote.length).toBeGreaterThan(0);
      expect(item.quote).not.toMatch(/\.\.\.$/);
    }
  });

  it("holds no email address, since the academy publishes none", () => {
    expect(landing.contact.email).toBeUndefined();
    expect(read("content/landing.ts")).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
  });
});
