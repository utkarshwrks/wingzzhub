import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { LoadProblem } from "@/components/ui/state";
import { Watermark } from "@/components/shell/watermark";
import { AdminDashboard } from "@/features/admin/dashboard";
import { StudentHome } from "@/features/home/student-home";

import {
  COURSES,
  GENERAL_USER,
  OVERVIEW,
  RECENT_STUDENTS,
  STUDENT,
} from "../../src/app/design/fixtures";

describe("StudentHome", () => {
  it("shows an enrolled student their courses and warns when access ends soon", () => {
    render(<StudentHome me={STUDENT} courses={COURSES} />);
    expect(screen.getByRole("heading", { level: 1, name: "Hi Asha" })).toBeInTheDocument();
    const mine = screen.getByRole("region", { name: "Your courses" });
    expect(within(mine).getByRole("link", { name: /Spoken English/ })).toHaveAttribute(
      "href",
      "/courses/spoken-english",
    );
    expect(within(mine).getByText(/days? left/)).toBeInTheDocument();
  });

  it("shows a free account what is open and gives no links into locked features", () => {
    render(
      <StudentHome me={GENERAL_USER} courses={COURSES.map((c) => ({ ...c, has_access: false }))} />,
    );
    expect(screen.queryByRole("region", { name: "Your courses" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Library/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Quizzes/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /AI practice/ })).not.toBeInTheDocument();
    expect(screen.getAllByText("Enrolled only").length).toBeGreaterThan(0);
  });
});

describe("AdminDashboard", () => {
  it("shows the numbers the API returned", () => {
    render(<AdminDashboard overview={OVERVIEW} recent={RECENT_STUDENTS} />);
    expect(screen.getByText("128")).toBeInTheDocument();
    expect(screen.getByText("₹15,36,000")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "72");
    expect(screen.getByRole("link", { name: /Priya Nair/ })).toBeInTheDocument();
  });

  it("has an empty state with a next step", () => {
    render(<AdminDashboard overview={{ ...OVERVIEW, students: 0 }} recent={[]} />);
    expect(screen.getByRole("heading", { name: "No students yet" })).toBeInTheDocument();
  });
});

describe("LoadProblem", () => {
  it("says 'could not find' for a missing thing", () => {
    render(<LoadProblem kind="not_found" what="student" />);
    expect(screen.getByRole("heading")).toHaveTextContent("We could not find that student");
  });

  it("says 'could not load' for a failed request, and never 'not found'", () => {
    render(<LoadProblem kind="unavailable" what="student" />);
    expect(screen.getByRole("heading")).toHaveTextContent("We could not load this student");
    expect(screen.queryByText(/could not find/)).not.toBeInTheDocument();
  });
});

describe("Watermark", () => {
  it("carries the student's name and phone, and cannot inject markup", () => {
    const { container } = render(
      <Watermark name={'Asha <script>"x"</script>'} phone="+91 98765 43210" />,
    );
    const el = container.querySelector("[data-watermark]") as HTMLElement;
    const svg = decodeURIComponent(el.style.backgroundImage);
    expect(svg).toContain("Asha");
    expect(svg).toContain("+91 98765 43210");
    expect(svg).not.toContain("<script>");
    expect(el).toHaveAttribute("aria-hidden", "true");
  });
});
