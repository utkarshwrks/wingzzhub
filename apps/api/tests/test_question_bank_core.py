"""The import checks (pure functions), and the six real research files."""

from __future__ import annotations

import copy
import json
from typing import Any

import pytest

from app.core.question_bank import (
    QUESTION_KINDS,
    QUESTION_LABEL,
    check_document,
    check_documents,
    clean_https_url,
    correct_index_problem,
    count_rows,
    https_problem,
    lines_of,
    normalise_kind,
    question_key,
)
from tests.helpers_question_bank import content_paths, small_bank


def reasons(document: Any) -> list[tuple[str, int | None, str]]:
    return [(p.type, p.index, p.reason) for p in check_document("f.json", document).problems]


def test_the_label_never_says_official_without_not() -> None:
    assert "not official" in QUESTION_LABEL
    assert "candidates" in QUESTION_LABEL


@pytest.mark.parametrize(
    ("given", "expected"),
    [
        ("aptitude", "aptitude"),
        (" Aptitude ", "aptitude"),
        ("Quantitative Aptitude", "aptitude"),
        ("logical-reasoning", "reasoning"),
        ("HR", "hr"),
        ("Group Discussion", "group_discussion"),
        ("GD", "group_discussion"),
        ("group-discussion", "group_discussion"),
        ("programming", "coding"),
        ("official", None),
        ("", None),
        (None, None),
        (7, None),
    ],
)
def test_kinds_are_normalised_to_the_database_names(given: Any, expected: str | None) -> None:
    assert normalise_kind(given) == expected
    for kind in QUESTION_KINDS:
        assert normalise_kind(kind) == kind


@pytest.mark.parametrize(
    "url",
    [
        "http://example.com/read",
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "//example.com/read",
        "example.com/read",
        "https://",
        "https://localhost/x",
        "https://user:pw@example.com/",
        "https://user@example.com/",
        "ftp://example.com/file",
        "https://exa mple.com/",
        "https://example.com/a\nb",
        "https://example.com:port/",
        "https://example.com/" + "a" * 1000,
        "",
        "   ",
        None,
        17,
    ],
)
def test_sources_must_be_plain_https_links(url: Any) -> None:
    assert https_problem(url) is not None
    if isinstance(url, str):
        with pytest.raises(ValueError, match="https://"):
            clean_https_url(url)


def test_good_sources_pass_and_are_trimmed() -> None:
    assert https_problem("https://www.example.com/a?b=1#c") is None
    assert https_problem("HTTPS://Example.com") is None
    assert clean_https_url("  https://example.com/x ") == "https://example.com/x"


def test_question_key_ignores_case_and_spacing_but_not_the_company() -> None:
    assert question_key("tcs", "What  is\n2+2?") == question_key(" TCS ", " what is 2+2? ")
    assert question_key("tcs", "What is 2+2?") != question_key("wipro", "What is 2+2?")
    assert question_key(None, "What is 2+2?") != question_key("tcs", "What is 2+2?")


def test_correct_index_rules() -> None:
    assert correct_index_problem(None, None) is None
    assert correct_index_problem(["a", "b"], None) is None
    assert correct_index_problem(["a", "b"], 1) is None
    assert correct_index_problem(["a", "b"], 2) is not None
    assert correct_index_problem(None, 0) is not None


def test_a_good_file_passes_and_is_tidied() -> None:
    document = small_bank("t1")
    checked = check_document("acme.json", document)

    assert checked.problems == []
    assert (len(checked.companies), checked.round_count, len(checked.questions)) == (1, 2, 4)
    assert count_rows(document) == (1, 2, 4)
    company = checked.companies[0]
    # Not stored, so not sent: the app never claims a source is official.
    assert "source_is_official" not in company
    assert all("source_is_official" not in r for r in company["rounds"])
    assert company["tips"] == "Practise speed.\nRevise the basics."
    assert lines_of(company["tips"]) == ["Practise speed.", "Revise the basics."]
    # A round with no source of its own is left for the database to fill from its company.
    assert company["rounds"][1]["source_url"] is None
    assert company["rounds"][1]["sections"] == []
    hr = checked.questions[2]
    # Line breaks inside a prompt (pseudocode) are kept.
    assert hr["prompt"] == "Tell me about yourself.\nKeep it short. (t1)"
    assert (hr["options"], hr["correct_index"], hr["verified"]) == (None, None, False)
    assert checked.questions[3]["company_slug"] is None
    assert set(checked.payload()) == {"companies", "questions"}
    json.dumps(checked.payload())


