import { Board, bounds, newDocument, uid } from "./board.js"
import { CanvasStore, createProject, request } from "./projects.js"
import { requestedLayers, Splits } from "./splits.js"
import { LayerPicker } from "./layer-picker.js"

const $ = (id) => document.getElementById(id)
const copyOf = (value) => JSON.parse(JSON.stringify(value))
const store = new CanvasStore(status)
let config,
  splits,
  busy = false,
  ready = false,
  menu = false,
  editingLayer = null,
  namingAction,
  previewUrl,
  clipboard,
  pasteTimer
const undo = [],
  redo = []
const idleHint = "Drag empty space to pan · Shift-drag to select · / for commands"
const editable = (target) => target.closest?.("input,textarea,select,[contenteditable=true]")
const enabled = () => ready && !busy
function status(message, error = false) {
  $("message").textContent = message
  $("message").classList.toggle("error", error)
}
function attempt(fn) {
  return async (...args) => {
    if (busy) return
    busy = true
    try {
      await fn(...args)
    } catch (err) {
      status(err.message || "Could not finish the action.", true)
    } finally {
      busy = false
      board.draw()
    }
  }
}
const board = new Board($("board"), {
  enabled,
  render,
  status,
  checkpoint,
  changed,
  dismiss,
  add: () => $("file").click(),
})
const layerPicker = new LayerPicker(board, $("layer-badges"), $("layer-picker"))
function changed() {
  if (!store.project) return
  board.doc.view = { ...board.camera }
  board.doc.viewport = { w: board.el.clientWidth, h: board.el.clientHeight }
  store.project.document = board.doc
  store.changed()
  board.draw()
}
function snapshot() {
  return copyOf({ doc: board.doc, selection: board.selected, frame: board.frame })
}
function checkpoint() {
  undo.push(snapshot())
  if (undo.length > 40) undo.shift()
  redo.length = 0
}
async function restoreHistory(from, to) {
  if (!from.length) return
  const next = from.pop()
  to.push(snapshot())
  const camera = board.camera
  // History edits the composition. A submitted engine job keeps its source until it finishes.
  for (const item of next.doc.objects) {
    delete item.pending
    delete item.started
  }
  for (const source of board.doc.objects.filter((o) => o.pending)) {
    const existing = next.doc.objects.find((o) => o.id === source.id)
    if (existing) Object.assign(existing, { pending: source.pending, started: source.started })
    else next.doc.objects.push({ ...source })
  }
  await board.load(next.doc)
  board.camera = camera
  board.select(next.selection, next.frame)
  changed()
}
function dismiss() {
  layerPicker.close()
  menu = false
  editingLayer = null
  $("query").value = ""
  $("suggestions").hidden = true
}
function defaultCommand() {
  if (board.frame) return "Export PNG"
  if (board.selected.length > 1) return "Create frame"
  const item = board.items[0]
  if (item?.pending) return "Cancel split"
  if (item?.crop) return "Copy layer"
  return item ? "Split into layers" : "Open canvas"
}
const promptField = $("split-prompt")
for (let n = 1; n <= 32; n++)
  $("count").add(new Option(n + (n === 1 ? " layer" : " layers"), String(n)))

