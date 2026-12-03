"""Ming Layer Studio's local HTTP routes, loaded by its private ComfyUI instance."""
import asyncio
import io
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import time
import uuid
import zipfile
from urllib.parse import urlencode

import aiohttp
from aiohttp import web
import psutil
from PIL import Image, ImageOps, UnidentifiedImageError
import torch

import folder_paths
from server import PromptServer

ROOT = Path(os.environ["MING_STUDIO_ROOT"])
WEB = ROOT / "web"
DATA = ROOT / "data"
JOBS = DATA / "user" / "studio-jobs"
JOBS.mkdir(parents=True, exist_ok=True)
CANVASES = DATA / "user" / "canvases"
ASSETS = DATA / "input" / "canvas-assets"
CANVASES.mkdir(parents=True, exist_ok=True)
ASSETS.mkdir(parents=True, exist_ok=True)
PRESETS = json.loads((WEB / "presets.json").read_text())
SERVER = PromptServer.instance
routes = SERVER.routes
NODE_CLASS_MAPPINGS = {}


@web.middleware
async def studio_frame(request, handler):
    # Chromium treats localhost and 127.0.0.1 as different sites. A Pinokio
    # iframe may span them even when its forwarded port is correct.
    if (request.method == "GET" and request.path == "/"
            and request.headers.get("Sec-Fetch-Dest") == "iframe"
            and request.headers.get("Sec-Fetch-Site") == "cross-site"
            and re.fullmatch(r"http://(?:localhost|127\.0\.0\.1)(?::\d+)?(?:/.*)?",
                             request.headers.get("Referer", ""))):
        return web.FileResponse(WEB / "index.html", headers={
            "Cache-Control": "no-store",
            "Content-Security-Policy": (
                "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; "
                "frame-ancestors http://localhost:* http://127.0.0.1:*; object-src 'none'; base-uri 'none'"
            ),
        })
    return await handler(request)


SERVER.app.middlewares.insert(0, studio_frame)


def error(message, status=400):
    return web.json_response({"error": str(message)}, status=status)


def canonical_job_id(raw):
    try:
        return raw if str(uuid.UUID(raw)) == raw else None
    except (ValueError, AttributeError, TypeError):
        return None


def load_meta(job):
    path = JOBS / (job + ".json")
    return json.loads(path.read_text()) if path.is_file() else None


def save_image(stream, destination):
    with Image.open(stream) as raw:
        if raw.format not in {"PNG", "JPEG", "WEBP"}:
            raise ValueError("Choose a PNG, JPEG or WebP image.")
        if raw.width * raw.height > 48_000_000:
            raise ValueError("Choose an image under 48 megapixels.")
        normalized = ImageOps.exif_transpose(raw).convert("RGBA")
        normalized.save(destination, format="PNG")
        return normalized.size


def exported_files(job):
    directory = Path(folder_paths.get_output_directory()) / "ming" / job
    return sorted(directory.glob("layer_*.png"))


def store_canvas(canvas):
    path = CANVASES / (canvas["id"] + ".json")
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(canvas, ensure_ascii=False), encoding="utf-8")
    temporary.replace(path)


def canvas_path(request):
    identity = canonical_job_id(request.match_info["id"])
    path = CANVASES / (identity + ".json") if identity else None
    if not path or not path.is_file():
        raise web.HTTPNotFound(text="Canvas not found.")
    return path


@routes.get("/studio/canvases")
async def list_canvases(_request):
    result = []
    for path in CANVASES.glob("*.json"):
        canvas = json.loads(path.read_text(encoding="utf-8"))
        result.append({key: canvas[key] for key in ("id", "name", "updated")})
    return web.json_response(sorted(result, key=lambda item: item["updated"], reverse=True),
                             headers={"Cache-Control": "no-store"})


@routes.post("/studio/canvases")
async def new_canvas(request):
    fields = await request.json()
    name = str(fields.get("name", "")).strip()[:120] or "Untitled canvas"
    canvas = {"id": str(uuid.uuid4()), "name": name, "updated": time.time(), "revision": 1,
              "document": {"objects": [], "frames": []}}
    store_canvas(canvas)
    return web.json_response(canvas, status=201)


@routes.get("/studio/canvases/{id}")
async def read_canvas(request):
    return web.FileResponse(canvas_path(request), headers={"Cache-Control": "no-store"})


@routes.put("/studio/canvases/{id}")
async def write_canvas(request):
    path = canvas_path(request)
    raw = await request.read()
    if len(raw) > 8 * 1024 * 1024:
        return error("Canvas metadata exceeds 8 MB.", 413)
    fields = json.loads(raw)
    doc = fields.get("document")
    if not isinstance(doc, dict) or not all(isinstance(doc.get(key), list) for key in ("objects", "frames")):
        return error("Invalid canvas document.")
    # All commits occur on the server event loop. Check the revision after the last await.
    canvas = json.loads(path.read_text(encoding="utf-8"))
    if fields.get("revision") != canvas["revision"]:
        return error("Another window saved this canvas. Save a copy or reopen the canvas.", 409)
    canvas.update(document=doc, name=str(fields.get("name", "")).strip()[:120] or canvas["name"],
                  revision=canvas["revision"] + 1, updated=time.time())
    store_canvas(canvas)
    return web.json_response({"revision": canvas["revision"]})


