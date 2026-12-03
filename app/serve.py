"""Launch only the engine and data directories bundled with this installation."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parent


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", required=True, type=int)
    parser.add_argument("--offload", action="store_true")
    args = parser.parse_args()
    if not (ROOT / ".ready").is_file():
        raise SystemExit("Open Install in this launcher first.")
    import torch
    data = ROOT / "data"
    extension = data / "custom_nodes" / "ming_studio"
    extension.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(ROOT / "extension" / "__init__.py", extension / "__init__.py")
    command = [sys.executable, "-u", str(ROOT / "engine" / "main.py"),
               "--listen", "127.0.0.1", "--port", str(args.port),
               "--base-directory", str(data), "--front-end-root", str(ROOT / "web"),
               "--disable-all-custom-nodes", "--whitelist-custom-nodes", "ming_studio",
               "--offline", "--cache-none", "--max-upload-size", "64",
               "--disable-auto-launch"]
    mps = getattr(torch.backends, "mps", None)
    accelerator = (torch.cuda.is_available() or (mps and mps.is_available())
                   or (hasattr(torch, "xpu") and torch.xpu.is_available()))
    if not accelerator:
        command.append("--cpu")
    elif args.offload:
        command.extend(["--disable-dynamic-vram", "--lowvram", "--cpu-vae", "--disable-smart-memory"])
    os.chdir(ROOT / "engine")
    os.environ["HF_HOME"] = str(data / "download-cache")
    os.environ["HF_HUB_CACHE"] = str(data / "download-cache" / "hub")
    os.environ["HF_XET_CACHE"] = str(data / "download-cache" / "xet")
    os.environ["TORCH_HOME"] = str(data / "torch-cache")
    os.environ["MING_STUDIO_ROOT"] = str(ROOT)
    os.environ["MING_STUDIO_MEMORY"] = "offload" if args.offload and accelerator else "auto"
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["PYTHONNOUSERSITE"] = "1"
    if os.name == "nt":
        return subprocess.call(command)
    os.execv(sys.executable, command)


if __name__ == "__main__":
    sys.exit(main())