function splitImage() {
  const item = board.selected.length === 1 ? board.items[0] : null
  return !menu && !board.frame && item && !item.pending && (!item.crop || editingLayer === item.id)
    ? item : null
}
function splitDraft(item) {
  return item.split || { count: board.doc.settings.count, resolution: board.doc.settings.resolution, prompt: "" }
}
function editDraft(values) {
  const item = splitImage()
  if (!item) return
  item.split = { ...splitDraft(item), ...values }
  changed()
}
function openSplit(item) {
  dismiss()
  editingLayer = item.id
  board.draw()
  promptField.focus()
}
const submitSplit = attempt(async () => {
  const item = splitImage()
  if (!item || !promptField.reportValidity()) return
  const draft = splitDraft(item)
  board.el.focus({ preventScroll: true })
  await splits.start(item, { ...draft, count: Number($("count").value) }, config, false)
})
function render() {
  layerPicker.render(ready)
  $("empty").hidden = !ready || board.doc.objects.length > 0 || board.doc.frames.length > 0 || menu
  $("zoom").textContent = ready ? Math.round(board.camera.z * 100) + "%" : ""
  const form = $("command"),
    b = board.selection
  form.hidden = !ready || !!layerPicker.open || board.drag?.moved || (!b && !menu)
  if (form.hidden) return
  const image = splitImage()
  form.classList.toggle("composing", !!image)
  promptField.hidden = $("split-controls").hidden = !image
  $("query").hidden = !!image
  $("enter").setAttribute("aria-label", image ? "Split image" : "Run command")
  if (image) {
    const draft = splitDraft(image)
    if (promptField.value !== draft.prompt) promptField.value = draft.prompt
    const count = requestedLayers(draft.prompt)?.count ?? draft.count
    $("count").value = String(count)
    $("resolution").value = String(draft.resolution)
    promptField.setCustomValidity($("count").value ? "" : "Choose a layer count from 1 to 32.")
    $("suggestions").hidden = true
  } else promptField.setCustomValidity("")
  $("query").placeholder = menu ? "Type a command…" : defaultCommand()
  const p = b
    ? board.screen({ x: b.x + b.w / 2, y: b.y + b.h })
    : { x: board.el.clientWidth / 2, y: board.el.clientHeight / 2 }
  const w = board.el.clientWidth,
    h = board.el.clientHeight
  const left = Math.max(8, Math.min(w - form.offsetWidth - 8, p.x - form.offsetWidth / 2))
  const top = Math.max(8, Math.min(h - form.offsetHeight - 43, p.y + 12))
  form.style.left = left + "px"
  form.style.top = top + "px"
  form.classList.toggle("up", top + form.offsetHeight + 185 > h && top > 150)
}
function showCommands(value = "") {
  if (!ready) return
  layerPicker.close()
  menu = true
  $("query").value = value
  board.draw()
  suggest()
  $("query").focus({ preventScroll: true })
}
function suggest() {
  const text = $("query").value.trim().toLowerCase(),
    container = $("suggestions")
  const choices = actions()
    .filter((a) => a.name.includes(text))
    .slice(0, 16)
  container.replaceChildren(
    ...choices.map((a) => {
      const btn = document.createElement("button")
      btn.type = "button"
      btn.textContent = a.name
      btn.onclick = () => run(a.name)
      return btn
    }),
  )
  container.hidden = !menu || !choices.length
}
function updateLocation(project) {
  const url = new URL(location.href)
  url.searchParams.set("canvas", project.id)
  history.replaceState(null, "", url)
}
async function activate(project) {
  ready = false
  dismiss()
  undo.length = redo.length = 0
  project.document = { ...newDocument(), ...project.document }
  // Carry previously saved per-line instructions onto the images already on that canvas.
  const previous = project.document.settings
  if (previous.plan?.trim()) {
    const prompt = previous.plan.split(/\r?\n/).filter((line) => line.trim())
      .map((line, i) => `Layer ${i + 1}: ${line.trim()}`).join("\n")
    for (const item of project.document.objects)
      if (!item.split) item.split = { prompt, count: previous.count, resolution: previous.resolution }
    delete previous.plan
  }
  store.attach(project)
  updateLocation(project)
  status(idleHint)
  await board.load(project.document)
  ready = true
  board.draw()
  splits?.poll()
}
async function openProject(id) {
  await store.flush()
  await activate(await request("/studio/canvases/" + id))
}
async function openPicker() {
  const list = await request("/studio/canvases")
  $("projects").replaceChildren(
    ...list.map((p) => {
      const button = document.createElement("button")
      button.textContent = p.name + (p.id === store.project.id ? " · current" : "")
      button.onclick = attempt(async () => {
        await openProject(p.id)
        $("picker").close()
      })
      return button
    }),
  )
  $("picker").showModal()
}
function nameDialog(title, initial, action) {
  $("picker").close()
  $("name-title").textContent = title
  $("name").value = initial
  namingAction = action
  $("naming").showModal()
  $("name").select()
}
function createDialog(fromSelection = false) {
  const packet = fromSelection ? capture() : null
  nameDialog(fromSelection ? "New canvas from selection" : "New canvas", "", async (name) => {
    await store.flush()
    await activate(await createProject(name))
    if (packet) {
      await place(packet, board.center())
      board.fit(board.selection)
      changed()
    }
  })
}
function saveCopy() {
  nameDialog("Save a copy", store.project.name + " copy", async (name) => {
    if (store.writing) await store.writing.catch(() => {})
    const doc = copyOf(board.doc)
    const project = await createProject(name)
    const result = await request("/studio/canvases/" + project.id, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, document: doc, revision: project.revision }),
    })
    await activate({ ...project, document: doc, revision: result.revision })
    status("Saved a separate copy.")
  })
}
function addObject(info, at) {
  return { id: uid(), ...info, x: at.x - info.w / 2, y: at.y - info.h / 2 }
}
async function importFiles(files, point) {
  let n = 0
  for (const file of files) {
    if (
      !(file.type
        ? ["image/png", "image/jpeg", "image/webp"].includes(file.type)
        : /\.(png|jpe?g|webp)$/i.test(file.name))
    )
      throw new Error("Choose a PNG, JPEG or WebP image.")
    if (file.size >= 64 * 1024 * 1024) throw new Error("Choose an image smaller than 64 MB.")
    const form = new FormData()
    form.set("image", file, file.name || "Pasted image.png")
    status("Adding image…")
    const asset = await request("/studio/assets", { method: "POST", body: form })
    await board.image(asset.url)
    const empty = !board.doc.objects.length
    checkpoint()
    const obj = addObject(
      {
        name: file.name || "Pasted image",
        src: asset.url,
        asset: asset.id,
        w: asset.width,
        h: asset.height,
      },
      { x: point.x + (n * 24) / board.camera.z, y: point.y + (n * 24) / board.camera.z },
    )
    board.doc.objects.push(obj)
    board.settle([obj])
    if (empty) board.fit(obj)
    board.select([obj.id])
    changed()
    n++
  }
  board.el.focus({ preventScroll: true })
  status("Type a split prompt, or press Enter for an automatic split.")
}
async function example() {
  const empty = !board.doc.objects.length
  const room = {
    id: uid(),
    name: "Room study",
    src: "/room-study.png",
    example: true,
    w: 576,
    h: 416,
  }
  const beach = { id: uid(), name: "Shoreline", src: "/sample/shoreline.jpg", w: 583, h: 388 }
  const c = empty ? { x: 0, y: 0 } : board.last || board.center(),
    phone = board.el.clientWidth < 560
  Object.assign(room, { x: c.x, y: c.y })
  Object.assign(beach, { x: c.x + (phone ? 42 : 699), y: c.y + (phone ? 518 : 94) })
  await Promise.all([board.image(room.src), board.image(beach.src)])
  checkpoint()
  board.doc.objects.push(room, beach)
  board.fit(bounds([room, beach]))
  board.select([room.id])
  changed()
  board.el.focus({ preventScroll: true })
  status("Press Enter to try the prepared six-layer split.")
}
function makeFrame() {
  const b = bounds(board.items)
  if (!b) throw new Error("Select the objects to frame.")
  checkpoint()
  const frame = {
    id: uid(),
    name: "Frame " + (board.doc.frames.length + 1),
    members: [...board.selected],
    ...b,
  }
  board.doc.frames.push(frame)
  board.select([...board.selected], frame.id)
  changed()
  status("Double-click the frame name to focus. Enter exports it.")
}
function remove() {
  if (!board.selection) return
  if (!board.frame && board.items.some((o) => o.pending))
    throw new Error("Cancel the split before removing this image.")
  checkpoint()
  if (board.frame) board.doc.frames = board.doc.frames.filter((f) => f.id !== board.frame)
  else board.doc.objects = board.doc.objects.filter((o) => !board.selected.includes(o.id))
  board.select()
  changed()
}
function reorder(front) {
  const selected = board.items
  const others = board.doc.objects.filter((o) => !board.selected.includes(o.id))
  checkpoint()
  board.doc.objects = front ? [...others, ...selected] : [...selected, ...others]
  changed()
}
function capture() {
  if (!board.selection) throw new Error("Select something to copy.")
  const partial = new Set(board.doc.objects.filter(o => !board.selected.includes(o.id)).map(o => o.stack))
  const objects = board.items.map((o) => {
    const item = { ...o }
    if (item.stack && partial.has(item.stack)) item.stack = null
    delete item.pending
    delete item.started
    return item
  })
  return copyOf({ objects, frame: board.currentFrame || null, box: board.selection })
}
async function place(packet, at) {
  await Promise.all(packet.objects.map((o) => board.image(o.src, !!o.crop)))
  const dx = at.x - packet.box.x - packet.box.w / 2,
    dy = at.y - packet.box.y - packet.box.h / 2
  const shifted = (o) => ({ ...o, id: uid(), x: o.x + dx, y: o.y + dy })
  checkpoint()
  const objects = packet.objects.map(shifted),
    f = packet.frame && shifted(packet.frame)
  const stacks = new Map()
  for (const o of objects) {
    if (o.stack) {
      if (!stacks.has(o.stack)) stacks.set(o.stack, uid())
      o.stack = stacks.get(o.stack)
    } else if (o.crop) o.stack = null
  }
  board.doc.objects.push(...objects)
  if (f) {
    f.members = objects.map((o) => o.id)
    board.doc.frames.push(f)
  } else board.settle(objects)
  board.select(
    objects.map((o) => o.id),
    f?.id,
  )
  changed()
}
function pastePoint(packet) {
  if (board.last && !packet.objects.some((o) => board.selected.includes(o.id))) return board.last
  return nearSelection()
}
function nearSelection() {
  const b = board.selection
  return b
    ? { x: b.x + b.w / 2 + 20 / board.camera.z, y: b.y + b.h / 2 + 20 / board.camera.z }
    : board.last || board.center()
}
const marker = "Ming Layer Studio selection "
function remember() {
  const packet = { id: uid(), ...capture() }
  clipboard = packet
  try {
    localStorage.setItem("ming.clip", JSON.stringify(packet))
  } catch {}
  return packet
}
function remembered() {
  try {
    return JSON.parse(localStorage.getItem("ming.clip")) || clipboard
  } catch {
    return clipboard
  }
}
function selectionName() {
  return board.currentFrame?.name || board.items[0]?.name || "Selection"
}
function download(url, name) {
  const a = document.createElement("a")
  a.href = url
  a.download = name
  document.body.append(a)
  a.click()
  a.remove()
}
function filename(name) {
  return name.replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[^\p{L}\p{N}\s._-]/gu, "_") + ".png"
}
function preview(blob, name) {
  if (previewUrl) URL.revokeObjectURL(previewUrl)
  previewUrl = URL.createObjectURL(blob)
  $("png-name").textContent = name
  $("png-preview").src = previewUrl
  $("png-link").href = previewUrl
  $("png-link").download = filename(name)
  $("png").showModal()
}
function markSystemClipboard(packet) {
  // A native copy event can write text inside launchers that restrict the async image clipboard.
  const mark = (e) => {
    e.preventDefault()
    e.stopImmediatePropagation()
    e.clipboardData?.setData("text/plain", marker + packet.id)
  }
  document.addEventListener("copy", mark, true)
  try {
    document.execCommand("copy")
  } finally {
    document.removeEventListener("copy", mark, true)
  }
}
async function copySelection(showFallback = true, packet = remember(), marked = false) {
  if (!marked) markSystemClipboard(packet)
  const name = selectionName(),
    png = board.bitmap()
  if (navigator.clipboard?.write && window.ClipboardItem) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "image/png": png,
          "text/plain": new Blob([marker + packet.id], { type: "text/plain" }),
        }),
      ])
      status("Copied. Paste on a canvas or into another app.")
      return
    } catch {}
  }
  if (showFallback) preview(await png, name)
  else await png
  status("Copied within the studio.")
}
async function paste() {
  const saved = remembered()
  if (navigator.clipboard?.read) {
    try {
      const entries = await navigator.clipboard.read()
      for (const item of entries) {
        const tag = item.types.includes("text/plain")
          ? await (await item.getType("text/plain")).text()
          : ""
        if (saved && tag === marker + saved.id) {
          await place(saved, pastePoint(saved))
          return
        }
        const type = item.types.find((t) => ["image/png", "image/jpeg", "image/webp"].includes(t))
        if (type) {
          const blob = await item.getType(type)
          await importFiles(
            [new File([blob], "Pasted image", { type })],
            board.last || board.center(),
          )
          return
        }
      }
    } catch {}
  }
  if (saved) {
    await place(saved, pastePoint(saved))
    return
  }
  throw new Error("Use your device’s Paste command or drop an image.")
}
function actions() {
  const list = [],
    add = (name, fn, aliases = []) => list.push({ name, fn, aliases })
  const item = board.items.length === 1 ? board.items[0] : null
  if (item && !board.frame && !item.pending) {
    add("split into layers", () => openSplit(item), [
      "split",
      "separate",
      "separate layers",
    ])
    if (item.example)
      add("run live split", () => {
        const draft = splitDraft(item)
        const count = requestedLayers(draft.prompt)?.count ?? draft.count
        return splits.start(item, { ...draft, count }, config, true)
      }, [
        "run split",
      ])
  }
  if (item?.pending) add("cancel split", () => splits.cancel(item))
  if (board.selection) {
    if (!board.frame) add("create frame", makeFrame, ["frame"])
    add(
      "export png",
      async () => {
        const name = selectionName(),
          url = URL.createObjectURL(await board.bitmap())
        download(url, filename(name))
        setTimeout(() => URL.revokeObjectURL(url), 60000)
        status("Exported PNG.")
      },
      ["export"],
    )
    add("copy layer", copySelection, ["copy", "copy selection"])
    add("duplicate", () => place(capture(), nearSelection()))
    add("send to back", () => reorder(false), ["use as background", "background"])
    add("bring to front", () => reorder(true))
    if (item?.crop) add("download original layer", () => download(item.src, filename(item.name)))
    const jobs = new Set(board.items.map((o) => o.job))
    if (jobs.size === 1 && board.items[0]?.job)
      add(
        "download layers",
        () => download("/studio/jobs/" + board.items[0].job + "/layers.zip", "ming-layers.zip"),
        ["zip"],
      )
    add("new canvas from selection", () => createDialog(true))
    if (board.frame)
      add("rename frame", () => {
        const f = board.currentFrame
        nameDialog("Rename frame", f.name, (name) => {
          checkpoint()
          f.name = name
          changed()
        })
      })
    add("delete", remove, ["remove"])
  }
  add("paste", paste)
  add("add image", () => $("file").click(), ["import"])
  add("new canvas", () => createDialog())
  add("open canvas", openPicker, ["canvases", "switch canvas"])
  add("rename canvas", () =>
    nameDialog("Rename canvas", store.project.name, (name) => {
      store.project.name = name
      changed()
    }),
  )
  add("save a copy", saveCopy, ["save copy"])
  add(
    "fit canvas",
    () => {
      board.fit(bounds([...board.doc.objects, ...board.doc.frames]))
      board.draw()
      changed()
    },
    ["fit", "zoom to fit"],
  )
  if (undo.length) add("undo", () => restoreHistory(undo, redo))
  if (redo.length) add("redo", () => restoreHistory(redo, undo))
  add("room study", example)
  add("engine status", async () => {
    const h = await request("/studio/health")
    status(h.device + (h.memory_profile === "offload" ? " · CPU offload" : " · Local inference"))
  })
  return list
}
const run = attempt(async (value) => {
  const text = (value.trim() || defaultCommand()).toLowerCase()
  const action = actions().find((a) => a.name === text || a.aliases.includes(text))
  if (!action) {
    showCommands(value)
    throw new Error("Choose a command for the current selection.")
  }
  dismiss()
  board.el.focus({ preventScroll: true })
  await action.fn()
})
$("command").onsubmit = (e) => {
  e.preventDefault()
  if (splitImage()) submitSplit()
  else run($("query").value)
}
promptField.oninput = () => editDraft({ prompt: promptField.value })
promptField.onkeydown = (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    $("command").requestSubmit()
  }
}
$("count").onchange = () => {
  const count = Number($("count").value)
  const prompt = promptField.value
  const mention = requestedLayers(prompt)
  editDraft({ count, prompt: mention
    ? prompt.slice(0, mention.start) + count + prompt.slice(mention.end)
    : prompt })
}
$("resolution").onchange = () => editDraft({ resolution: Number($("resolution").value) })
$("query").onfocus = () => {
  menu = true
  suggest()
}
$("query").oninput = suggest
$("commands").onclick = () => showCommands()
$("choose").onclick = () => $("file").click()
$("browse").onclick = attempt(openPicker)
$("new-project").onclick = () => createDialog()
$("example").onclick = attempt(example)
$("file").onchange = attempt(async (e) => {
  const files = [...e.target.files]
  e.target.value = ""
  await importFiles(files, board.last || board.center())
})
$("name-form").onsubmit = (e) => {
  e.preventDefault()
  const name = $("name").value.trim()
  if (name)
    attempt(async () => {
      await namingAction(name)
      $("naming").close()
    })()
}
document
  .querySelectorAll("[data-close]")
  .forEach((b) => (b.onclick = () => b.closest("dialog").close()))
