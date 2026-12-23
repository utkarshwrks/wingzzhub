import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { CHANGE_NOTE, CompanyGuide, CompanyList } from "@/features/question-bank/company-views";
import type { CompanyDetail, CompanySummary } from "@/features/question-bank/format";

const summary = (extra: Partial<CompanySummary> = {}): CompanySummary => ({
  slug: "tcs",
  name: "TCS",
  about: "A large IT services company.",
  round_count: 3,
  question_count: 39,
  ...extra,
});

const detail = (extra: Partial<CompanyDetail> = {}): CompanyDetail => ({
  slug: "tcs",
  name: "TCS",
  about: "A large IT services company.\nSecond line.",
  hiring_process: "Online test, then interviews.",
  tips: ["Practise mental arithmetic.", "<b>Read</b> the question twice."],
  source_url: "https://www.tcs.com/careers",
  checked_on: "2026-12-23",
  question_count: 39,
  rounds: [
    {
      id: "0b6f4c1e-0000-4000-8000-0000000000a1",
      position: 1,
      name: "NQT",
      description: "Aptitude and reasoning.\nNo negative marking.",
      format: "Online test",
      duration_minutes: 75,
      sections: [
        { name: "Numerical ability", questions: 20, minutes: 25 },
        { name: "Verbal ability", questions: null, minutes: null },
      ],
      source_url: "https://prep.example.com/tcs-nqt",
      checked_on: "2026-12-20",
    },
    {
      id: "0b6f4c1e-0000-4000-8000-0000000000a2",
      position: 2,
      name: "Technical interview",
      description: "",
      format: "Interview",
      duration_minutes: null,
      sections: [],
      source_url: "http://insecure.example.com/tcs",
      checked_on: "2026-12-21",
    },
  ],
  ...extra,
});

describe("company list", () => {
  it("shows each company with its rounds, and its questions only when the API gave a number", () => {
    render(
      <CompanyList
        companies={[
          summary(),
          summary({ slug: "infosys", name: "Infosys", round_count: 1, question_count: null }),
        ]}
      />,
    );
    expect(screen.getByRole("link", { name: "TCS" })).toHaveAttribute("href", "/companies/tcs");
    expect(screen.getByText("3 rounds · 39 questions")).toBeInTheDocument();
    expect(screen.getByText("1 round")).toBeInTheDocument();
  });

  it("says so when there are none yet", () => {
    render(<CompanyList companies={[]} />);
    expect(screen.getByText("No company guides yet")).toBeInTheDocument();
  });

  it("shows text from the guide as text", () => {
    const { container } = render(
      <CompanyList companies={[summary({ about: "<img src=x onerror=alert(1)>" })]} />,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeInTheDocument();
  });
});

describe("company guide", () => {
  it("shows the guide, the rounds in order with their sections, and the tips", () => {
    const { container } = render(<CompanyGuide company={detail()} />);
    expect(screen.getByText(CHANGE_NOTE)).toBeInTheDocument();
    expect(CHANGE_NOTE).toBe(
      "Hiring processes change. Check the company's careers page before you apply.",
    );
    const about = screen.getByText(/A large IT services company/);
    expect(about.textContent).toBe("A large IT services company.\nSecond line.");
    expect(about.className).toContain("whitespace-pre-wrap");

    const rounds = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(rounds).toEqual(["Round 1: NQT", "Round 2: Technical interview"]);
    expect(screen.getByText("Online test · 75 min")).toBeInTheDocument();
    const table = screen.getByRole("table", { name: "Sections of NQT" });
    expect(within(table).getByRole("row", { name: /Numerical ability 20 25/ })).toBeInTheDocument();
    expect(within(table).getByRole("row", { name: /Verbal ability — —/ })).toBeInTheDocument();

    expect(screen.getByText("Practise mental arithmetic.")).toBeInTheDocument();
    expect(screen.getByText("<b>Read</b> the question twice.")).toBeInTheDocument();
    expect(container.querySelector("b")).toBeNull();
  });

  it("links each https source in a new tab, with the date it was checked", () => {
    render(<CompanyGuide company={detail()} />);
    const links = screen.getAllByRole("link", { name: /opens in a new tab/ });
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "https://prep.example.com/tcs-nqt",
      "https://www.tcs.com/careers",
    ]);
    for (const link of links) {
      expect(link).toHaveAttribute("target", "_blank");
      expect(link).toHaveAttribute("rel", "noopener noreferrer");
    }
    expect(screen.getByText(/checked on 23 Dec 2026/)).toBeInTheDocument();
    expect(screen.getByText(/checked on 20 Dec 2026/)).toBeInTheDocument();
  });

  it("shows a source that is not https as text only", () => {
    render(<CompanyGuide company={detail({ source_url: "javascript:alert(1)" })} />);
    const hrefs = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
    expect(hrefs).not.toContain("http://insecure.example.com/tcs");
    expect(hrefs.some((href) => href?.startsWith("javascript:"))).toBe(false);
    expect(screen.getByText("http://insecure.example.com/tcs")).toBeInTheDocument();
    expect(screen.getByText("javascript:alert(1)")).toBeInTheDocument();
  });

  it("offers the company's questions only when the question bank is open to the student", () => {
    const { unmount } = render(<CompanyGuide company={detail()} />);
    expect(screen.getByRole("link", { name: "Practise TCS questions" })).toHaveAttribute(
      "href",
      "/question-bank?company=tcs",
    );
    unmount();
    render(<CompanyGuide company={detail({ question_count: null })} />);
    expect(screen.queryByRole("link", { name: /Practise/ })).not.toBeInTheDocument();
  });
});