@routes.post("/studio/assets")
async def add_asset(request):
    fields = await request.post()
    upload = fields.get("image")
    if getattr(upload, "file", None) is None:
        return error("Choose an image.")
    identity = str(uuid.uuid4())
    path = ASSETS / (identity + ".png")
    try:
        width, height = await asyncio.to_thread(save_image, upload.file, path)
    except (ValueError, OSError, UnidentifiedImageError, Image.DecompressionBombError) as exc:
        path.unlink(missing_ok=True)
        return error(exc)
    return web.json_response({"id": identity, "url": "/studio/assets/" + identity,
                              "width": width, "height": height}, status=201)


@routes.get("/studio/assets/{id}")
async def get_asset(request):
    identity = canonical_job_id(request.match_info["id"])
    path = ASSETS / (identity + ".png") if identity else None
    if not path or not path.is_file():
        return error("Image not found.", 404)
    return web.FileResponse(path, headers={"Content-Type": "image/png"})


@routes.get("/studio/health")
async def health(_request):
    mps = getattr(torch.backends, "mps", None)
    if torch.cuda.is_available():
        device = torch.cuda.get_device_name()
        memory = torch.cuda.memory_reserved()
    elif mps and mps.is_available():
        device = "Apple Metal"
        memory = torch.mps.driver_allocated_memory()
    else:
        device = "Intel XPU" if hasattr(torch, "xpu") and torch.xpu.is_available() else "CPU"
        memory = None
    return web.json_response({"device": device, "memory_profile": os.environ.get("MING_STUDIO_MEMORY", "auto"), "gpu_bytes": memory,
                              "rss_bytes": psutil.Process().memory_info().rss})


@routes.post("/studio/jobs")
async def create_job(request):
    job = str(uuid.uuid4())
    input_root = Path(folder_paths.get_input_directory()) / "studio"
    input_root.mkdir(parents=True, exist_ok=True)
    image_path = input_root / (job + ".png")
    meta_path = JOBS / (job + ".json")
    try:
        fields = await request.post()
        layers = int(fields.get("layers", 6))
        resolution = int(fields.get("resolution", 512))
        if not 1 <= layers <= 32 or str(resolution) not in PRESETS["buckets"]:
            raise ValueError("Choose 1–32 layers and a resolution of 512 or 1024.")
        seed_text = str(fields.get("seed", "")).strip()
        seed = int(seed_text) if seed_text else secrets.randbits(32)
        if not 0 <= seed <= 2**53 - 1:
            raise ValueError("Choose a seed from 0 to 9007199254740991.")
        raw_plan = str(fields.get("plan", "")).strip()
        instructions = str(fields.get("prompt", "")).strip()
        if max(len(raw_plan), len(instructions)) > 32000:
            raise ValueError("Shorten the layer instructions to 32,000 characters.")
        if instructions and raw_plan:
            raise ValueError("Supply either a split prompt or a per-layer plan.")
        plan = [line.strip() for line in raw_plan.splitlines() if line.strip()]
        upload = fields.get("image")
        prior = fields.get("source_job")
        example = fields.get("example") == "room-study" and not prior and getattr(upload, "file", None) is None
        if example and not instructions and "plan" not in fields and layers == len(PRESETS["example"]["plan"]):
            plan = PRESETS["example"]["plan"]
        if plan and len(plan) != layers:
            raise ValueError("Enter one instruction per layer, or leave the instructions empty.")
        if getattr(upload, "file", None) is not None:
            width, height = await asyncio.to_thread(save_image, upload.file, image_path)
        elif fields.get("asset"):
            asset = canonical_job_id(fields["asset"])
            if not asset or not (ASSETS / (asset + ".png")).is_file():
                raise ValueError("The saved canvas image is unavailable.")
            await asyncio.to_thread(shutil.copyfile, ASSETS / (asset + ".png"), image_path)
            with Image.open(image_path) as source:
                width, height = source.size
        elif prior:
            previous_id = canonical_job_id(prior)
            if not previous_id or not load_meta(previous_id):
                raise ValueError("The saved source is unavailable. Choose the image again.")
            previous_image = input_root / (previous_id + ".png")
            if not previous_image.is_file():
                raise ValueError("The saved source is unavailable. Choose the image again.")
            await asyncio.to_thread(shutil.copyfile, previous_image, image_path)
            with Image.open(image_path) as source:
                width, height = source.size
        elif example:
            with (WEB / PRESETS["example"]["file"]).open("rb") as src:
                width, height = await asyncio.to_thread(save_image, src, image_path)
        else:
            raise ValueError("Choose an image to separate.")
    except (ValueError, TypeError, OSError, UnidentifiedImageError, Image.DecompressionBombError) as exc:
        image_path.unlink(missing_ok=True)
        return error(exc)

    _, output_h, output_w = min(PRESETS["buckets"][str(resolution)],
                                key=lambda entry: abs(entry[0] - height / width))
    prompt = f"Decompose this image into {layers} layers."
    if instructions:
        prompt += "\n\n" + instructions
    elif plan:
        prompt = (f"Decompose this image into {layers} layers with the following specifications:\n\n"
                  f"Number of layers: {layers}\n" +
                  "\n".join(f"Layer {n}: {description}" for n, description in enumerate(plan, 1)))
    graph = json.loads((WEB / "workflow.json").read_text())
    graph["49"]["inputs"]["image"] = "studio/" + image_path.name
    graph["57"]["inputs"]["prompt"] = prompt
    graph["66"]["inputs"]["layers"] = layers
    graph["75"]["inputs"]["length"] = layers
    graph["74"]["inputs"].update(width=output_w, height=output_h)
    graph["26"]["inputs"]["noise_seed"] = seed
    graph["16"]["inputs"]["filename_prefix"] = f"ming/{job}/layer"
    labels = (PRESETS["example"]["names"] if example and plan == PRESETS["example"]["plan"]
              else [f"Layer {i:02d}" for i in range(1, layers + 1)])
    meta = {"id": job, "layers": layers, "width": output_w, "height": output_h,
            "seed": seed, "names": labels}
    meta_path.write_text(json.dumps(meta))
    payload = {"prompt_id": job, "prompt": graph, "client_id": str(fields.get("client_id", job))[:128]}
    # Use the private server's normal validation and queue. Derive its bound port from the socket.
    port = request.transport.get_extra_info("sockname")[1]
    try:
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=60)) as client:
            async with client.post(f"http://127.0.0.1:{port}/prompt", json=payload) as response:
                answer = await response.json()
                if response.status != 200:
                    details = answer.get("node_errors") or answer.get("error") or answer
                    image_path.unlink(missing_ok=True)
                    meta_path.unlink(missing_ok=True)
                    return error("The engine rejected the workflow. " + json.dumps(details, ensure_ascii=False)[:1600], 422)
    except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
        # The engine might already have accepted the request; keep its input and job id.
        return web.json_response({**meta, "state": "unknown", "warning": str(exc)}, status=202)
    return web.json_response({**meta, "state": "queued"}, status=202)


