import { uid } from "./board.js"
import { request } from "./projects.js"

const smallNumbers = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ")
const tens = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ")
const numberPhrase = [
  "(?:[+-]?\\d+(?:\\.\\d+)?)",
  `(?:${tens.join("|")})(?:[- ](?:${smallNumbers.slice(1, 10).join("|")}))?`,
  ...smallNumbers,
].join("|")
const layerNumber = new RegExp(
  `(?:\\bnumber of layers\\s*[:=]\\s*(${numberPhrase})\\b|(?<![\\w.])(${numberPhrase})\\s+(?:(?:separate|editable|distinct|transparent)\\s+)?layers?\\b)`, "i",
)

export function requestedLayers(prompt) {
  const match = layerNumber.exec(prompt)
  if (!match) return null
  const literal = match[1] ?? match[2]
  const start = match.index + match[0].indexOf(literal)
  const [first, unit] = literal.toLowerCase().split(/[- ]/)
  const count = Number.isFinite(Number(literal)) ? Number(literal)
    : tens.includes(first) ? (tens.indexOf(first) + 2) * 10 + (unit ? smallNumbers.indexOf(unit) : 0)
    : smallNumbers.indexOf(first)
  return { count, start, end: start + literal.length }
}

export class Splits {
  constructor(board, events) {
    this.board = board
    this.events = events
    this.client = uid()
    this.started = new Map()
    this.openSocket()
    this.interval = setInterval(() => this.poll(), 1800)
  }
  openSocket() {
    if (this.socket?.readyState < 2) return
    const url = new URL("/ws", location.href)
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:"
    url.searchParams.set("clientId", this.client)
    this.socket = new WebSocket(url)
    this.socket.onmessage = (e) => {
      if (typeof e.data !== "string") return
      const { type, data } = JSON.parse(e.data)
      if (!data?.prompt_id || !this.board.doc.objects.some((o) => o.pending === data.prompt_id))
        return
      const stages = {
        49: "Preparing image",
        74: "Resizing image",
        23: "Loading text encoder",
        57: "Encoding instructions",
        1: "Loading model",
        3: "Separating layers",
        15: "Decoding PNG layers",
        16: "Saving layers",
      }
      const label =
        type === "progress"
          ? "Splitting · " + data.value + "/" + data.max
          : type === "executing"
            ? stages[data.node]
            : null
      if (label) {
        this.started.set(data.prompt_id, label)
        this.board.progress.set(data.prompt_id, label)
        this.board.draw()
      }
    }
  }
  async start(source, settings, config, force) {
    if (!source || source.pending) throw new Error("Select an image to split.")
    const prepared =
      source.example &&
      !force &&
      settings.count === 6 &&
      settings.resolution === 512 &&
      !settings.prompt.trim()
    if (prepared) {
      const images = config.names.map((name, i) => ({
        name,
        url: "/sample/layer_0" + (i + 1) + ".png",
      }))
      await this.finish(source, { images }, true)
      return
    }
    const form = new FormData()
    form.set("client_id", this.client)
    form.set("layers", settings.count)
    form.set("resolution", settings.resolution)
    if (settings.prompt.trim()) form.set("prompt", settings.prompt.trim())
    if (source.asset && !source.crop) form.set("asset", source.asset)
    else if (source.example) {
      form.set("example", "room-study")
      form.set("seed", "42")
    } else if (source.sourceJob) form.set("source_job", source.sourceJob)
    else {
      const blob = source.crop ? await this.board.bitmap() : await (await fetch(source.src)).blob()
      form.set("image", blob, "canvas-image.png")
    }
    this.openSocket()
    const result = await request("/studio/jobs", { method: "POST", body: form })
    source.pending = result.id
    source.started = Date.now()
    this.events.changed()
    this.events.status("Split queued. You can keep editing.")
    this.poll()
  }
  async finish(source, result, prepared = false) {
    const doc = this.board.doc
    const crops = await Promise.all(
      result.images.map(async (layer) => ({
        layer,
        item: await this.board.image(layer.url, true),
      })),
    )
    const at = doc.objects.indexOf(source)
    if (doc !== this.board.doc || at < 0 || (!prepared && !this.events.active())) return
    delete source.pending
    delete source.started
    this.events.checkpoint()
    const stack = uid()
    const layers = crops.map(({ layer, item }, i) => {
      const [x, y, w, h] = item.box,
        sx = source.w / item.im.naturalWidth,
        sy = source.h / item.im.naturalHeight
      return {
        id: uid(),
        name: layer.name,
        src: layer.url,
        crop: item.box,
        stack,
        x: source.x + x * sx,
        y: source.y + y * sy,
        w: w * sx,
        h: h * sy,
        base: crops.length > 1 && i === crops.length - 1,
        job: result.id,
      }
    })
    const selected = this.board.selected.includes(source.id) && !this.board.frame
    doc.objects.splice(at, 1, ...[...layers].reverse())
    for (const f of doc.frames)
      if (f.members?.includes(source.id))
        f.members = f.members.flatMap((id) => (id === source.id ? layers.map((l) => l.id) : [id]))
    if (selected && this.board.selected.length === 1) this.board.select()
    else
      this.board.selected = this.board.selected.flatMap((id) =>
        id === source.id ? layers.map((l) => l.id) : [id],
      )
    this.board.reveal(layers.filter((o) => !o.base).map((o) => o.id))
    this.events.changed()
    this.events.status(
      (prepared ? "Example · " : "") +
        layers.length +
        (layers.length === 1 ? " layer ready." : " layers ready.") +
        " Drag a layer out to copy it.",
    )
  }
  async poll() {
    if (this.polling || !this.events.active()) return
    const doc = this.board.doc,
      sources = doc.objects.filter((o) => o.pending)
    if (!sources.length) return
    this.polling = true
    try {
      this.openSocket()
      for (const source of sources) {
        const id = source.pending
        try {
          const data = await request("/studio/jobs/" + id)
          if (
            !this.events.active() ||
            this.board.doc !== doc ||
            !doc.objects.includes(source) ||
            source.pending !== id
          )
            continue
          if (data.state === "done") {
            await this.finish(source, data)
            this.started.delete(id)
            continue
          }
          if (["error", "interrupted"].includes(data.state))
            throw Object.assign(new Error(data.error || "Split interrupted."), { terminal: true })
          const elapsed = Math.max(
            0,
            Math.floor((Date.now() - (source.started || Date.now())) / 1000),
          )
          const label =
            (this.started.get(id) || (data.state === "queued" ? "Queued" : "Splitting…")) +
            " · " +
            Math.floor(elapsed / 60) +
            ":" +
            String(elapsed % 60).padStart(2, "0")
          this.board.progress.set(id, label)
          this.board.draw()
        } catch (err) {
          if (this.board.doc !== doc || !doc.objects.includes(source)) continue
          if (err.terminal || err.status === 404) {
            delete source.pending
            delete source.started
            this.events.changed()
            this.events.status(err.message, true)
          } else {
            this.board.progress.set(id, "Reconnecting…")
            this.board.draw()
          }
        }
      }
    } finally {
      this.polling = false
    }
  }
  async cancel(source) {
    await request("/api/jobs/" + source.pending + "/cancel", { method: "POST" })
    this.events.status("Cancellation requested.")
  }
}
