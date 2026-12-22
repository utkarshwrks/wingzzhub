import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { BulkPaste, PastePreview, problemsFromError } from "@/features/admin/quizzes/bulk-paste";
import type { PasteResult, Question } from "@/features/admin/quizzes/data";
import {
  correctAfterMove,
  correctAfterRemove,
  questionBody,
  questionSchema,
} from "@/features/admin/quizzes/question-form";
import { QuestionCard, keyChanged } from "@/features/admin/quizzes/questions-tab";
import { ApiError } from "@/lib/api/errors";

const good: PasteResult = {
  dry_run: true,
  valid: true,
  saved: 0,
  errors: [],
  questions: [
    {
      number: 1,
      line: 1,
      prompt: "Pick the correct sentence.",
      options: ["She go.", "She goes.", "She going."],
      correct_index: 1,
      explanation: "With she the verb takes -s.",
    },
    {
      number: 2,
      line: 8,
      prompt: "Which word is a noun?",
      options: ["Quickly", "Teacher"],
      correct_index: 1,
      explanation: null,
    },
  ],
};

const bad: PasteResult = {
  dry_run: true,
  valid: false,
  saved: 0,
  questions: [good.questions[0]!],
  errors: [
    { question: 2, line: 12, message: "the answer 'E' is not one of the options" },
    { question: null, line: 20, message: "text after the last question could not be read" },
  ],
};

function setup(check = vi.fn(async () => good), save = vi.fn(async () => ({ ...good, saved: 2 }))) {
  const onSaved = vi.fn();
  render(<BulkPaste existingCount={5} check={check} save={save} onSaved={onSaved} />);
  const text = screen.getByLabelText("Questions as text");
  const type = (value: string) => fireEvent.change(text, { target: { value } });
  return {
    check,
    save,
    onSaved,
    type,
    checkButton: () => screen.getByRole("button", { name: "Check" }),
    saveButton: () => screen.getByRole("button", { name: /Save all|Replace with these/ }),
  };
}

describe("BulkPaste", () => {
  it("shows the format with an example, and cannot check or save an empty box", () => {
    const { checkButton, saveButton } = setup();
    expect(screen.getByText(/Answer: B/)).toBeInTheDocument();
    expect(checkButton()).toBeDisabled();
    expect(saveButton()).toBeDisabled();
  });

  it("checks with a dry run, previews the questions and then allows saving", async () => {
    const { check, save, type, checkButton, saveButton } = setup();
    type("Q: Pick the correct sentence.");
    expect(saveButton()).toBeDisabled();
    fireEvent.click(checkButton());

    expect(await screen.findByText("2 questions ready to save")).toBeInTheDocument();
    expect(check).toHaveBeenCalledWith("Q: Pick the correct sentence.");
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByText(/B\) She goes\./)).toHaveTextContent("(correct)");
    expect(screen.getByText("Starts at line 8")).toBeInTheDocument();
    expect(saveButton()).toBeEnabled();
  });

  it("lists every problem with its line and question, and keeps saving disabled", async () => {
    const { type, checkButton, saveButton } = setup(vi.fn(async () => bad));
    type("Q: broken");
    fireEvent.click(checkButton());

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("2 problems to fix before saving");
    const problems = within(alert).getAllByRole("listitem");
    expect(problems[0]).toHaveTextContent(
      "Line 12, question 2: the answer 'E' is not one of the options",
    );
    expect(problems[1]).toHaveTextContent("Line 20: text after the last question");
    // The questions that could be read are still previewed.
    expect(screen.getByText(/Preview: 1 question read/)).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
    expect(screen.getByText("Fix the problems, then check again.")).toBeInTheDocument();
  });

  it("needs a new check after the text changes", async () => {
    const { type, checkButton, saveButton } = setup();
    type("Q: one");
    fireEvent.click(checkButton());
    await waitFor(() => expect(saveButton()).toBeEnabled());

    type("Q: one, edited");
    expect(saveButton()).toBeDisabled();
    expect(screen.getByText(/The text changed since the last check/)).toBeInTheDocument();
    expect(screen.queryByText("2 questions ready to save")).not.toBeInTheDocument();
  });

  it("saves the checked text, appending by default, and clears the box", async () => {
    const { save, onSaved, type, checkButton, saveButton } = setup();
    type("Q: one");
    fireEvent.click(checkButton());
    await waitFor(() => expect(saveButton()).toBeEnabled());
    fireEvent.click(saveButton());

    expect(await screen.findByText("2 questions saved")).toBeInTheDocument();
    expect(save).toHaveBeenCalledWith("Q: one", false);
    expect(onSaved).toHaveBeenCalled();
    expect(screen.getByLabelText("Questions as text")).toHaveValue("");
    expect(saveButton()).toBeDisabled();
  });

  it("explains a refused replace and saves nothing", async () => {
    const save = vi.fn(async () => {
      throw new ApiError(409, { code: "quiz_has_attempts", message: "Has attempts." });
    });
    const { type, checkButton, saveButton } = setup(undefined, save);
    type("Q: one");
    fireEvent.click(screen.getByRole("radio", { name: /Replace: delete the 5 questions/ }));
    fireEvent.click(checkButton());
    await waitFor(() => expect(saveButton()).toBeEnabled());
    expect(saveButton()).toHaveTextContent("Replace with these");
    fireEvent.click(saveButton());

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /has been started, so its questions cannot be replaced. Nothing was saved/,
    );
    expect(save).toHaveBeenCalledWith("Q: one", true);
    expect(screen.getByLabelText("Questions as text")).toHaveValue("Q: one");
  });

  it("shows the details of a save the server refused as invalid", async () => {
    const save = vi.fn(async () => {
      throw new ApiError(422, {
        code: "quiz_paste_invalid",
        message: "Some questions are not valid.",
        details: [{ field: "questions.3", message: "Line 14: an option is empty" }],
      });
    });
    const { type, checkButton, saveButton } = setup(undefined, save);
    type("Q: one");
    fireEvent.click(checkButton());
    await waitFor(() => expect(saveButton()).toBeEnabled());
    fireEvent.click(saveButton());

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("The text has problems, so nothing was saved.");
    expect(alert).toHaveTextContent("Line 14, question 3: an option is empty");
  });

  it("reads problems out of an API error", () => {
    const error = new ApiError(422, {
      code: "quiz_paste_invalid",
      message: "x",
      details: [
        { field: "questions.2", message: "Line 9: no answer line" },
        { field: "text", message: "no questions found" },
      ],
    });
    expect(problemsFromError(error)).toEqual([
      { question: 2, line: 9, message: "no answer line" },
      { question: null, line: null, message: "no questions found" },
    ]);
    expect(problemsFromError(new Error("x"))).toEqual([]);
  });

  it("renders pasted text as text, never as markup", () => {
    const result: PasteResult = {
      ...good,
      questions: [{ ...good.questions[0]!, prompt: '<img src=x onerror="alert(1)">' }],
    };
    const { container } = render(<PastePreview result={result} />);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText(/<img src=x/)).toBeInTheDocument();
  });
});

