import os
from pathlib import Path
from urllib.parse import quote


def native_path(path: Path) -> Path:
    """Pass absolute long paths to Windows without requiring machine policy changes."""
    if os.name != "nt" or not path.is_absolute() or len(str(path)) < 240:
        return path
    value = str(path)
    if value.startswith("\\\\?\\"):
        return path
    if value.startswith("\\\\"):
        return Path("\\\\?\\UNC\\" + value[2:])
    return Path("\\\\?\\" + value)


def readonly_sqlite_uri(path: Path) -> str:
    native = native_path(path)
    # Path.as_uri treats the Windows extended-length prefix as a URI authority.
    if native.drive.startswith("\\\\?\\"):
        uri = "file:" + quote(str(native), safe="")
    else:
        uri = native.as_uri()
    return uri + "?mode=ro"
