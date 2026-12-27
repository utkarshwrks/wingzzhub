"""WINGZHub API application factory."""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from fastapi import APIRouter, FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.routing import APIRoute

from app.core import careers_worker, indexer, jobs_sync, outbox
from app.core.config import Settings, get_settings
from app.core.db import create_pool, keep_warm
from app.core.error_tracking import ErrorTrackingMiddleware, init_error_tracking
from app.core.errors import install_error_handlers
from app.core.logging import configure_logging
from app.core.media_tokens import MediaTokenSigner
from app.core.middleware import RequestMiddleware
from app.core.ratelimit import RateLimiter
from app.core.security import TokenVerifier
from app.integrations.ai.registry import get_embedder
from app.integrations.email import build_email_sender
from app.integrations.jobs import registry as job_sources
from app.integrations.storage import StaleUploadSweeper, build_storage
from app.integrations.supabase_admin import SupabaseAuthAdmin
from app.modules import (
    admin_ai,
    admin_audit,
    admin_content,
    admin_features,
    admin_fees,
    admin_library,
    admin_movies,
    admin_opportunities,
    admin_quizzes,
    admin_referrals,
    admin_reviews,
    admin_settings,
    admin_students,
    admin_team,
    ai_practice,
    cat_corner,
    catalog,
    companies,
    counselling,
    dashboard,
    devices,
    fees,
    fun_fact,
    gd,
    health,
    leaderboard,
    library,
    mba_corner,
    me,
    movies,
    notice_board,
    opportunities,
    practice,
    quizzes,
    referrals,
    reviews,
    staff_counselling,
    staff_gd_topics,
    staff_mba,
    staff_notice_board,
    staff_opportunities,
    staff_practice,
    staff_question_bank,
    staff_words,
    staff_writing,
    uploads,
    writing,
)

API_PREFIX = "/api/v1"


def _operation_id(route: APIRoute) -> str:
    return route.name


def _start_jobs_tasks(
    app: FastAPI, settings: Settings, adapters: list[Any]
) -> list[asyncio.Task[None]]:
    """Job sync and resume reading, with a key of their own. Nothing starts without it."""
    key = settings.jobs_worker_key.get_secret_value() if settings.jobs_worker_key else ""
    tasks: list[asyncio.Task[None]] = []
    if len(key) < 32:
        return tasks
    if settings.jobs_sync_interval_seconds > 0:
        tasks.append(
            asyncio.create_task(
                jobs_sync.run_loop(
                    app.state.pool, adapters, key, settings.jobs_sync_interval_seconds
                )
            )
        )
    if settings.careers_interval_seconds > 0:
        tasks.append(
            asyncio.create_task(
                careers_worker.run_loop(
                    app.state.pool, app.state.storage, key, settings.careers_interval_seconds
                )
            )
        )
    return tasks


