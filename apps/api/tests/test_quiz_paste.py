"""The bulk-paste parser and the CSV cell guard: pure functions, no database."""

from __future__ import annotations

import csv
import io

import pytest

from app.modules.admin_quizzes import PasteError, csv_cell, parse_quiz_paste, to_csv

GOOD = """Q: Pick the correct sentence.
A) She go.
B) She goes.
C) She going.
D) She gone.
Answer: B

Q: Which word is a noun?
A) Run
B) Quickly
C) Table
D) Blue
Answer: C
Explanation: A table is a thing.
"""


def messages(errors: list[PasteError]) -> list[tuple[int | None, int, str]]:
    return [(e.question, e.line, e.message) for e in errors]


def test_two_plain_questions() -> None:
    questions, errors = parse_quiz_paste(GOOD)

    assert errors == []
    assert [q.number for q in questions] == [1, 2]
    assert questions[0].prompt == "Pick the correct sentence."
    assert questions[0].options == ["She go.", "She goes.", "She going.", "She gone."]
    assert questions[0].correct_index == 1
    assert questions[0].explanation is None
    assert questions[0].line == 1
    assert questions[1].correct_index == 2
    assert questions[1].explanation == "A table is a thing."
    assert questions[1].line == 8


def test_windows_line_endings_tabs_and_odd_whitespace() -> None:
    text = (
        "\ufeff  Q:   Pick one.  \r\n"
        "\tA)   First  \r\n"
        "B)Second\r\n"
        "   C )  Third\r\n"
        "\r\n"
        "  Answer :   c  \r\n"
        "\r\n\r\n\r\n"
        "Q:\u00a0Another?\r\n"
        "A) Yes\r\n"
        "B) No\r\n"
        "Answer: A\r\n"
    )
    questions, errors = parse_quiz_paste(text)

    assert errors == []
    assert len(questions) == 2
    assert questions[0].prompt == "Pick one."
    assert questions[0].options == ["First", "Second", "Third"]
    assert questions[0].correct_index == 2
    assert questions[1].prompt == "Another?"


def test_old_mac_line_endings() -> None:
    questions, errors = parse_quiz_paste("Q: One?\rA) Yes\rB) No\rAnswer: B\r")
    assert errors == []
    assert questions[0].correct_index == 1


def test_lowercase_letters_and_keyword_variants() -> None:
    text = """q1. first?
a. one
b. two
ans: b

Question 2) second?
(a) one
(b) two
(c) three
ANSWER - (C)

Q 3: third?
A: one
B: two
Correct answer: a) one
explanation: because.
"""
    questions, errors = parse_quiz_paste(text)

    assert errors == []
    assert [q.correct_index for q in questions] == [1, 2, 0]
    assert questions[1].options == ["one", "two", "three"]
    assert questions[2].explanation == "because."


@pytest.mark.parametrize("count", [2, 3, 4, 5, 6])
def test_two_to_six_options_are_accepted(count: int) -> None:
    letters = "ABCDEF"[:count]
    text = "Q: How many?\n" + "".join(f"{c}) option {c}\n" for c in letters)
    text += f"Answer: {letters[-1]}\n"

    questions, errors = parse_quiz_paste(text)

    assert errors == []
    assert len(questions[0].options) == count
    assert questions[0].correct_index == count - 1


def test_one_option_and_seven_options_are_refused() -> None:
    one = parse_quiz_paste("Q: Only one?\nA) Yes\nAnswer: A\n")
    assert one[0] == []
    assert messages(one[1]) == [(1, 1, "at least 2 options are needed (found 1)")]

    seven = "Q: Too many?\n" + "".join(f"{c}) x{c}\n" for c in "ABCDEFG") + "Answer: A\n"
    questions, errors = parse_quiz_paste(seven)
    assert questions == []
    assert messages(errors) == [(1, 8, "at most 6 options are allowed")]


def test_missing_answer_names_the_question() -> None:
    text = GOOD + "\nQ: No answer here?\nA) Yes\nB) No\n"
    questions, errors = parse_quiz_paste(text)

    assert [q.number for q in questions] == [1, 2]
    assert messages(errors) == [(3, 16, "the 'Answer:' line is missing")]


