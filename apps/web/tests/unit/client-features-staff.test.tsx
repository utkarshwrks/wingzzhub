import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ADMIN_NAV, TRAINER_NAV } from "@/components/shell/nav";
import { addDays, boardProblem, sameIds, type Picked } from "@/features/admin/weekly/board-logic";
import { gdTopicSchema } from "@/features/admin/weekly/gd-topics-screen";
import {
  caseStudyBody,
  caseStudySchema,
  isMbaSection,
  MBA_PDF_MAX_BYTES,
  mbaHref,
  pdfProblem,
  presentationBody,
  presentationSchema,
  presentationTopicBody,
  presentationTopicSchema,
} from "@/features/admin/weekly/mba-forms";
import { movieBody, movieSchema } from "@/features/admin/weekly/movies-screen";
import { questionsAsText, statsLine } from "@/features/admin/weekly/practice-format";
import { practiceSetBody, practiceSetSchema } from "@/features/admin/weekly/practice-screen";
import {
  commaList,
  DeleteButton,
  isOptionalHttps,
  linesOf,
  listProblem,
  pasteProblems,
} from "@/features/admin/weekly/shared";
import { pasteSummary, wordSchema } from "@/features/admin/weekly/words-screen";
import { ApiError } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";

type Question = components["schemas"]["StaffPracticeQuestion"];

const messages = (
  schema: { safeParse: (v: unknown) => { error?: { issues: { message: string }[] } } },
  input: unknown,
) => schema.safeParse(input).error?.issues.map((issue) => issue.message) ?? [];

describe("lists typed as text", () => {
  it("splits lines and commas, dropping blanks", () => {
    expect(linesOf(" one \n\n two\n")).toEqual(["one", "two"]);
    expect(commaList("Drama, , Comedy ")).toEqual(["Drama", "Comedy"]);
  });

  it("explains a list of the wrong size, with long or repeated entries", () => {
    const limits = { min: 2, max: 3, maxLength: 5, one: "phrase" };
    expect(listProblem(["a"], limits)).toBe("Add at least 2 phrases.");
    expect(listProblem(["a", "b", "c", "d"], limits)).toBe("Keep it to 3 phrases.");
    expect(listProblem(["a", "toolong"], limits)).toBe("Keep each phrase under 5 characters.");
    expect(listProblem(["a", "A"], limits)).toBe("Each phrase can appear once.");
    expect(listProblem(["a", "b"], limits)).toBeNull();
  });

  it("allows an empty link or an https one, nothing else", () => {
    expect(isOptionalHttps("")).toBe(true);
    expect(isOptionalHttps("https://example.com/watch")).toBe(true);
    for (const bad of [
      "http://example.com",
      "javascript:alert(1)",
      "example.com",
      "//example.com",
    ]) {
      expect(isOptionalHttps(bad)).toBe(false);
    }
  });
});

describe("movie form", () => {
  const values = {
    title: "The Intern",
    year: "2015",
    genres: "Comedy, Drama",
    difficulty: "easy",
    why_watch: "Clear office English.",
    phrases: "a\nb\nc\nd\ne",
    task: "",
    watch_url: "",
    is_featured: false,
  };

  it("turns the form into what the API takes", () => {
    const parsed = movieSchema.parse(values);
    expect(movieBody(parsed)).toEqual({
      title: "The Intern",
      year: 2015,
      genres: ["Comedy", "Drama"],
      difficulty: "easy",
      why_watch: "Clear office English.",
      phrases: ["a", "b", "c", "d", "e"],
      task: null,
      watch_url: null,
      is_featured: false,
    });
  });

  it("asks for five to ten phrases, a genre and an https link", () => {
    expect(messages(movieSchema, { ...values, phrases: "a\nb" })).toEqual([
      "Add at least 5 phrases.",
    ]);
    expect(messages(movieSchema, { ...values, genres: " " })).toEqual(["Add at least 1 genres."]);
    expect(messages(movieSchema, { ...values, watch_url: "http://example.com" })).toEqual([
      "Enter a full link that starts with https://",
    ]);
    expect(messages(movieSchema, { ...values, year: "1800" })).toEqual([
      "Enter a year from 1900 on.",
    ]);
  });
});

