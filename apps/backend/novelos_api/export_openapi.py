import json

from novelos_api.core.config import Settings
from novelos_api.main import create_app


def export_openapi() -> str:
    settings = Settings(
        app_name="NovelOS",
        environment="development",
        frontend_port=1420,
        database_url="sqlite:///:memory:",
    )
    return json.dumps(create_app(settings).openapi(), indent=2, sort_keys=True) + "\n"


if __name__ == "__main__":
    print(export_openapi(), end="")
