from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    app_name: str = "NovelOS"
    environment: str = "development"
    database_url: str = "sqlite:///./novelos.db"

    model_config = SettingsConfigDict(env_prefix="NOVELOS_", env_file=".env", extra="ignore")


settings = Settings()