async def _close_adapters(adapters: list[Any]) -> None:
    for adapter in adapters:
        with contextlib.suppress(Exception):
            await adapter.aclose()


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    configure_logging(settings.log_level)
    error_tracking_on = init_error_tracking(settings)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        app.state.pool = await create_pool(settings)
        if not hasattr(app.state, "auth_admin"):
            app.state.auth_admin = SupabaseAuthAdmin(settings)
        # Open a few connections and fetch the signing keys in the background:
        # the health check answers at once, and the first sign-in after a start
        # does not pay for either.
        warm_connections = min(settings.db_pool_warm, settings.db_pool_max)
        background: list[asyncio.Task[Any]] = [asyncio.create_task(app.state.verifier.warm())]
        if warm_connections > 0:
            background.append(
                asyncio.create_task(
                    keep_warm(
                        app.state.pool, warm_connections, settings.db_pool_warm_interval_seconds
                    )
                )
            )
        try:
            outbox_task: asyncio.Task[None] | None = None
            worker_key = (
                settings.outbox_worker_key.get_secret_value() if settings.outbox_worker_key else ""
            )
            if (
                app.state.email_sender is not None
                and len(worker_key) >= 32
                and settings.outbox_interval_seconds > 0
            ):
                outbox_task = asyncio.create_task(
                    outbox.run_loop(
                        app.state.pool,
                        app.state.email_sender,
                        worker_key,
                        settings.outbox_interval_seconds,
                    )
                )
            # The search index is worked the same way, with a key of its own.
            index_task: asyncio.Task[None] | None = None
            index_key = (
                settings.indexer_worker_key.get_secret_value()
                if settings.indexer_worker_key
                else ""
            )
            if len(index_key) >= 32 and settings.indexer_interval_seconds > 0:
                index_task = asyncio.create_task(
                    indexer.run_loop(
                        app.state.pool,
                        get_embedder(app.state),
                        index_key,
                        settings.indexer_interval_seconds,
                    )
                )
            job_adapters = job_sources.build(settings)
            app.state.job_adapters = job_adapters
            jobs_tasks = _start_jobs_tasks(app, settings, job_adapters)
            try:
                yield
            finally:
                await _close_adapters(job_adapters)
                for task in (outbox_task, index_task, *jobs_tasks):
                    if task is not None:
                        task.cancel()
                        with contextlib.suppress(asyncio.CancelledError):
                            await task
        finally:
            for task in background:
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await task
            if app.state.email_sender is not None:
                await app.state.email_sender.aclose()
            ai_chain = getattr(app.state, "ai_chain", None)
            if ai_chain is not None:
                await ai_chain.aclose()
            embedder = getattr(app.state, "embedder", None)
            if embedder is not None:
                await embedder.aclose()
            await app.state.auth_admin.aclose()
            await app.state.pool.close()

    docs_on = not settings.is_production
    app = FastAPI(
        title="WINGZHub API",
        version="0.1.0",
        lifespan=lifespan,
        # No interactive docs or schema in production.
        docs_url=f"{API_PREFIX}/docs" if docs_on else None,
        redoc_url=None,
        openapi_url=f"{API_PREFIX}/openapi.json" if docs_on else None,
        generate_unique_id_function=_operation_id,
    )

    app.state.settings = settings
    app.state.logger = logging.getLogger("wingz.app")
    app.state.verifier = TokenVerifier(settings)
    app.state.media_signer = MediaTokenSigner(settings.media_signing_key.get_secret_value())
    app.state.storage = build_storage(settings)
    app.state.email_sender = build_email_sender(settings)
    app.state.upload_sweeper = StaleUploadSweeper()
    app.state.ip_limiter = RateLimiter(settings.rate_limit_ip_per_minute)
    app.state.user_limiter = RateLimiter(settings.rate_limit_user_per_minute)
    app.state.sensitive_limiter = RateLimiter(settings.rate_limit_sensitive_per_minute)

    install_error_handlers(app)

    # The browser never calls this API directly in normal use (the web server
    # proxies), so CORS only needs our own origin.
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=False,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        allow_headers=["Authorization", "Content-Type", "Idempotency-Key", "X-Device-Id"],
        max_age=600,
    )
    app.add_middleware(RequestMiddleware, settings=settings, ip_limiter=app.state.ip_limiter)
    if error_tracking_on:
        app.add_middleware(ErrorTrackingMiddleware, traced=settings.sentry_traces_sample_rate > 0)

    v1 = APIRouter(prefix=API_PREFIX)
    for module in (
        health,
        me,
        dashboard,
        devices,
        catalog,
        uploads,
        quizzes,
        leaderboard,
        fees,
        reviews,
        library,
        admin_students,
        admin_team,
        admin_features,
        admin_content,
        admin_quizzes,
        admin_fees,
        admin_reviews,
        admin_library,
        referrals,
        admin_referrals,
        admin_audit,
        admin_settings,
        counselling,
        staff_counselling,
        companies,
        staff_question_bank,
        ai_practice,
        staff_gd_topics,
        staff_words,
        staff_practice,
        practice,
        notice_board,
        staff_notice_board,
        cat_corner,
        movies,
        admin_movies,
        mba_corner,
        staff_mba,
        fun_fact,
        admin_ai,
        writing,
        staff_writing,
        gd,
        opportunities,
        staff_opportunities,
        admin_opportunities,
    ):
        v1.include_router(module.router)
    app.include_router(v1)
    return app


def app_factory() -> FastAPI:  # used by: uvicorn app.main:app_factory --factory
    return create_app()
