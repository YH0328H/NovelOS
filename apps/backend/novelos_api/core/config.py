from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    app_name: str = "NovelOS"
    environment: str = Field(default="development", pattern=r"^[a-zA-Z0-9_-]{1,32}$")
    database_url: str = "sqlite:///./novelos.db"
    frontend_port: int = Field(default=1420, ge=1, le=65535)

    model_config = SettingsConfigDict(env_prefix="NOVELOS_", env_file=".env", extra="ignore")

    @property
    def frontend_origin(self) -> str:
        return f"http://127.0.0.1:{self.frontend_port}"
