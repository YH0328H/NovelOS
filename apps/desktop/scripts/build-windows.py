"""Build an unsigned, per-user Windows installer from the locked toolchain."""

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import tomllib
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile, ZipInfo

DESKTOP = Path(__file__).resolve().parents[1]
ROOT = DESKTOP.parents[1]
BACKEND = ROOT / "apps/backend"
TARGET = "x86_64-pc-windows-msvc"
EPOCH = 1767225600
PACKAGES = {
    "alembic",
    "annotated-types",
    "mako",
    "markupsafe",
    "pydantic",
    "pydantic-core",
    "sqlalchemy",
    "typing-extensions",
    "typing-inspection",
}
IGNORE = shutil.ignore_patterns("__pycache__", "*.pyc", "*.pyo")
RESOURCE_DIR = re.compile(r' +CreateDirectory "\$INSTDIR\\backend(?:\\[^"\r\n]+)?"')


def sha(file: Path) -> str:
    with file.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def normalize_nsis_resources(script: str, payload: Path) -> str:
    lines = script.splitlines(keepends=True)
    indexes = [i for i, line in enumerate(lines) if RESOURCE_DIR.fullmatch(line.rstrip("\r\n"))]
    expected = {
        "$INSTDIR\\backend" + ("\\" + str(folder) if folder != Path(".") else "")
        for folder in {file.relative_to(payload).parent for file in payload.rglob("*") if file.is_file()}
    }
    actual = {lines[i].split('"')[1] for i in indexes}
    if (not indexes or len(indexes) != len(expected) or actual != expected
            or indexes != list(range(indexes[0], indexes[-1] + 1))):
        raise ValueError("Unexpected NSIS resource directory block; review the locked bundler template")
    lines[indexes[0]:indexes[-1] + 1] = sorted(lines[i] for i in indexes)
    return "".join(lines)


def build_stable_nsis(generated: Path, payload: Path, installer: Path, env: dict[str, str]) -> None:
    # The locked Tauri bundler emits resource directory creation in arbitrary order.
    maker = Path(env["LOCALAPPDATA"]) / "tauri/NSIS/makensis.exe"
    if not maker.is_file():
        raise FileNotFoundError(f"Locked Tauri NSIS compiler not found: {maker}")
    raw = (generated / "installer.nsi").read_bytes().decode("utf-8")
    script = normalize_nsis_resources(raw, payload)
    if script.splitlines().count('!define OUTFILE "nsis-output.exe"') != 1:
        raise ValueError("Unexpected NSIS output directive; review the locked bundler template")
    with tempfile.TemporaryDirectory(prefix="nsis-", dir=installer.parent) as temporary:
        work = Path(temporary)
        for include in generated.glob("*.nsh"):
            shutil.copyfile(include, work / include.name)
        (work / "installer.nsi").write_bytes(script.encode("utf-8"))
        subprocess.run([maker, "/V2", "/INPUTCHARSET", "UTF8", "installer.nsi"],
                       cwd=work, env=env, check=True)
        shutil.copyfile(work / "nsis-output.exe", installer)


