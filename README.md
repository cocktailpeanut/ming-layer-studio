# Ming Layer Studio

[![Install with Pinokio](https://badges.pinokio.co/install.svg)](https://pinokio.co/resolve?url=https://github.com/cocktailpeanut/ming-layer-studio)

A standalone Pinokio app that separates an image into transparent PNG layers with inclusionAI’s Ming-Image-0.2-Design-Layer. Its browser interface, ComfyUI engine, Python environment, models, uploads and outputs live inside this launcher.

## Install and run

If you have the launcher ZIP, extract its `ming-layer-studio` folder into the `api` folder in your Pinokio home. Open **Ming Layer Studio** in Pinokio.

Choose **Install** once, then **Start** and **Open Studio**. The three model files total 19.24 GB, plus the engine and Python dependencies. The installer resumes interrupted downloads and verifies each new model against its pinned SHA-256. On updates it reuses installed files using their size, modification time and saved verification or Hugging Face download record. Restoring the files on another Colab runtime can change their filesystem IDs and status-change times without triggering a full read.

Drop or paste a PNG, JPEG or WebP onto the canvas. Select the image, type what you want to separate, and press **Enter**. An empty prompt runs an automatic split. Double-click empty space to add a background. Drag a layer onto it, or copy and paste the layer. **Try the room study** opens a room and a shoreline with a prepared six-layer split. Choose **Run live split** on the room to run the model yourself.

Shift-drag a selection box around objects and type **frame** to keep them together. Double-click the frame name to focus it and press **Enter** to export the composition as a PNG. Use **download original layer** for the full-size model output or **download layers** for the original ZIP.

After a split, the image shows its layer count. Point at an object to see its outline, then drag it onto another image to place a copy. Click the layer count to see every cutout. Choose one to select it even when another layer covers it. You can copy the selection or drag it out from its outline.

Drag empty space to pan, or hold **Space** and drag anywhere. Trackpad scrolling pans in both directions. Pinch or hold **Ctrl** (or **⌘** on Mac) and scroll to zoom at the pointer. On a touchscreen, drag empty space to pan, pinch to zoom, or hold empty space briefly and then drag to select.

Press **/** for commands. **New canvas**, **open canvas**, and **new canvas from selection** manage separate projects. Each canvas saves automatically in this installation. Canvas documents live in `app/data/user/canvases/`, imported images in `app/data/input/canvas-assets/`, and generated layers in `app/data/output/ming/`.

The field under each image remembers its prompt, layer count (1–32), and resolution (512 or 1024). For example, type “Make three layers: the lamp, the table, and the background.” The count updates as you type and you can change it beside the prompt. Shift+Enter starts a new line. The 512 setting uses less memory. A description can include a target box in normalized 0–999 `[left, top, right, bottom]` coordinates. Output sizes follow Ming’s aspect-ratio presets. The layer ZIP excludes the leading full-image composite.

For a discrete GPU with limited memory, choose **Start with CPU offload** in Pinokio to request ComfyUI’s low-VRAM mode and run the text encoder and VAE on the CPU. Apple Silicon uses shared memory. On the tested M1 Max, this option moved the VAE from Metal to the CPU. **Cancel split** stops the selected job.

**Update** pulls launcher changes when an upstream Git remote exists and reinstalls the pinned runtime. **Reset runtime** removes only the private engine and Python environment. Install again to reuse the models and generated images.

## Backend

The installer fetches ComfyUI v0.47.0 into `app/engine` and installs dependencies into `app/env`. `app/models.json` pins the INT8 diffusion model, W4A8 Layer text encoder and BF16 VAE by revision and checksum. The browser and engine use the same loopback port. Model downloads are required once. Image processing then runs locally.

The installer supports Apple Silicon Metal, compatible PyTorch accelerators on Windows and Linux, and CPU fallback. Hardware support and practical memory requirements depend on the PyTorch device, resolution and layer count. The 19.24 GB figure describes model storage.

On a 64 GB M1 Max, the six-layer room example at the 512 setting produced six 576 × 416 RGBA PNGs in 31 minutes 21 seconds. The highest sampled Metal driver allocation was 15.2 GiB. A different poster uploaded with automatic separation and CPU offload produced two 512 × 512 layers in 15 minutes 16 seconds, with a sampled Metal peak of 16.7 GiB. Package resolution passed for x86-64 Windows and Linux with both CPU and CUDA 13.0 builds. The minimum discrete GPU memory required is still unmeasured.

## Local API

Use the URL shown by **Open Studio** as the base URL. `POST /studio/jobs` takes multipart form data and returns a job ID. Choose a source using an `image` file, an `asset` ID from `POST /studio/assets`, `example=room-study`, or `source_job` with the ID of an earlier upload. Supply `layers` (1–32), `resolution` (512 or 1024), and optionally `seed`. Send free-form instructions with `prompt`, or a legacy per-layer list with `plan`. `GET /studio/jobs/{id}` returns `queued`, `running`, `done`, `error` or `interrupted`. A completed response includes an ordered `images` list and a `zip` URL. `GET /studio/health` reports the active device and memory counters.

### curl

```bash
curl -F example=room-study -F layers=6 -F resolution=512 -F seed=42 "$STUDIO_URL/studio/jobs"
curl "$STUDIO_URL/studio/jobs/$JOB_ID"
curl -o layers.zip "$STUDIO_URL/studio/jobs/$JOB_ID/layers.zip"
```

### Python

```python
import os
import time
import requests

base = os.environ["STUDIO_URL"].rstrip("/")
with open("design.png", "rb") as image:
    response = requests.post(base + "/studio/jobs", files={"image": image},
                             data={"layers": 3, "resolution": 512})
response.raise_for_status()
url = base + "/studio/jobs/" + response.json()["id"]
while True:
    response = requests.get(url)
    response.raise_for_status()
    job = response.json()
    if job["state"] == "done":
        archive = requests.get(base + job["zip"])
        archive.raise_for_status()
        with open("layers.zip", "wb") as output:
            output.write(archive.content)
        break
    if job["state"] in ("error", "interrupted"):
        raise RuntimeError(job["error"])
    time.sleep(2)
```

### Browser JavaScript

```javascript
const form = new FormData()
form.set("example", "room-study")
form.set("layers", "6")
form.set("resolution", "512")
form.set("seed", "42")
const queued = await fetch("/studio/jobs", { method: "POST", body: form })
if (!queued.ok) throw new Error(await queued.text())
const { id } = await queued.json()
const status = await fetch("/studio/jobs/" + id)
console.log(await status.json())
```

## Sources

Ming Layer Studio’s original launcher and app code use the [MIT License](LICENSE). The launcher and studio display the [icon from Hugging Face](https://cdn-avatars.huggingface.co/v1/production/uploads/662e1f9da266499277937d33/fyKuazRifqiaIO34xrhhm.jpeg).

The sample image, sample plan and resolution presets come from the Ming project and its MIT license is in `app/licenses/Ming-MIT.txt`. [Ming reference implementation](https://github.com/inclusionAI/Ming-Image/tree/041945f5c36d20cbf0fc6debc0a810a747e19644)

The studio’s prepared room layers were generated with the bundled workflow. Sean Oulashin’s shoreline photograph is bundled under the Unsplash License. [Seashore during golden hour](https://unsplash.com/photos/seashore-during-golden-hour-KMn4VEeEPR8) · [Unsplash License](https://unsplash.com/license)

The computation graph adapts Kijai’s published layer workflow to the exact 0.2 weights and exports only the requested layers. [Kijai’s sample workflow](https://huggingface.co/Comfy-Org/Ming-Image/discussions/1#6ab52d3c2be0f956acc38af2) · [Comfy-Org model release](https://huggingface.co/Comfy-Org/Ming-Image/tree/82a2cc98f20a923cd9c1c154112cb5a9c9a21a66)

The locally installed engine retains its upstream GPL license. The bundled DM Sans font retains its SIL Open Font License in `app/licenses/DM-Sans-OFL.txt`. [ComfyUI release](https://github.com/Comfy-Org/ComfyUI/releases/tag/v0.47.0) · [DM Sans](https://github.com/google/fonts/tree/main/ofl/dmsans)
