"""Install Ming Layer Studio's own engine, interpreter environment, and model files."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent
ENGINE = ROOT / "engine"
DATA = ROOT / "data"
ENV = ROOT / "env"
BIN = ENV / ("Scripts" if os.name == "nt" else "bin")
PYTHON = BIN / ("python.exe" if os.name == "nt" else "python")
ENGINE_TAG = "v0.47.0"
ENGINE_SHA = "4ff9e8438fef74e5953a852e9ce22b738f0c837a"
ENGINE_URL = "https://github.com/Comfy-Org/ComfyUI.git"


def run(*args, cwd=ROOT, env=None):
    subprocess.run([str(value) for value in args], cwd=cwd, env=env, check=True)


def git_output(folder, *args):
    return subprocess.check_output(["git", "-C", str(folder), *args], text=True).strip()


def install_runtime():
    print("Step 1 of 2: Installing the private ComfyUI engine and Python dependencies.", flush=True)
    if not (ENGINE / ".git").is_dir():
        run("git", "clone", "--depth", "1", "--branch", ENGINE_TAG, ENGINE_URL, ENGINE)
    if git_output(ENGINE, "rev-parse", "HEAD") != ENGINE_SHA:
        run("git", "fetch", "--depth", "1", "origin", "tag", ENGINE_TAG, cwd=ENGINE)
        run("git", "checkout", "--detach", ENGINE_SHA, cwd=ENGINE)
    if git_output(ENGINE, "rev-parse", "HEAD") != ENGINE_SHA:
        raise RuntimeError("The private engine revision did not match the pinned release.")
    if not PYTHON.is_file():
        run("uv", "venv", "--python", "3.12", ENV)
    uv = "uv"
    options = []
    if sys.platform != "darwin":
        help_text = subprocess.check_output([uv, "pip", "install", "--help"], text=True)
        if "--torch-backend" not in help_text:
            run(uv, "pip", "install", "--python", PYTHON, "uv>=0.11")
            uv = str(BIN / ("uv.exe" if os.name == "nt" else "uv"))
        options = ["--torch-backend", "auto"]
    run(uv, "pip", "install", "--python", PYTHON, *options, "-r", ENGINE / "requirements.txt", "torch==2.12.1")


def model_stamp(path, entry):
    try:
        stat = path.stat()
    except FileNotFoundError:
        return None
    if stat.st_size != entry["bytes"]:
        return None
    return [entry["sha256"], stat.st_size, stat.st_dev, stat.st_ino, stat.st_mtime_ns, stat.st_ctime_ns]


def receipt_path(folder, entry):
    return folder / ".studio-verified" / (entry["path"] + ".json")


def write_atomic(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as out:
        out.write(text)
    temporary = Path(out.name)
    try:
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def adopt_previous_install():
    # Older releases wrote .ready only after checking all three SHA-256s.
    # Match the Hub receipt to today's manifest before trusting that older check.
    ready = ROOT / ".ready"
    if not ready.is_file() or ready.read_text().strip() != ENGINE_SHA:
        return
    verified_at = ready.stat().st_mtime_ns
    config = json.loads((ROOT / "models.json").read_text())
    folder = DATA / "models"
    for entry in config["files"]:
        receipt = receipt_path(folder, entry)
        if receipt.exists():
            continue
        stamp = model_stamp(folder / entry["path"], entry)
        if stamp is None or max(stamp[-2:]) > verified_at:
            continue
        hub = folder / ".cache/huggingface/download" / (entry["path"] + ".metadata")
        try:
            revision, digest, timestamp = hub.read_text().splitlines()[:3]
            downloaded = float(timestamp)
        except (OSError, ValueError):
            continue
        if (revision == config["revision"] and digest == entry["sha256"]
                and math.isfinite(downloaded) and max(stamp[-2:]) / 1e9 <= downloaded
                and hub.stat().st_mtime_ns <= verified_at):
            write_atomic(receipt, json.dumps(stamp))


def install_models():
    config = json.loads((ROOT / "models.json").read_text())
    folder = DATA / "models"
    folder.mkdir(parents=True, exist_ok=True)
    files = config["files"]
    cache = DATA / "download-cache"
    env = dict(os.environ, HF_HOME=str(cache), HF_HUB_CACHE=str(cache / "hub"), HF_XET_CACHE=str(cache / "xet"))
    print("Step 2 of 2: Installing model files (19.24 GB on a fresh install).", flush=True)
    for index, entry in enumerate(files, start=1):
        path = folder / entry["path"]
        print(f"Model {index} of {len(files)}: {path.name} ({entry['bytes'] / 1e9:.2f} GB)", flush=True)
        receipt = receipt_path(folder, entry)
        stamp = model_stamp(path, entry)
        if stamp is not None and receipt.is_file() and receipt.read_bytes() == json.dumps(stamp).encode():
            print("Already verified and unchanged. Skipping.", flush=True)
            continue
        if path.is_file():
            print("Checking existing file...", flush=True)
            if verify_file(path, entry, receipt):
                print("Verified existing file.", flush=True)
                continue
        download = ("hf", "download", config["repository"], entry["path"],
                    "--revision", config["revision"], "--local-dir", folder)
        print("Downloading " + path.name, flush=True)
        run(*download, env=env)
        print("Checking " + path.name, flush=True)
        if not verify_file(path, entry, receipt):
            print("Retrying the damaged or incomplete file " + path.name, flush=True)
            run(*download, "--force-download", env=env)
            if not verify_file(path, entry, receipt):
                raise RuntimeError("The downloaded file failed its integrity check: " + path.name)


def verify_file(path, entry, receipt):
    stamp = model_stamp(path, entry)
    if stamp is None:
        return False
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(8 * 1024 * 1024), b""):
            digest.update(block)
    if digest.hexdigest() != entry["sha256"] or model_stamp(path, entry) != stamp:
        return False
    write_atomic(receipt, json.dumps(stamp))
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stage", nargs="?", choices=("pull", "runtime", "models"))
    parser.add_argument("--update", action="store_true", help="Pull and run the complete installer.")
    args = parser.parse_args()
    if args.stage == "pull" or args.update:
        if (ROOT.parent / ".git").exists() and git_output(ROOT.parent, "remote"):
            run("git", "pull", "--ff-only", cwd=ROOT.parent)
        if args.update:
            run(sys.executable, "-u", Path(__file__).resolve())
        return

    adopt_previous_install()
    if args.stage in (None, "runtime"):
        (ROOT / ".ready").unlink(missing_ok=True)
        for name in ("input", "output", "temp", "user"):
            (DATA / name).mkdir(parents=True, exist_ok=True)
        install_runtime()
        if args.stage == "runtime":
            return

    install_models()
    write_atomic(ROOT / ".ready", ENGINE_SHA + "\n")
    print("Ming Layer Studio is installed.", flush=True)


if __name__ == "__main__":
    main()