def job_status(job, meta):
    entry = SERVER.prompt_queue.get_history(prompt_id=job).get(job)
    if entry:
        status = entry.get("status", {})
        if status.get("status_str") == "error":
            for event, info in reversed(status.get("messages", [])):
                if event in ("execution_error", "execution_interrupted"):
                    return {"state": "error", "error": str(info.get("exception_message", "Run interrupted."))[:1500]}
            return {"state": "error", "error": "The engine stopped this run."}
        if status.get("completed") and len(exported_files(job)) != meta["layers"]:
            return {"state": "error", "error": "The engine returned an incomplete layer set."}
    else:
        running, pending = SERVER.prompt_queue.get_current_queue_volatile()
        if any(item[1] == job for item in running):
            return {"state": "running"}
        if any(item[1] == job for item in pending):
            return {"state": "queued"}
    files = exported_files(job)
    if len(files) == meta["layers"]:
        layers = []
        for i, file in enumerate(files):
            query = urlencode({"filename": file.name, "subfolder": "ming/" + job, "type": "output"})
            layers.append({"name": meta["names"][i], "url": "/view?" + query})
        return {"state": "done", "images": layers, "zip": "/studio/jobs/" + job + "/layers.zip"}
    return {"state": "interrupted", "error": "This run ended before the layers were saved. Start a new run."}


@routes.get("/studio/jobs/{job}")
async def read_job(request):
    job = canonical_job_id(request.match_info["job"])
    meta = load_meta(job) if job else None
    if not meta:
        return error("Run not found in this studio.", 404)
    return web.json_response({**meta, **job_status(job, meta)}, headers={"Cache-Control": "no-store"})


def layer_zip(files):
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_STORED) as archive:
        for i, file in enumerate(files, 1):
            archive.write(file, arcname=f"layer_{i:02d}.png")
    return output.getvalue()


@routes.get("/studio/jobs/{job}/layers.zip")
async def archive_job(request):
    job = canonical_job_id(request.match_info["job"])
    meta = load_meta(job) if job else None
    if not meta:
        return error("Run not found in this studio.", 404)
    if job_status(job, meta)["state"] != "done":
        return error("The layer set is not ready.", 409)
    body = await asyncio.to_thread(layer_zip, exported_files(job))
    return web.Response(body=body, content_type="application/zip",
                        headers={"Content-Disposition": f'attachment; filename="ming-layers-{job[:8]}.zip"'})