describe("bank forms", () => {
  it("keeps a GD topic inside the limits the API enforces", () => {
    const topic = {
      title: "Is remote work here to stay?",
      category: "Workplace",
      background: "",
      arguments_for: "",
      arguments_against: "",
      facts: "",
    };
    expect(messages(gdTopicSchema, topic)).toEqual([]);
    expect(messages(gdTopicSchema, { ...topic, background: "x".repeat(1001) })).toEqual([
      "Keep the background under 1,000 characters.",
    ]);
    expect(messages(gdTopicSchema, { ...topic, title: " " })).toEqual(["Enter the topic."]);
  });

  it("needs every part of a word", () => {
    const word = {
      word: "candid",
      part_of_speech: "adjective",
      meaning: "honest",
      example: "A candid answer.",
      level: "basic",
    };
    expect(messages(wordSchema, word)).toEqual([]);
    expect(messages(wordSchema, { ...word, example: "" })).toEqual(["Enter an example sentence."]);
    expect(wordSchema.safeParse({ ...word, level: "expert" }).success).toBe(false);
  });

  it("says what a pasted list will do and did", () => {
    const base = { parsed: 5, added: 0, duplicates: [] as string[] };
    expect(pasteSummary({ ...base, dry_run: true })).toBe("5 words will be added.");
    expect(pasteSummary({ ...base, dry_run: true, duplicates: ["candid"] })).toBe(
      "4 words will be added. 1 already in the bank will be left as it is.",
    );
    expect(pasteSummary({ ...base, dry_run: false, added: 3, duplicates: ["a", "b"] })).toBe(
      "3 words added. 2 already in the bank were left as they are.",
    );
    expect(pasteSummary({ ...base, dry_run: false, parsed: 1, added: 1 })).toBe("1 word added.");
  });

  it("lists the lines the API refused", () => {
    const error = new ApiError(422, {
      code: "word_paste_invalid",
      message: "2 problems found in the pasted text. Nothing was added.",
      details: [
        { field: "line 2", message: "Add the meaning." },
        { field: null, message: "Too many lines." },
      ],
    });
    expect(pasteProblems(error)).toEqual({
      summary: "2 problems found in the pasted text. Nothing was added.",
      lines: ["Line 2: Add the meaning.", "Too many lines."],
    });
    expect(pasteProblems(new Error("boom")).lines).toEqual([]);
  });
});

describe("practice sets", () => {
  const values = {
    kind: "rc",
    track: "cat",
    title: "The slow city",
    level: "intermediate",
    passage: "Cities are slowing down.",
    source_credit: "",
    time_limit_minutes: "",
  };

  it("needs a passage for a reading set only, and a sensible time limit", () => {
    expect(messages(practiceSetSchema, values)).toEqual([]);
    expect(messages(practiceSetSchema, { ...values, passage: "" })).toEqual(["Paste the passage."]);
    expect(messages(practiceSetSchema, { ...values, kind: "parajumble", passage: "" })).toEqual([]);
    for (const bad of ["0", "181", "1.5", "ten"]) {
      expect(messages(practiceSetSchema, { ...values, time_limit_minutes: bad })).toHaveLength(1);
    }
  });

  it("sends no passage for a parajumble set and no limit when empty", () => {
    const rc = practiceSetBody(practiceSetSchema.parse({ ...values, time_limit_minutes: "12" }));
    expect(rc).toMatchObject({ passage: "Cities are slowing down.", time_limit_minutes: 12 });
    expect(rc.source_credit).toBeNull();
    const jumble = practiceSetBody(practiceSetSchema.parse({ ...values, kind: "parajumble" }));
    expect(jumble).toMatchObject({ passage: null, source_credit: null, time_limit_minutes: null });
  });

  it("writes questions back in the format the paste box reads", () => {
    const rc = {
      prompt: "What is\nslowing?",
      options: ["Cities", "Cars", "Rain", "Time"],
      correct_index: 2,
      explanation: "It says so.",
    } as Question;
    expect(questionsAsText("rc", [rc, { ...rc, explanation: "", correct_index: 0 }])).toBe(
      [
        "Q: What is slowing?\nA) Cities\nB) Cars\nC) Rain\nD) Time\nAnswer: C\nExplanation: It says so.",
        "Q: What is slowing?\nA) Cities\nB) Cars\nC) Rain\nD) Time\nAnswer: A",
      ].join("\n\n"),
    );
    const jumble = { sentences: ["First.", "Second."], explanation: "" } as Question;
    expect(questionsAsText("parajumble", [jumble])).toBe("1. First.\n2. Second.");
  });

  it("sums up attempts", () => {
    expect(statsLine({ attempt_count: 0, students_attempted: 0 })).toBe("No attempts yet");
    expect(statsLine({ attempt_count: 1, students_attempted: 1, average_percent: 50 })).toBe(
      "1 attempt by 1 student · average 50%",
    );
    expect(statsLine({ attempt_count: 12, students_attempted: 9, average_percent: null })).toBe(
      "12 attempts by 9 students",
    );
  });
});