$("studio").ondragover = (e) => {
  if (e.dataTransfer.types.includes("Files")) e.preventDefault()
}
$("studio").ondrop = (e) => {
  e.preventDefault()
  if (enabled()) attempt(importFiles)([...e.dataTransfer.files], board.world(board.local(e)))
}
document.addEventListener("copy", (e) => {
  if (
    !enabled() ||
    editable(e.target) ||
    document.querySelector("dialog[open]") ||
    !board.selection
  )
    return
  const packet = remember()
  e.clipboardData?.setData("text/plain", marker + packet.id)
  e.preventDefault()
  copySelection(false, packet, true).catch((err) => status(err.message, true))
})
document.addEventListener("paste", (e) => {
  if (!enabled() || editable(e.target) || document.querySelector("dialog[open]")) return
  clearTimeout(pasteTimer)
  const saved = remembered(),
    tag = e.clipboardData?.getData("text/plain"),
    files = [...(e.clipboardData?.files || [])]
  if (saved && tag === marker + saved.id) {
    e.preventDefault()
    attempt(place)(saved, pastePoint(saved))
  } else if (files.length) {
    e.preventDefault()
    attempt(importFiles)(files, board.last || board.center())
  } else if (saved && !tag) {
    e.preventDefault()
    attempt(place)(saved, pastePoint(saved))
  }
})
function nudge(dx, dy) {
  checkpoint()
  for (const o of [...board.items, ...(board.currentFrame ? [board.currentFrame] : [])]) {
    o.x += dx
    o.y += dy
  }
  if (!board.frame) board.settle(board.items)
  changed()
}
document.addEventListener("keydown", (e) => {
  if (!enabled() || e.isComposing || document.querySelector("dialog[open]")) return
  if (layerPicker.open && e.key === "Escape") {
    const trigger = layerPicker.buttons.get(layerPicker.open)
    layerPicker.close()
    board.draw()
    trigger?.focus({ preventScroll: true })
    return
  }
  if (e.key === "Escape") {
    dismiss()
    board.el.focus()
    board.select()
    return
  }
  if (editable(e.target) || e.target.closest("#layer-picker, #layer-badges")) return
  const mod = e.ctrlKey || e.metaKey,
    k = e.key.toLowerCase()
  if (mod) {
    if (k === "c" && board.selection && navigator.clipboard?.write && window.ClipboardItem) {
      e.preventDefault()
      copySelection(false).catch((err) => status(err.message, true))
    }
    if (k === "z") {
      e.preventDefault()
      attempt(restoreHistory)(e.shiftKey ? redo : undo, e.shiftKey ? undo : redo)
    }
    if (k === "d" && board.selection) {
      e.preventDefault()
      run("duplicate")
    }
    if (k === "v" && remembered()) {
      clearTimeout(pasteTimer)
      pasteTimer = setTimeout(() => {
        const packet = remembered()
        if (enabled() && packet) attempt(place)(packet, pastePoint(packet))
      }, 300)
    }
    if (k === "a") {
      e.preventDefault()
      board.select(board.doc.objects.map((o) => o.id))
    }
    return
  }
  if (e.altKey) return
  if (k === " " && e.target === board.el) {
    e.preventDefault()
    board.space = true
    return
  }
  if (k === "tab" && e.target === board.el && board.doc.objects.length && !e.shiftKey) {
    const index = board.doc.objects.findIndex((o) => o.id === board.selected.at(-1))
    if (index < board.doc.objects.length - 1) {
      e.preventDefault()
      board.select([board.doc.objects[index + 1].id])
    }
    return
  }
  if (k === "enter" && e.target === board.el) {
    e.preventDefault()
    if (splitImage()) submitSplit()
    else if (board.selection) run("")
    else showCommands()
    return
  }
  if (k === "delete" || k === "backspace") {
    if (board.selection) {
      e.preventDefault()
      run("delete")
    }
    return
  }
  const move = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] }[k]
  if (move && board.selection) {
    e.preventDefault()
    nudge(...move.map((v) => v * (e.shiftKey ? 10 : 1)))
    return
  }
  if (k !== "/" && e.key.length === 1 && e.target === board.el && splitImage()) {
    e.preventDefault()
    promptField.focus()
    promptField.setRangeText(e.key, promptField.value.length, promptField.value.length, "end")
    editDraft({ prompt: promptField.value })
  } else if (k === "/" || (/^[a-z]$/i.test(e.key) && e.target === board.el)) {
    e.preventDefault()
    showCommands(k === "/" ? "" : e.key)
  }
})
window.addEventListener("keyup", (e) => {
  if (e.key === " ") board.space = false
})
window.addEventListener("blur", () => {
  board.space = false
})
window.addEventListener("beforeunload", (e) => {
  if (store.dirty || busy) {
    e.preventDefault()
    e.returnValue = ""
  }
})
document.addEventListener("visibilitychange", () => {
  if (document.hidden) store.flush().catch(() => {})
})
async function init() {
  const [presets, projects] = await Promise.all([
    request("/presets.json"),
    request("/studio/canvases"),
  ])
  config = presets.example
  const requested = new URLSearchParams(location.search).get("canvas")
  const requestedExists = projects.some((p) => p.id === requested)
  const id = requestedExists ? requested : projects[0]?.id
  const project = id
    ? await request("/studio/canvases/" + id)
    : await createProject("Untitled canvas")
  splits = new Splits(board, { active: enabled, changed, checkpoint, status })
  await activate(project)
  if (requested && !requestedExists)
    status("That saved canvas is unavailable. Use Open canvas to choose another.", true)
  let last
  try {
    last = JSON.parse(localStorage.getItem("ming.last"))
  } catch {}
  if (!requested && !board.doc.objects.length && last?.id) {
    try {
      const job = await request("/studio/jobs/" + last.id)
      const src =
        "/view?" +
        new URLSearchParams({ type: "input", subfolder: "studio", filename: job.id + ".png" })
      const { im } = await board.image(src),
        s = last.settings || {}
      const obj = {
        id: uid(),
        name: s.fileName || "Room study",
        src,
        sourceJob: job.id,
        pending: job.id,
        started: last.started,
        w: im.naturalWidth,
        h: im.naturalHeight,
        x: 0,
        y: 0,
      }
      board.doc.objects.push(obj)
      obj.split = {
        count: Number(s.count) || 6,
        resolution: Number(s.resolution) || 512,
        prompt: s.plan || "",
      }
      board.fit(obj)
      board.select([obj.id])
      changed()
      await store.flush()
      localStorage.removeItem("ming.last")
      splits.poll()
    } catch {
      status("The previous run could not be restored. Your saved files remain in the studio.", true)
    }
  }
}
init().catch((err) => status(err.message + " Reopen the studio to retry.", true))