def test_both_file_shapes_are_accepted_but_not_together() -> None:
    document = small_bank("t2")
    listed = {"companies": [document["company"]], "questions": document["questions"]}
    assert (
        check_document("f.json", listed).payload() == check_document("f.json", document).payload()
    )
    both = {**document, "companies": [document["company"]]}
    assert reasons(both) == [("file", None, "give either company or companies, not both")]
    assert reasons([document]) == [("file", None, "the file must be a JSON object")]
    assert reasons({**document, "extra": 1}) == [("file", None, "unknown field: extra")]
    assert reasons({"company": document["company"], "questions": {}}) == [
        ("file", None, "companies and questions must be lists")
    ]


def question_with(**changes: Any) -> dict[str, Any]:
    document = small_bank("t3")
    document["questions"] = [{**document["questions"][0], **changes}]
    return document


@pytest.mark.parametrize(
    ("changes", "reason"),
    [
        ({"source_url": None}, "source_url is required"),
        ({"source_url": ""}, "source_url is required"),
        (
            {"source_url": "http://example.com/x"},
            "source_url must be a link that starts with https",
        ),
        ({"source_url": "javascript:alert(1)"}, "source_url must be a link that starts with https"),
        ({"prompt": "  "}, "prompt is required"),
        ({"prompt": "x" * 6001}, "prompt must be 6000 characters or fewer"),
        ({"prompt": ["a list"]}, "prompt must be text"),
        ({"topic": ""}, "topic is required"),
        ({"kind": "official"}, "kind must be one of"),
        ({"kind": None}, "kind must be one of"),
        ({"difficulty": "extreme"}, "difficulty must be easy, medium or hard"),
        ({"year_reported": 1700}, "year_reported must be between 1990 and 2100"),
        ({"year_reported": "2024"}, "year_reported must be a whole number"),
        ({"year_reported": True}, "year_reported must be a whole number"),
        ({"options": ["only one"]}, "options must be 2 to 8 texts"),
        ({"options": ["a", 2]}, "each option must be text"),
        ({"options": ["a", ""]}, "each option must be text"),
        ({"options": "a,b"}, "options must be 2 to 8 texts"),
        ({"correct_index": 3}, "correct_index must be the position of one of the options"),
        ({"correct_index": -1}, "correct_index must be between 0 and 7"),
        ({"options": None}, "correct_index needs options"),
        ({"verified": "yes"}, "verified must be true or false"),
        ({"company_slug": "Not A Slug"}, "company_slug must be lower-case"),
        ({"company_slug": None}, "round_name needs a company_slug"),
        ({"official": True}, "unknown field: official"),
        ({"status": "approved"}, "unknown field: status"),
        ({"answer": "x" * 10001}, "answer must be 10000 characters or fewer"),
        ({"source_name": "x" * 201}, "source_name must be 200 characters or fewer"),
    ],
)
def test_a_bad_question_is_refused_with_its_number_and_the_reason(
    changes: dict[str, Any], reason: str
) -> None:
    checked = check_document("acme.json", question_with(**changes))

    assert checked.questions == []
    assert len(checked.problems) == 1
    problem = checked.problems[0]
    assert (problem.file, problem.type, problem.index) == ("acme.json", "question", 1)
    assert problem.reason.startswith(reason), problem.reason
    # The reason names the rule, never the content of the row.
    assert "200?" not in str(problem)
    assert str(problem).startswith("acme.json: question #1: ")


def test_a_bad_row_does_not_stop_the_rest_of_the_file() -> None:
    document = small_bank("t4")
    document["questions"][1]["source_url"] = "http://insecure.example.com"
    document["questions"].append(copy.deepcopy(document["questions"][0]))
    document["questions"][-1]["prompt"] = document["questions"][0]["prompt"].upper() + "  "

    checked = check_document("acme.json", document)

    assert len(checked.questions) == 3
    assert [(p.type, p.index) for p in checked.problems] == [("question", 2), ("question", 5)]
    assert "already in the import (acme.json question #1)" in checked.problems[1].reason


@pytest.mark.parametrize(
    ("changes", "reason"),
    [
        ({"slug": "Acme Corp"}, "slug must be lower-case"),
        ({"slug": ""}, "slug is required"),
        ({"name": ""}, "name is required"),
        ({"source_url": "http://example.com"}, "source_url must be a link"),
        ({"source_url": None}, "source_url is required"),
        ({"checked_on": None}, "checked_on is required"),
        ({"checked_on": "23/12/2026"}, "checked_on must be a date"),
        ({"about": "x" * 5001}, "about must be 5000 characters or fewer"),
        ({"tips": [1, 2]}, "tips must be text or a list of lines"),
        ({"rounds": "none"}, "rounds must be a list"),
        ({"is_official": True}, "unknown field: is_official"),
    ],
)
def test_a_bad_company_is_refused(changes: dict[str, Any], reason: str) -> None:
    document = small_bank("t5")
    document["company"].update(changes)
    document["questions"] = []

    checked = check_document("acme.json", document)

    assert checked.companies == []
    assert [(p.type, p.index) for p in checked.problems] == [("company", 1)]
    assert checked.problems[0].reason.startswith(reason), checked.problems[0].reason