def test_answer_letter_out_of_range() -> None:
    text = "Q: Range?\nA) one\nB) two\nC) three\nAnswer: E\n"
    questions, errors = parse_quiz_paste(text)

    assert questions == []
    assert messages(errors) == [(1, 5, "answer 'E' is not one of the options (A to C)")]


@pytest.mark.parametrize("answer", ["", "2", "B and C", "AB", "?", "None of these"])
def test_answer_must_be_one_letter(answer: str) -> None:
    questions, errors = parse_quiz_paste(f"Q: Pick?\nA) one\nB) two\nAnswer: {answer}\n")

    assert questions == []
    assert len(errors) == 1
    assert errors[0].question == 1 and errors[0].line == 4
    assert "answer" in errors[0].message


def test_two_answer_lines_are_refused() -> None:
    _, errors = parse_quiz_paste("Q: Pick?\nA) one\nB) two\nAnswer: A\nAnswer: B\n")
    assert messages(errors) == [(1, 5, "there is more than one 'Answer:' line")]


def test_options_out_of_order_or_repeated() -> None:
    _, skipped = parse_quiz_paste("Q: Pick?\nA) one\nC) three\nAnswer: A\n")
    assert messages(skipped) == [
        (
            1,
            3,
            "options must be lettered A, B, C and so on in order (found 'C' where 'B' was expected)",
        )
    ]
    _, repeated = parse_quiz_paste("Q: Pick?\nA) one\nA) again\nAnswer: A\n")
    assert repeated[0].line == 3
    assert "found 'A' where 'B' was expected" in repeated[0].message


def test_empty_prompt_and_empty_option() -> None:
    _, errors = parse_quiz_paste("Q:\nA) one\nB)\nAnswer: A\n")
    assert messages(errors) == [
        (1, 1, "the question text after 'Q:' is empty"),
        (1, 3, "option B is empty"),
    ]


def test_block_without_q_is_reported_once_with_its_number() -> None:
    text = GOOD + "\nWhat about this one?\nA) Yes\nB) No\nAnswer: A\n\n" + GOOD
    questions, errors = parse_quiz_paste(text)

    assert [q.number for q in questions] == [1, 2, 4, 5]
    assert messages(errors) == [(3, 16, "a question must start with 'Q:'")]


def test_text_before_the_first_question() -> None:
    questions, errors = parse_quiz_paste("Week 3 quiz\n\n" + GOOD)
    assert messages(errors) == [(1, 1, "a question must start with 'Q:'")]
    assert [q.number for q in questions] == [2, 3]


def test_nothing_to_parse() -> None:
    for text in ("", "   \n\n  \r\n", "\ufeff"):
        questions, errors = parse_quiz_paste(text)
        assert questions == []
        assert messages(errors) == [(None, 1, "no questions found; each question starts with 'Q:'")]


def test_continuation_lines_and_multi_line_explanation() -> None:
    text = """Q: Read the sentence:
"He don't like tea."
What is wrong?
A) The verb
does not agree
B) Nothing
Answer: A
Explanation: 'He' takes 'doesn't'.
e.g. He doesn't like tea.
"""
    questions, errors = parse_quiz_paste(text)

    assert errors == []
    assert questions[0].prompt == 'Read the sentence:\n"He don\'t like tea."\nWhat is wrong?'
    assert questions[0].options == ["The verb does not agree", "Nothing"]
    assert questions[0].explanation == "'He' takes 'doesn't'.\ne.g. He doesn't like tea."


def test_blank_lines_inside_a_question_and_missing_blank_between_questions() -> None:
    text = "Q: One?\n\nA) Yes\n\nB) No\n\nAnswer: A\n\nExplanation: sure\nQ: Two?\nA) Yes\nB) No\nAnswer: B\n"
    questions, errors = parse_quiz_paste(text)

    assert errors == []
    assert [q.correct_index for q in questions] == [0, 1]
    assert questions[0].explanation == "sure"


def test_stray_text_and_options_after_the_answer() -> None:
    _, stray = parse_quiz_paste("Q: One?\nA) Yes\nB) No\nAnswer: A\nsome note\n")
    assert messages(stray) == [(1, 5, "unexpected text after the 'Answer:' line")]

    _, late = parse_quiz_paste("Q: One?\nA) Yes\nAnswer: A\nB) No\n")
    assert (1, 4, "options must come before the 'Answer:' line") in messages(late)