describe("notice board builder", () => {
  const pick = (id: string, is_published = true): Picked => ({
    id,
    label: `Item ${id}`,
    is_published,
  });
  const many = (count: number) => Array.from({ length: count }, (_, i) => pick(String(i)));

  it("steps a week at a time across a year end", () => {
    expect(addDays("2026-12-28", 7)).toBe("2027-01-04");
    expect(addDays("2026-12-21", 14)).toBe("2027-01-04");
  });

  it("says what is missing before a board can be published", () => {
    expect(boardProblem({ topics: [], sets: many(1), words: many(10) })).toBe(
      "A board needs 1 to 5 GD topics.",
    );
    expect(boardProblem({ topics: many(1), sets: many(6), words: many(10) })).toBe(
      "A board needs 1 to 5 reading sets.",
    );
    expect(boardProblem({ topics: many(1), sets: many(1), words: many(9) })).toBe(
      "A board needs 10 to 30 words.",
    );
    expect(boardProblem({ topics: [pick("t", false)], sets: many(1), words: many(10) })).toMatch(
      /"Item t" is a draft/,
    );
    expect(boardProblem({ topics: many(5), sets: many(5), words: many(30) })).toBeNull();
  });

  it("notices a changed choice or order", () => {
    expect(sameIds(many(2), [{ id: "0" }, { id: "1" }])).toBe(true);
    expect(sameIds(many(2), [{ id: "1" }, { id: "0" }])).toBe(false);
    expect(sameIds(many(2), [{ id: "0" }])).toBe(false);
  });
});

describe("MBA corner forms", () => {
  it("keeps the list in the address", () => {
    expect(mbaHref("case-studies")).toBe("/admin/mba");
    expect(mbaHref("presentations")).toBe("/admin/mba?section=presentations");
    expect(isMbaSection("presentation-topics")).toBe(true);
    expect(isMbaSection("movies")).toBe(false);
    expect(isMbaSection(undefined)).toBe(false);
  });

  it("builds a case study with optional text and up to ten questions", () => {
    const values = {
      title: "Tata Nano",
      topic: "Strategy",
      summary: "Why it failed.",
      body: "",
      questions: "Why?\nWhat next?",
    };
    expect(caseStudyBody(caseStudySchema.parse(values))).toEqual({
      title: "Tata Nano",
      topic: "Strategy",
      summary: "Why it failed.",
      body: null,
      questions: ["Why?", "What next?"],
    });
    const eleven = Array.from({ length: 11 }, (_, i) => `Q${i}`).join("\n");
    expect(messages(caseStudySchema, { ...values, questions: eleven })).toEqual([
      "Keep it to 10 questions.",
    ]);
    expect(messages(caseStudySchema, { ...values, summary: "x".repeat(501) })).toEqual([
      "Keep the summary under 500 characters.",
    ]);
  });

  it("builds a presentation topic and a presentation", () => {
    const topic = {
      title: "UPI",
      category: "Fintech",
      brief: "Explain UPI.",
      points: "What\nWhy",
      suggested_minutes: "",
    };
    expect(presentationTopicBody(presentationTopicSchema.parse(topic))).toMatchObject({
      points: ["What", "Why"],
      suggested_minutes: null,
    });
    expect(messages(presentationTopicSchema, { ...topic, suggested_minutes: "0" })).toHaveLength(1);
    const deck = { title: "Pitch", what_works: "One idea a slide.", tips: "", slides_url: "" };
    expect(presentationBody(presentationSchema.parse(deck))).toEqual({
      title: "Pitch",
      what_works: "One idea a slide.",
      tips: [],
      slides_url: null,
    });
    expect(messages(presentationSchema, { ...deck, slides_url: "http://x.example" })).toEqual([
      "Enter a full link that starts with https://",
    ]);
  });

  it("refuses a file that is not a PDF, is empty or is too large before uploading", () => {
    expect(pdfProblem({ type: "application/pdf", size: 1000, name: "case.pdf" })).toBeNull();
    expect(pdfProblem({ type: "image/png", size: 1000, name: "case.png" })).toBe(
      "Choose a PDF file.",
    );
    expect(pdfProblem({ type: "application/pdf", size: 0, name: "case.pdf" })).toBe(
      "This file is empty.",
    );
    expect(
      pdfProblem({ type: "application/pdf", size: MBA_PDF_MAX_BYTES + 1, name: "a.pdf" }),
    ).toBe("This PDF is larger than 20 MB.");
  });
});

describe("who sees what", () => {
  it("shows the delete button to admins only", () => {
    const props = { name: "candid", what: "word", onDelete: async () => undefined };
    const { unmount } = render(<DeleteButton canDelete={false} {...props} />);
    expect(screen.queryByRole("button")).toBeNull();
    unmount();
    render(<DeleteButton canDelete {...props} />);
    expect(screen.getByRole("button", { name: "Delete candid" })).toBeTruthy();
  });

  it("gives trainers the weekly content screens but not movies", () => {
    const trainer = TRAINER_NAV.map((item) => item.href);
    const admin = ADMIN_NAV.map((item) => item.href);
    for (const href of [
      "/admin/notice-board",
      "/admin/practice",
      "/admin/gd-topics",
      "/admin/words",
      "/admin/mba",
    ]) {
      expect(trainer).toContain(href);
      expect(admin).toContain(href);
    }
    expect(admin).toContain("/admin/movies");
    expect(trainer).not.toContain("/admin/movies");
  });
});
