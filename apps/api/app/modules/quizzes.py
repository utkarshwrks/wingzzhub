"""Quiz questions (read-only in this phase).

Starting, timing and scoring arrive with the quiz feature. This route exists
now to fix the rule that answer keys never reach a student: questions and
keys are separate tables, and this query cannot select a key.
"""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Request

from app.auth.context import CtxDep, FeatureDep, log_denied
from app.core.errors import error_responses, forbidden, not_found
from app.core.schemas import ResponseModel

router = APIRouter(prefix="/quizzes", tags=["quizzes"])


class QuizQuestion(ResponseModel):
    id: UUID
    position: int
    prompt: str
    options: list[str]


@router.get(
    "/{quiz_id}/questions",
    response_model=list[QuizQuestion],
    responses=error_responses(401, 403, 404, 422),
    summary="Questions of an open quiz, without answers",
    dependencies=[FeatureDep("quiz")],
)
async def list_questions(quiz_id: UUID, request: Request, ctx: CtxDep) -> list[QuizQuestion]:
    if await ctx.db.fetchval("select app.quiz_course_id($1)", quiz_id) is None:
        raise not_found("Quiz not found.")
    if not await ctx.db.fetchval("select app.quiz_open_for_caller($1)", quiz_id):
        log_denied(request, "quiz_not_open", ctx.principal.user_id)
        raise forbidden("quiz_not_available", "This quiz is not open to you.")
    rows = await ctx.db.fetch(
        """
        select id, position, prompt, options
        from app.quiz_questions
        where quiz_id = $1
        order by position
        """,
        quiz_id,
    )
    return [QuizQuestion(**dict(r)) for r in rows]