describe("questions", () => {
  const question: Question = {
    id: "q1",
    position: 3,
    prompt: "Pick the correct sentence.",
    options: ["She go.", "She goes.", "She going."],
    correct_index: 1,
    explanation: "With she the verb takes -s.",
  };

  it("shows the answer key on the card", () => {
    render(<QuestionCard question={question} />);
    const correct = screen.getByText("She goes.").closest("li");
    expect(correct).toHaveTextContent("Correct");
    expect(screen.getByText("She go.").closest("li")).not.toHaveTextContent("Correct");
    expect(screen.getByText(/Explanation: With she/)).toBeInTheDocument();
  });

  it("flags a question that has no key", () => {
    render(<QuestionCard question={{ ...question, correct_index: null }} />);
    expect(screen.getByText(/has no answer key/)).toBeInTheDocument();
  });

  it("validates 2 to 6 filled options and a chosen answer", () => {
    const base = {
      prompt: "Pick one",
      options: [{ text: "A" }, { text: "B" }],
      correct: 0,
      explanation: "",
    };
    const messages = (input: object) =>
      questionSchema.safeParse(input).error?.issues.map((issue) => issue.message) ?? [];
    expect(messages(base)).toEqual([]);
    expect(messages({ ...base, correct: -1 })).toEqual(["Choose which option is correct."]);
    expect(messages({ ...base, correct: 2 })).toEqual(["Choose which option is correct."]);
    expect(messages({ ...base, options: [{ text: "A" }] })).toContain(
      "A question needs at least 2 options.",
    );
    expect(
      messages({ ...base, options: Array.from({ length: 7 }, () => ({ text: "x" })) }),
    ).toContain("A question can have at most 6 options.");
    expect(messages({ ...base, options: [{ text: "A" }, { text: "  " }] })).toContain(
      "Enter this option, or remove it.",
    );
    expect(messages({ ...base, prompt: "" })).toContain("Enter the question.");
  });

  it("builds the request body", () => {
    expect(
      questionBody({
        prompt: "Pick one",
        options: [{ text: "A" }, { text: "B" }],
        correct: 1,
        explanation: "",
      }),
    ).toEqual({ prompt: "Pick one", options: ["A", "B"], correct_index: 1, explanation: null });
  });

  it("keeps the correct answer on the same option when options move or go", () => {
    expect(correctAfterMove(1, 1, 0)).toBe(0);
    expect(correctAfterMove(1, 0, 1)).toBe(0);
    expect(correctAfterMove(1, 2, 1)).toBe(2);
    expect(correctAfterMove(1, 2, 3)).toBe(1);
    expect(correctAfterRemove(2, 0)).toBe(1);
    expect(correctAfterRemove(2, 3)).toBe(2);
    expect(correctAfterRemove(2, 2)).toBe(-1);
  });

  it("knows when an edit changes the key, so a rescore is needed", () => {
    const body = {
      prompt: "Reworded",
      options: [...question.options],
      correct_index: 1,
      explanation: null,
    };
    expect(keyChanged(question, body)).toBe(false);
    expect(keyChanged(question, { ...body, correct_index: 2 })).toBe(true);
    expect(keyChanged(question, { ...body, options: ["She goes.", "She go.", "She going."] })).toBe(
      true,
    );
    expect(keyChanged(question, { ...body, options: body.options.slice(0, 2) })).toBe(true);
  });
});