def test_length_limits() -> None:
    long_prompt = "Q: " + "x" * 2001 + "\nA) a\nB) b\nAnswer: A\n"
    assert (
        parse_quiz_paste(long_prompt)[1][0].message == "the question is longer than 2000 characters"
    )

    long_option = "Q: ok\nA) " + "y" * 501 + "\nB) b\nAnswer: A\n"
    assert parse_quiz_paste(long_option)[1][0].message == "option A is longer than 500 characters"

    long_explanation = "Q: ok\nA) a\nB) b\nAnswer: A\nExplanation: " + "z" * 2001 + "\n"
    assert (
        parse_quiz_paste(long_explanation)[1][0].message
        == "the explanation is longer than 2000 characters"
    )

    ok, errors = parse_quiz_paste("Q: " + "x" * 2000 + "\nA) " + "y" * 500 + "\nB) b\nAnswer: A\n")
    assert errors == [] and len(ok) == 1


def test_at_most_200_questions() -> None:
    one = "Q: Again?\nA) Yes\nB) No\nAnswer: A\n\n"
    ok, errors = parse_quiz_paste(one * 200)
    assert errors == [] and len(ok) == 200

    _, errors = parse_quiz_paste(one * 201)
    assert messages(errors) == [
        (None, 1001, "at most 200 questions can be pasted at once (found 201)")
    ]


def test_several_bad_questions_are_all_reported_in_order() -> None:
    text = (
        "Q: One?\nA) Yes\nAnswer: A\n\n"
        "Q: Two?\nA) Yes\nB) No\nAnswer: B\n\n"
        "Q: Three?\nA) Yes\nB) No\nAnswer: D\n\n"
        "Q: Four?\nA) Yes\nB) No\n"
    )
    questions, errors = parse_quiz_paste(text)

    assert [q.number for q in questions] == [2]
    assert [(e.question, e.line) for e in errors] == [(1, 1), (3, 13), (4, 15)]


def test_parser_never_raises_on_hostile_input() -> None:
    for text in (
        "Q: " * 5000,
        "A) \n" * 5000,
        "Answer: " * 100,
        "Q:\x00\x01\nA)\x00\nB) b\nAnswer: A",
        "Q: 🙂 हिंदी?\nA) हाँ\nB) नहीं\nAnswer: A",
        "(((((" * 1000,
    ):
        parse_quiz_paste(text)
    hindi, errors = parse_quiz_paste("Q: 🙂 हिंदी?\nA) हाँ\nB) नहीं\nAnswer: A")
    assert errors == [] and hindi[0].options == ["हाँ", "नहीं"]


# --- CSV ---------------------------------------------------------------------


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("=1+1", "'=1+1"),
        ('=HYPERLINK("http://evil.test","click")', '\'=HYPERLINK("http://evil.test","click")'),
        ("+919999999999", "'+919999999999"),
        ("-2+3", "'-2+3"),
        ("@SUM(A1:A9)", "'@SUM(A1:A9)"),
        ("\t=1+1", "'\t=1+1"),
        ("\r=1+1", "'\r=1+1"),
        ("Asha Verma", "Asha Verma"),
        ("a=b", "a=b"),
        ("", ""),
        (None, ""),
        (7, "7"),
        (0, "0"),
    ],
)
def test_csv_cell_neutralises_formulas(value: object, expected: str) -> None:
    assert csv_cell(value) == expected


def test_csv_is_quoted_so_commas_quotes_and_newlines_stay_in_their_cell() -> None:
    text = to_csv(
        ["Name", "Score"],
        [['Rao, "Raj"', 3], ["=cmd|' /C calc'!A0", None], ["two\nlines", 0]],
    )

    assert text.startswith("\ufeff")
    rows = list(csv.reader(io.StringIO(text.removeprefix("\ufeff"))))
    assert rows == [
        ["Name", "Score"],
        ['Rao, "Raj"', "3"],
        ["'=cmd|' /C calc'!A0", ""],
        ["two\nlines", "0"],
    ]
    assert '"Rao, ""Raj"""' in text
