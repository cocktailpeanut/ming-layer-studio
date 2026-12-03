"use strict"

const el = (id) => document.getElementById(id)
const clientId =
  sessionStorage.getItem("ming.client") ||
  (crypto.randomUUID ? crypto.randomUUID() : crypto.getRandomValues(new Uint32Array(4)).join("-"))
sessionStorage.setItem("ming.client", clientId)
let presets,
  upload = null,
  restoredSource = null,
  previewUrl = "",
  current = null,
  busy = false,
  submitted = false
let socket,
  lastStep = "",
  pollTimer,
  elapsedTimer,
  sourceVersion = 0,
  retries = 0
let cancelling = false

async function json(url, init) {
  const response = await fetch(url, { cache: "no-store", ...init })
  let data
  try {
    data = await response.json()
  } catch {
    throw new Error("The local engine did not return a response.")
  }
  if (!response.ok)
    throw Object.assign(
      new Error(data.error || "The local engine could not complete the request."),
      { status: response.status },
    )
  return data
}
function showError(message = "") {
  el("error").textContent = message
  el("error").hidden = !message
}
function setStatus(message) {
  el("status-text").textContent = message
}
function lock(value) {
  busy = value
  el("controls").disabled = value
  el("choose").disabled = value
  el("example").disabled = value
}
function duration(ms) {
  const s = Math.floor(ms / 1000)
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0")
}
function setPlan(value) {
  el("plan").value = value
  indicator()
}
function indicator() {
  const n = el("plan")
    .value.split(/\r?\n/)
    .filter((line) => line.trim()).length
  el("plan-indicator").textContent = n ? n + (n === 1 ? " line" : " lines") : "Automatic"
}
function changeCount(delta) {
  const input = el("count")
  input.value = Math.min(32, Math.max(1, (Number(input.value) || 1) + delta))
  countChanged()
}
function countChanged() {
  if (
    !upload &&
    !restoredSource &&
    presets &&
    Number(el("count").value) !== presets.example.plan.length &&
    el("plan").value === presets.example.plan.join("\n")
  )
    setPlan("")
  if (!busy) showError()
}
function resetExample() {
  if (busy || !presets) return
  sourceVersion++
  if (previewUrl) URL.revokeObjectURL(previewUrl)
  upload = null
  restoredSource = null
  previewUrl = ""
  el("file").value = ""
  el("preview").src = "/" + presets.example.file
  el("file-name").textContent = "Room study · example"
  el("dimensions").textContent = presets.example.width + " × " + presets.example.height
  el("example").hidden = true
  el("count").value = presets.example.plan.length
  setPlan(presets.example.plan.join("\n"))
  showError()
}
async function chooseImage(file) {
  if (!file || busy) return
  const supported = file.type
    ? ["image/png", "image/jpeg", "image/webp"].includes(file.type)
    : /\.(png|jpe?g|webp)$/i.test(file.name)
  if (!supported) return showError("Choose a PNG, JPEG or WebP image.")
  if (file.size >= 64 * 1024 * 1024) return showError("Choose an image smaller than 64 MB.")
  const version = ++sourceVersion
  const url = URL.createObjectURL(file)
  const img = new Image()
  img.src = url
  try {
    await img.decode()
    if (version !== sourceVersion || busy) {
      URL.revokeObjectURL(url)
      return
    }
    if (img.naturalWidth * img.naturalHeight > 48000000)
      throw new Error("Choose an image under 48 megapixels.")
    if (previewUrl) URL.revokeObjectURL(previewUrl)
    if (!upload && !restoredSource) setPlan("")
    previewUrl = url
    upload = file
    restoredSource = null
    el("preview").src = url
    el("file-name").textContent = file.name
    el("dimensions").textContent = img.naturalWidth + " × " + img.naturalHeight
    el("example").hidden = false
    showError()
  } catch (err) {
    URL.revokeObjectURL(url)
    showError(err.message || "This image could not be opened.")
  }
}
function bindSocket() {
  if (socket && socket.readyState < 2) return
  socket = new WebSocket(
    (location.protocol === "https:" ? "wss:" : "ws:") +
      "//" +
      location.host +
      "/ws?clientId=" +
      clientId,
  )
  socket.onmessage = (event) => {
    if (typeof event.data !== "string" || !current || !busy) return
    let message
    try {
      message = JSON.parse(event.data)
    } catch {
      return
    }
    const data = message.data || {}
    if (data.prompt_id !== current.id) return
    const stages = {
      49: "Preparing image",
      74: "Resizing source",
      23: "Loading text encoder",
      57: "Encoding layer instructions",
      1: "Loading diffusion model",
      3: "Separating layers",
      15: "Decoding PNG layers",
      75: "Selecting transparent layers",
      16: "Saving PNGs",
    }
    if (message.type === "executing" && stages[data.node]) {
      lastStep = stages[data.node]
      setStatus(lastStep)
    }
    if (message.type === "progress") {
      lastStep = "Sampling step " + data.value + " of " + data.max
      setStatus(lastStep)
      el("progress").hidden = false
      el("progress").max = data.max
      el("progress").value = data.value
    }
  }
  socket.onerror = () => {}
}
function endRun() {
  clearTimeout(pollTimer)
  clearInterval(elapsedTimer)
  lock(false)
  submitted = false
  el("progress").hidden = true
  el("cancel").hidden = true
}
function renderResult(data) {
  const grid = el("gallery")
  grid.replaceChildren()
  for (const [index, layer] of data.images.entries()) {
    const card = document.createElement("article")
    card.className = "layer"
    const photo = document.createElement("a")
    photo.className = "checker"
    photo.href = layer.url
    photo.target = "_blank"
    photo.rel = "noopener"
    const img = document.createElement("img")
    img.src = layer.url
    img.alt = layer.name + " on transparency"
    photo.append(img)
    const foot = document.createElement("div")
    foot.className = "layer-foot"
    const title = document.createElement("span")
    title.textContent = layer.name
    const save = document.createElement("a")
    save.href = layer.url
    save.download = "layer_" + String(index + 1).padStart(2, "0") + ".png"
    save.textContent = "PNG ↓"
    save.setAttribute("aria-label", "Download " + layer.name + " as PNG")
    foot.append(title, save)
    card.append(photo, foot)
    grid.append(card)
  }
  el("result-info").textContent =
    data.layers + " PNGs · " + data.width + " × " + data.height + " · RGBA"
  el("zip").href = data.zip
  el("results").hidden = false
}
async function poll() {
  if (!current || !busy) return
  const id = current.id
  try {
    const data = await json("/studio/jobs/" + id)
    if (current.id !== id) return
    retries = 0
    if (data.state === "done") {
      if (!current.ended) current.ended = Date.now()
      localStorage.setItem("ming.last", JSON.stringify(current))
      el("time").textContent = duration(current.ended - current.started)
      renderResult(data)
      setStatus("Layers ready")
      endRun()
      return
    }
    if (["error", "interrupted"].includes(data.state))
      throw Object.assign(new Error(data.error || "Run interrupted."), { terminal: true })
    setStatus(data.state === "queued" ? "Queued" : lastStep || "Processing image")
    bindSocket()
  } catch (err) {
    if (err.terminal || err.status === 404) {
      endRun()
      localStorage.removeItem("ming.last")
      setStatus(cancelling ? "Run cancelled" : "Run stopped")
      showError(cancelling ? "" : err.message)
      return
    }
    retries++
    setStatus("Reconnecting to the local engine…")
    if (retries >= 8) {
      endRun()
      showError("The local engine is unavailable. Reopen the studio to recover this run.")
      return
    }
  }
  pollTimer = setTimeout(poll, 1700)
}
function follow(run) {
  current = run
  retries = 0
  lastStep = ""
  cancelling = false
  el("cancel").hidden = false
  el("cancel").disabled = false
  lock(true)
  bindSocket()
  el("progress").removeAttribute("value")
  el("progress").hidden = false
  el("time").textContent = duration((run.ended || Date.now()) - run.started)
  clearInterval(elapsedTimer)
  elapsedTimer = setInterval(() => {
    el("time").textContent = duration(Date.now() - run.started)
  }, 1000)
  poll()
}
async function submit(event) {
  event.preventDefault()
  if (submitted || busy || !presets) return
  showError()
  const count = Number(el("count").value)
  const plan = el("plan").value.trim()
  const lines = plan.split(/\r?\n/).filter((line) => line.trim())
  if (plan && lines.length !== count) {
    el("instructions").open = true
    showError(
      "Use one instruction for each of the " + count + " layers, or clear the instructions.",
    )
    el("plan").focus()
    return
  }
  submitted = true
  lock(true)
  setStatus("Submitting image…")
  el("time").textContent = ""
  const form = new FormData()
  form.append("layers", String(count))
  form.append("resolution", document.querySelector('input[name="resolution"]:checked').value)
  form.append("plan", plan)
  form.append("client_id", clientId)
  if (upload) form.append("image", upload, upload.name)
  else if (restoredSource) form.append("source_job", restoredSource.id)
  else {
    form.append("example", "room-study")
    form.append("seed", "42")
  }
  try {
    const data = await json("/studio/jobs", { method: "POST", body: form })
    const run = {
      id: data.id,
      started: Date.now(),
      settings: {
        count,
        resolution: form.get("resolution"),
        plan,
        fileName: upload?.name || restoredSource?.fileName,
        dimensions: el("dimensions").textContent,
      },
    }
    localStorage.setItem("ming.last", JSON.stringify(run))
    el("results").hidden = true
    follow(run)
  } catch (err) {
    endRun()
    setStatus("Ready")
    showError(err.message)
  }
}
el("choose").onclick = () => el("file").click()
el("file").onchange = (event) => chooseImage(event.target.files[0])
el("example").onclick = resetExample
el("minus").onclick = () => changeCount(-1)
el("plus").onclick = () => changeCount(1)
el("count").oninput = countChanged
el("plan").oninput = indicator
el("settings").onsubmit = submit
el("cancel").onclick = async () => {
  if (!current || !busy || cancelling) return
  cancelling = true
  el("cancel").disabled = true
  try {
    await json("/api/jobs/" + current.id + "/cancel", { method: "POST" })
    setStatus("Cancelling run…")
  } catch (err) {
    cancelling = false
    el("cancel").disabled = false
    showError(err.message)
  }
}
el("drop").ondragover = (event) => {
  event.preventDefault()
  if (!busy) el("drop").classList.add("drag")
}
el("drop").ondragleave = () => el("drop").classList.remove("drag")
el("drop").ondrop = (event) => {
  event.preventDefault()
  el("drop").classList.remove("drag")
  chooseImage(event.dataTransfer.files[0])
}
function restoreRun(run) {
  const settings = run.settings
  if (settings) {
    if (settings.fileName) {
      restoredSource = { id: run.id, fileName: settings.fileName }
      const query = new URLSearchParams({
        type: "input",
        subfolder: "studio",
        filename: run.id + ".png",
      })
      el("preview").src = "/view?" + query
      el("file-name").textContent = settings.fileName
      el("dimensions").textContent = settings.dimensions
      el("example").hidden = false
    }
    el("count").value = settings.count
    el("settings").elements.namedItem("resolution").value = settings.resolution
    setPlan(settings.plan)
  }
  follow(run)
}
async function init() {
  lock(true)
  try {
    const [health, config] = await Promise.all([json("/studio/health"), json("/presets.json")])
    presets = config
    el("device").textContent =
      health.device + (health.memory_profile === "offload" ? " · CPU offload" : " · Local")
    el("engine").classList.add("online")
    lock(false)
    resetExample()
    bindSocket()
    let saved
    try {
      saved = JSON.parse(localStorage.getItem("ming.last"))
    } catch {
      localStorage.removeItem("ming.last")
    }
    if (saved && typeof saved.id === "string" && Number.isFinite(saved.started)) restoreRun(saved)
  } catch (err) {
    el("device").textContent = "Engine unavailable"
    el("engine").classList.add("offline")
    showError(err.message + " Reopen the studio after the engine has started.")
  }
}
init()
