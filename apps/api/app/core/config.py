"""Validated environment configuration. The API refuses to start if it is wrong."""

from __future__ import annotations

from functools import lru_cache
from typing import Literal, Self

from pydantic import Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

Environment = Literal["development", "test", "production"]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore", case_sensitive=False)

    environment: Environment = "development"
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR"] = "INFO"

    # Postgres, connecting as the least-privilege role wingz_api.
    database_url: SecretStr
    db_pool_min: int = Field(default=1, ge=0, le=20)
    db_pool_max: int = Field(default=10, ge=1, le=50)
    # A request that cannot get a connection in this time is told to retry.
    db_acquire_timeout_seconds: float = Field(default=5.0, gt=0, le=60)
    # Prepared statements kept per connection; each saves one round trip per
    # query. Unset: 200, or 0 when DATABASE_URL is Supabase's transaction pooler
    # (port 6543), which cannot keep them. Set it only to override that.
    db_statement_cache_size: int | None = Field(default=None, ge=0, le=1000)
    # Connections kept open and in use, so a page that asks for several things
    # at once does not wait for new ones. 0 turns it off. Never above DB_POOL_MAX.
    db_pool_warm: int = Field(default=3, ge=0, le=20)
    db_pool_warm_interval_seconds: float = Field(default=120.0, ge=5, le=280)

    # Supabase Auth.
    supabase_url: str = Field(pattern=r"^https?://[^\s/]+$")
    supabase_secret_key: SecretStr
    # Only for projects still on the legacy shared JWT secret. Leave empty to
    # verify tokens against the project's public signing keys (JWKS).
    supabase_jwt_secret: SecretStr | None = None
    supabase_jwt_audience: str = "authenticated"
    # Project ref of the live Supabase project. If set, the API refuses to start
    # against it unless ENVIRONMENT=production.
    production_supabase_ref: str | None = None

    # Comma-separated list of browser origins allowed by CORS.
    web_origins: str = "http://localhost:3000"
    # Shared with the web server. Forwarded client IPs are trusted only when a
    # request carries this secret.
    proxy_shared_secret: SecretStr | None = None

    # Media links.
    media_signing_key: SecretStr = Field(min_length=32)
    media_token_ttl_seconds: int = Field(default=300, ge=30, le=900)
    storage_url_ttl_seconds: int = Field(default=60, ge=15, le=600)

    # Cloudflare R2 (optional until files are uploaded).
    r2_account_id: str | None = None
    r2_access_key_id: SecretStr | None = None
    r2_secret_access_key: SecretStr | None = None
    r2_bucket: str | None = None
    # Only for a local S3-compatible server in development. Leave unset for R2.
    r2_endpoint_url: str | None = None

    # Email (optional). Resend is used when its key and EMAIL_FROM are set,
    # otherwise SMTP when SMTP_HOST and a From address are set, otherwise
    # nothing is sent and mail waits in the outbox.
    resend_api_key: SecretStr | None = None
    email_from: str | None = None
    smtp_host: str | None = None
    smtp_port: int = Field(default=587, ge=1, le=65535)
    smtp_username: str | None = None
    smtp_password: SecretStr | None = None
    smtp_from: str | None = None
    smtp_starttls: bool = True
    # Lets the background sender claim mail without a signed-in user. Its hash
    # must also be stored in app.service_keys (see the deployment guide).
    outbox_worker_key: SecretStr | None = None
    outbox_interval_seconds: int = Field(default=60, ge=0, le=3600)

    # AI practice (optional). With no key the feature shows as "Coming soon".
    # Groq's free plan is the default; Gemini's free tier trains on what it is
    # sent, so it stays off unless switched on deliberately (decision 32).
    groq_api_key: SecretStr | None = None
    gemini_api_key: SecretStr | None = None
    gemini_enabled: bool = False
    ai_provider: Literal["auto", "fake"] = "auto"
    # Search over the academy's own content for the AI reviews. Off by default:
    # search then matches words only. "gemini" uses GEMINI_API_KEY for
    # embeddings alone and does not switch Gemini on for text (decision 37).
    embedding_provider: Literal["off", "gemini", "fake"] = "off"
    embedding_model: str = "gemini-embedding-001"
    embedding_dimension: int = 768
    # Raise this number to re-embed everything with the same model.
    embedding_version: int = Field(default=1, ge=1, le=100000)
    embedding_requests_per_minute: int = Field(default=60, ge=1)
    embedding_timeout_seconds: float = Field(default=10.0, gt=0, le=60)
    # Search results less alike than this (cosine similarity) are dropped.
    retrieval_min_similarity: float = Field(default=0.3, ge=0, le=1)
    # Lets the background indexer work without a signed-in user. Its hash
    # must also be stored in app.service_keys under the name 'indexer'.
    indexer_worker_key: SecretStr | None = None
    indexer_interval_seconds: int = Field(default=60, ge=0, le=3600)

    # Internships and jobs. The sync and the resume reader prove themselves to
    # the database with JOBS_WORKER_KEY (its hash is in app.service_keys under
    # the name "jobs"). Without it both are worked by hand: an admin presses
    # "Sync now", and students paste their resume or fill in the form.
    # HIMALAYAS_API_KEY is optional: the source answers without a key at low volume.
    jobs_worker_key: SecretStr | None = None
    himalayas_api_key: SecretStr | None = None
    # Their responses are cached for an hour or more; 0 turns the loop off.
    jobs_sync_interval_seconds: int = Field(default=21600, ge=0, le=604800)
    careers_interval_seconds: int = Field(default=15, ge=0, le=3600)
    ai_groq_question_model: str = "openai/gpt-oss-20b"
    ai_groq_feedback_model: str = "openai/gpt-oss-120b"
    ai_gemini_model: str = "gemini-3.5-flash-lite"
    ai_timeout_seconds: float = Field(default=20.0, gt=0, le=60)
    # Academy-wide budgets, kept a little under the providers' free limits.
    ai_groq_requests_per_minute: int = Field(default=8, ge=1)
    ai_groq_requests_per_day: int = Field(default=95, ge=1)
    ai_groq_tokens_per_minute: int = Field(default=7000, ge=1)
    ai_gemini_requests_per_minute: int = Field(default=5, ge=1)
    ai_gemini_requests_per_day: int = Field(default=100, ge=1)
    ai_rate_limit_user_per_minute: int = Field(default=20, ge=1)
    ai_interview_max_questions: int = Field(default=6, ge=1, le=12)
    ai_extempore_prep_seconds: int = Field(default=60, ge=10, le=300)
    ai_extempore_speak_seconds: int = Field(default=120, ge=30, le=600)
    # At most this many model calls run at once; the rest are told "busy".
    ai_max_concurrent: int = Field(default=3, ge=1, le=20)
    # Hard limit for one model call, repair attempt included. Must stay under
    # the web gateway's own time limit.
    ai_total_timeout_seconds: float = Field(default=12.0, gt=0, le=60)

    # Error tracking (optional, decision 33). Off until SENTRY_DSN is set: the
    # SDK is then never imported and nothing leaves the server.
    sentry_dsn: SecretStr | None = None
    # Shown in Sentry. Empty: the value of ENVIRONMENT.
    sentry_environment: str | None = None
    # Share of requests timed in Sentry. 0 keeps the free plan's quota for errors.
    sentry_traces_sample_rate: float = Field(default=0.0, ge=0, le=1)
    # The deployed version, for example the git commit. Empty: not sent.
    sentry_release: str | None = None

    # Limits.
    rate_limit_ip_per_minute: int = Field(default=300, ge=1)
    rate_limit_user_per_minute: int = Field(default=120, ge=1)
    rate_limit_sensitive_per_minute: int = Field(default=10, ge=1)
    max_request_bytes: int = Field(default=1_048_576, ge=1024)

    @property
    def is_production(self) -> bool:
        return self.environment == "production"

    @property
    def cors_origins(self) -> list[str]:
        return [o.strip().rstrip("/") for o in self.web_origins.split(",") if o.strip()]

    @property
    def jwt_issuer(self) -> str:
        return f"{self.supabase_url}/auth/v1"

    @property
    def r2_configured(self) -> bool:
        return all(
            [self.r2_account_id, self.r2_access_key_id, self.r2_secret_access_key, self.r2_bucket]
        )

    @model_validator(mode="after")
    def _check(self) -> Self:
        if self.db_pool_min > self.db_pool_max:
            raise ValueError("DB_POOL_MIN cannot be larger than DB_POOL_MAX")

        ref = (self.production_supabase_ref or "").strip()
        if ref and not self.is_production and ref in self.supabase_url:
            raise ValueError(
                "SUPABASE_URL points at the live project but ENVIRONMENT is not production"
            )
        if ref and not self.is_production and ref in self.database_url.get_secret_value():
            raise ValueError(
                "DATABASE_URL points at the live project but ENVIRONMENT is not production"
            )

        if self.embedding_dimension != 768:
            raise ValueError(
                "EMBEDDING_DIMENSION must be 768: the vector column is that wide, "
                "and another size needs a migration"
            )
        if self.is_production:
            if self.ai_provider == "fake":
                raise ValueError("AI_PROVIDER=fake is not allowed in production")
            if self.embedding_provider == "fake":
                raise ValueError("EMBEDDING_PROVIDER=fake is not allowed in production")
            if not self.supabase_url.startswith("https://"):
                raise ValueError("SUPABASE_URL must use https in production")
            if not self.cors_origins or any(
                not o.startswith("https://") for o in self.cors_origins
            ):
                raise ValueError("WEB_ORIGINS must list https origins in production")
            if self.proxy_shared_secret is None:
                raise ValueError("PROXY_SHARED_SECRET is required in production")
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()
