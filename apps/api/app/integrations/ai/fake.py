"""A provider that answers from a script, with no network.

Used by the tests, and by a local demo mode (`AI_PROVIDER=fake`) that lets the
screens be built and shown without a key. The registry refuses it in
production.

Scripting: `push(...)` queues what the next calls return. An item may be a
dict (returned as the reply), an exception (raised), or a function of the
call (its result is returned). With an empty queue the provider writes a
plausible reply for the requested shape, the same every time.
"""

from __future__ import annotations

from collections import deque
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from app.integrations.ai.base import Budget, Message

_DEMO_QUESTIONS = (
    "To begin, could you tell me a little about your studies and why this role interests you?",
    "What is one project or assignment you are proud of, and what was your part in it?",
    "Can you describe a time you worked in a team and what you learned from it?",
    "What would you do if you were given a task you did not know how to complete?",
    "Which of your strengths do you think will help you most in this job, and why?",
    "Where do you see yourself growing in the next two years?",
)


@dataclass(frozen=True)
class FakeCall:
    messages: list[Message]
    schema: dict[str, Any]
    max_output_tokens: int
    temperature: float

    @property
    def text(self) -> str:
        """Everything that would have been sent, as one string."""
        return "\n".join(m.content for m in self.messages)


Scripted = dict[str, Any] | Exception | Callable[[FakeCall], dict[str, Any]]


class FakeProvider:
    def __init__(
        self, name: str = "fake", model: str = "fake-1", budget: Budget | None = None
    ) -> None:
        self.name = name
        self.model = model
        self.budget = budget or Budget(requests_per_minute=1_000_000, requests_per_day=1_000_000)
        self.calls: list[FakeCall] = []
        self._script: deque[Scripted] = deque()

    def push(self, *items: Scripted) -> None:
        self._script.extend(items)

    def clear(self) -> None:
        self._script.clear()
        self.calls.clear()

    def clear_script(self) -> None:
        """Drop what is still queued, keeping the record of calls."""
        self._script.clear()

    async def aclose(self) -> None:
        return None

    async def complete(
        self,
        messages: list[Message],
        schema: dict[str, Any],
        max_output_tokens: int,
        temperature: float,
    ) -> dict[str, Any]:
        call = FakeCall(list(messages), schema, max_output_tokens, temperature)
        self.calls.append(call)
        if self._script:
            item = self._script.popleft()
            if isinstance(item, Exception):
                raise item
            if isinstance(item, dict):
                return item
            return item(call)
        return demo_reply(call)


def demo_reply(call: FakeCall) -> dict[str, Any]:
    """A fixed, valid reply for the shape that was asked for."""
    user_text = "\n".join(m.content for m in call.messages if m.role == "user")
    asked = user_text.count("Interviewer question ")
    reply: dict[str, Any] = _fill(call.schema, "", user_text)
    if "question" in reply and isinstance(reply["question"], str):
        reply["question"] = _DEMO_QUESTIONS[asked % len(_DEMO_QUESTIONS)]
    return reply


_DEMO_TEXT = {
    "comment": "You made a relevant point. Add one clear example to make it stronger.",
    "summary": "A good practice round. Keep your answers short and clear, and add examples.",
    "sample_answer": (
        "I am a recent graduate who enjoys solving problems. In my final-year project I "
        "worked in a team of four, and I was responsible for testing. That taught me to "
        "plan my work and to ask for help early."
    ),
    "corrected": "This is the corrected sentence.",
}


def _first_sentence(user_text: str) -> str:
    marker = "<candidate_speech>"
    if marker not in user_text:
        return "This is a sentence."
    speech = user_text.split(marker, 1)[1].split("</candidate_speech>", 1)[0].strip()
    return speech.split(".")[0].strip()[:200] or "This is a sentence."


def _student_sentence(user_text: str) -> str:
    """The first sentence of the student's text in a grounded prompt."""
    marker = "<student_text>"
    if marker not in user_text:
        return "Sample text."
    written = user_text.split(marker, 1)[1].split("</student_text>", 1)[0]
    written = written.split("Story:\n", 1)[-1].strip()
    return written.split(".")[0].strip()[:160] or "Sample text."


def _fill(schema: dict[str, Any], key: str, user_text: str) -> Any:
    kind = schema.get("type")
    value: Any
    if kind == "object":
        value = {
            name: _fill(sub, name, user_text) for name, sub in schema.get("properties", {}).items()
        }
    elif kind == "array" and (
        key == "corrections" or schema.get("items", {}).get("type") == "object"
    ):
        value = [_fill(schema.get("items", {}), key, user_text)]
    elif kind == "array":
        value = [f"Sample point {n} about your {key or 'answer'}." for n in (1, 2)]
    elif kind == "integer":
        value = 1 if key == "question_number" else 3
    elif kind == "boolean":
        value = True
    elif key == "original":
        value = _first_sentence(user_text)
    elif key == "quote":
        value = _student_sentence(user_text)
    elif key == "ref":
        value = "W1"
    else:
        value = _DEMO_TEXT.get(key, "Sample text.")
    return value
