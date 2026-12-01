from functools import lru_cache
from typing import Literal

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


def normalize_database_url(url: str) -> str:
    """Accept libpq URLs from Neon and other managed Postgres providers."""
    if url.startswith("postgres://"):
        url = "postgresql://" + url[len("postgres://") :]
    if url.startswith("postgresql://"):
        url = "postgresql+psycopg://" + url[len("postgresql://") :]
    return url


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(".env", "../.env"),
        extra="ignore",
    )

    atlas_env: Literal["development", "production"] = "development"
    execution_mode: str = "paper"
    database_url: str = "postgresql+psycopg://atlas:atlas@localhost:5432/atlas"
    redis_url: str = "redis://localhost:6379/0"
    dashboard_username: str = Field(min_length=1, max_length=128)
    dashboard_password: str = Field(min_length=8, max_length=256)
    session_secret: str = Field(min_length=16)
    session_ttl_seconds: int = 60 * 60 * 12
    cookie_secure: bool = False
    cookie_samesite: Literal["lax", "strict", "none"] = "lax"
    cors_origins: str = "http://localhost:43123,http://127.0.0.1:43123"
    log_level: str = "INFO"
    worker_stale_seconds: int = 30
    api_rate_limit_per_minute: int = 120
    solana_rpc_url: str = "https://api.mainnet-beta.solana.com"
    helius_api_key: str = ""
    birdeye_api_key: str = ""
    x_bearer_token: str = ""
    jupiter_api_key: str = ""
    watched_wallets: str = ""
    x_search_query: str = "solana"

    @field_validator("execution_mode")
    @classmethod
    def paper_only(cls, value: str) -> str:
        if value != "paper":
            raise ValueError(
                "execution_mode must be 'paper'; live trading cannot be configured"
            )
        return value

    @field_validator("database_url")
    @classmethod
    def driver(cls, value: str) -> str:
        return normalize_database_url(value)

    @model_validator(mode="after")
    def production_guard(self) -> "Settings":
        if self.cookie_samesite == "none" and not self.cookie_secure:
            raise ValueError("COOKIE_SECURE must be true when COOKIE_SAMESITE=none")
        if self.atlas_env == "production":
            blob = f"{self.dashboard_password} {self.session_secret}"
            weak = ("change-me", "atlas-local-dev", "dev-session-secret")
            if any(marker in blob for marker in weak):
                raise ValueError("production refuses the local default credentials")
            if ":atlas@" in self.database_url:
                raise ValueError("production refuses the sample database password; set POSTGRES_PASSWORD")
        return self

    @property
    def cors_origin_list(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