def stage(out: Path, uv: Path, cache: Path) -> Path:
    payload = out / "backend"
    payload.mkdir()
    base = Path(sys.base_prefix)
    for name in (
        "python.exe", "python3.dll", "python312.dll", "vcruntime140.dll",
        "vcruntime140_1.dll", "LICENSE.txt",
    ):
        shutil.copyfile(base / name, payload / name)
    shutil.copytree(base / "DLLs", payload / "DLLs", ignore=IGNORE)
    with ZipFile(payload / "python312.zip", "w", ZIP_STORED) as archive:
        for file in sorted((base / "Lib").rglob("*")):
            path = file.relative_to(base / "Lib")
            if file.is_file() and not any(
                part in {"site-packages", "__pycache__", "test", "tests", "ensurepip"}
                for part in path.parts
            ) and file.suffix not in {".pyc", ".pyo"}:
                archive.writestr(ZipInfo(path.as_posix(), (2026, 1, 1, 0, 0, 0)), file.read_bytes())
    (payload / "python312._pth").write_bytes(b"python312.zip\nDLLs\nsite-packages\n.\n")

    lock = tomllib.loads((BACKEND / "pylock.toml").read_text(encoding="utf-8"))
    requirements = out / "requirements.txt"
    selected = [pkg for pkg in lock["packages"] if pkg["name"] in PACKAGES]
    if {pkg["name"] for pkg in selected} != PACKAGES:
        raise SystemExit("Missing locked backend dependency")
    requirements.write_text(
        "".join(
            f"{pkg['name']}=={pkg['version']} "
            + " ".join(f"--hash=sha256:{wheel['hashes']['sha256']}" for wheel in pkg["wheels"])
            + "\n" for pkg in selected
        ), encoding="ascii",
    )
    subprocess.run([
        uv, "--offline", "--no-config", "--no-python-downloads", "--cache-dir", cache,
        "pip", "sync", "--python", sys.executable, "--require-hashes", "--only-binary", ":all:",
        "--link-mode", "copy", "--target", payload / "site-packages", requirements,
    ], check=True)
    shutil.copytree(BACKEND / "novelos_api", payload / "novelos_api", ignore=IGNORE)
    shutil.copytree(BACKEND / "migrations", payload / "migrations", ignore=IGNORE)
    shutil.copyfile(BACKEND / "alembic.ini", payload / "alembic.ini")
    subprocess.run([
        payload / "python.exe", "-B", "-c",
        "import novelos_api.desktop_identity, sqlite3; print(sqlite3.sqlite_version)",
    ], check=True, cwd=payload)
    manifest = out / "backend-manifest.json"
    manifest.write_text(json.dumps({
        file.relative_to(payload).as_posix(): sha(file)
        for file in sorted(payload.rglob("*")) if file.is_file()
    }, sort_keys=True, separators=(",", ":")), encoding="ascii")
    for file in payload.rglob("*"):
        if file.is_file():
            os.utime(file, (EPOCH, EPOCH))
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("name", help="new output directory name under .cache/windows-release")
    parser.add_argument("--uv", type=Path, required=True)
    parser.add_argument("--uv-cache", type=Path, required=True)
    parser.add_argument("--qa-id", help="isolated QA suffix; cannot use production data")
    parser.add_argument("--qa-version", default="0.1.0")
    parser.add_argument("--stage-only", action="store_true")
    args = parser.parse_args()
    for value in (args.name, args.qa_id):
        if value is not None and not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,39}", value):
            parser.error("invalid directory or QA suffix")
    if not re.fullmatch(r"\d+\.\d+\.\d+", args.qa_version):
        parser.error("invalid QA version")
    if sys.platform != "win32" or sys.version_info[:3] != (3, 12, 16) or sys.maxsize < 2**32:
        parser.error("Windows x64 CPython 3.12.16 is required")
    out = ROOT / ".cache/windows-release" / args.name
    out.mkdir(parents=True)
    manifest = stage(out, args.uv.resolve(), args.uv_cache.resolve())
    if args.stage_only:
        print(f"Backend manifest SHA-256: {sha(manifest)}")
        return

    bundle = {
        "active": True,
        "targets": ["nsis"],
        "resources": {str(out / "backend"): "backend/"},
        "windows": {"nsis": {"installMode": "currentUser"}, "webviewInstallMode": {"type": "skip"}},
    }
    config = {"bundle": bundle}
    if args.qa_id:
        config.update(productName=f"NovelOS QA {args.qa_id}",
                      identifier=f"com.novelos.desktop.qa.{args.qa_id}", version=args.qa_version)
    overlay = out / "tauri-build.json"
    overlay.write_text(json.dumps(config), encoding="ascii")
    target_dir = DESKTOP / "src-tauri/target/windows-installer"
    env = {
        **os.environ,
        "NOVELOS_BACKEND_MANIFEST": str(manifest), "CARGO_TARGET_DIR": str(target_dir),
        "CARGO_NET_OFFLINE": "true", "SOURCE_DATE_EPOCH": str(EPOCH),
    }
    # Use the existing lockfile-installed CLI, never npx's remote fallback.
    cli = ["node", "node_modules/@tauri-apps/cli/tauri.js"]
    options = ["--ci", "--no-sign", "--config", overlay, "--target", TARGET,
               "--features", "custom-protocol"]
    subprocess.run([*cli, "build", *options, "--no-bundle", "--", "--locked"],
                   cwd=DESKTOP, env=env, check=True)
    release = target_dir / TARGET / "release"
    host = release / "novelos-desktop.exe"
    os.utime(host, (EPOCH, EPOCH))
    print(f"Host SHA-256: {sha(host)}", flush=True)
    shutil.copyfile(host, out / host.name)
    subprocess.run([*cli, "bundle", *options, "--no-binary-patching"],
                   cwd=DESKTOP, env=env, check=True)
    if sha(host) != sha(out / host.name):
        raise ValueError("Tauri bundling changed the executable staged for release")
    # Bundling can refresh the executable's mtime even when its bytes are unchanged.
    os.utime(host, (EPOCH, EPOCH))
    version = args.qa_version if args.qa_id else json.loads(
        (DESKTOP / "src-tauri/tauri.conf.json").read_text(encoding="utf-8")
    )["version"]
    name = config.get("productName", "NovelOS")
    installer = out / f"{name}_{version}_x64-setup.exe"
    build_stable_nsis(release / "nsis/x64", out / "backend", installer, env)
    print(f"Unsigned installer: {installer} SHA-256={sha(installer)}")
    print(f"Backend manifest SHA-256: {sha(manifest)}")


if __name__ == "__main__":
    main()