@pytest.mark.parametrize(
    ("changes", "reason"),
    [
        ({"name": ""}, "name is required"),
        ({"name": "ONLINE TEST"}, "another round of this company has the same name"),
        ({"position": 0}, "position must be between 1 and 50"),
        ({"duration_minutes": 0}, "duration_minutes must be between 1 and 1440"),
        ({"duration_minutes": 1.5}, "duration_minutes must be a whole number"),
        ({"sections": [{"questions": 3}]}, "section 1 needs a name"),
        ({"sections": [{"name": "A", "marks": 3}]}, "section 1 has an unknown field: marks"),
        ({"sections": [{"name": "A", "minutes": -1}]}, "section 1: minutes must be between"),
        ({"sections": {"name": "A"}}, "sections must be a list"),
        ({"source_url": "http://example.com"}, "source_url must be a link"),
        ({"checked_on": "soon"}, "checked_on must be a date"),
    ],
)
def test_a_bad_round_is_refused_and_the_company_still_loads(
    changes: dict[str, Any], reason: str
) -> None:
    document = small_bank("t6")
    document["company"]["rounds"][1].update(changes)

    checked = check_document("acme.json", document)

    assert len(checked.companies) == 1 and checked.round_count == 1
    assert [(p.type, p.index) for p in checked.problems] == [("round", 2)]
    assert checked.problems[0].reason.startswith(f"company #1: {reason}"), checked.problems
    assert len(checked.questions) == 4


def test_nul_characters_and_repeats_across_files_are_refused() -> None:
    document = small_bank("t7")
    document["questions"][0]["working"] = "a\x00b"
    assert reasons(document) == [("file", None, "text must not contain the NUL character")]

    first, second = small_bank("t8"), small_bank("t8")
    checked = check_documents([("a.json", first), ("b.json", second)])
    assert (len(checked.companies), len(checked.questions)) == (1, 4)
    assert {(p.file, p.type) for p in checked.problems} == {
        ("b.json", "company"),
        ("b.json", "question"),
    }
    assert len(checked.problems) == 5
    assert "already used by a company in a.json" in checked.problems[0].reason


def test_too_many_rows_for_one_import_is_reported() -> None:
    base = small_bank("t9")["questions"][3]
    many = [{**base, "prompt": f"Question number {n}?"} for n in range(5001)]

    checked = check_document("big.json", {"questions": many})

    assert [(p.file, p.type, p.index) for p in checked.problems] == [("all files", "file", None)]


# --- The six real files ---------------------------------------------------------

EXPECTED = {
    "accenture.json": (4, 34),
    "capgemini.json": (4, 24),
    "cognizant.json": (3, 31),
    "infosys.json": (3, 35),
    "tcs.json": (3, 39),
    "wipro.json": (3, 36),
}


def test_all_six_real_files_pass_the_checks_cleanly() -> None:
    documents = [(p.name, json.loads(p.read_text())) for p in content_paths()]

    for name, document in documents:
        checked = check_document(name, document)
        assert [str(p) for p in checked.problems] == [], name
        rounds, questions = EXPECTED[name]
        assert (len(checked.companies), checked.round_count, len(checked.questions)) == (
            1,
            rounds,
            questions,
        ), name
        assert count_rows(document) == (1, rounds, questions)

    merged = check_documents(documents)
    assert [str(p) for p in merged.problems] == []
    assert (len(merged.companies), merged.round_count, len(merged.questions)) == (6, 20, 199)


def test_real_questions_are_sourced_and_fit_their_company() -> None:
    documents = [(p.name, json.loads(p.read_text())) for p in content_paths()]
    merged = check_documents(documents)
    rounds = {c["slug"]: {r["name"].lower() for r in c["rounds"]} for c in merged.companies}

    for question in merged.questions:
        assert question["source_url"].startswith("https://")
        assert question["source_name"], "every question says what kind of source it has"
        assert question["company_slug"] in rounds
        # Every round a question names is a round of its company.
        assert question["round_name"].lower() in rounds[question["company_slug"]]
        assert question["kind"] in QUESTION_KINDS
        if question["options"] is None:
            assert question["correct_index"] is None
        else:
            assert 0 <= question["correct_index"] < len(question["options"])
        # A multiple-choice question always comes with a worked answer.
        assert question["answer"]
    for name, document in documents:
        text = json.dumps(document)
        assert '"official": true' not in text.replace("source_is_official", "x"), name
