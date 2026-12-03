import { restoreLayerStacks } from "./layer-picker.js"

// All geometry is in document pixels. The camera only affects the viewport.
export const uid = () =>
  [...crypto.getRandomValues(new Uint32Array(4))]
    .map((n) => n.toString(16).padStart(8, "0"))
    .join("")
const clamp = (n, low, high) => Math.max(low, Math.min(n, high))
const contains = (a, p) => p.x >= a.x && p.x <= a.x + a.w && p.y >= a.y && p.y <= a.y + a.h
const encloses = (a, b) => contains(a, b) && contains(a, { x: b.x + b.w, y: b.y + b.h })
const intersects = (a, b) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
export function bounds(items) {
  if (!items.length) return null
  const x = Math.min(...items.map((o) => o.x)),
    y = Math.min(...items.map((o) => o.y))
  return {
    x,
    y,
    w: Math.max(...items.map((o) => o.x + o.w)) - x,
    h: Math.max(...items.map((o) => o.y + o.h)) - y,
  }
}
export function newDocument() {
  return { objects: [], frames: [], settings: { count: 6, resolution: 512, plan: "" } }
}

export class Board {
  constructor(element, callbacks) {
    this.el = element
    this.ctx = element.getContext("2d")
    this.events = callbacks
    this.images = new Map()
    this.doc = newDocument()
    this.selected = []
    this.frame = null
    this.camera = { x: 0, y: 0, z: 1 }
    this.space = false
    this.last = null
    this.progress = new Map()
    this.bind()
    new ResizeObserver(() => this.resize()).observe(element)
  }
  async image(src, mask = false) {
    if (
      !src.startsWith("/") ||
      src.startsWith("//") ||
      new URL(src, location.href).origin !== location.origin
    )
      throw new Error("This image does not belong to this studio.")
    let item = this.images.get(src)
    if (!item) {
      const im = new Image()
      im.src = src
      item = { im, promise: im.decode() }
      this.images.set(src, item)
    }
    try {
      await item.promise
    } catch {
      if (this.images.get(src) === item) this.images.delete(src)
      throw new Error("Could not open the saved image.")
    }
    if (mask && !item.alpha) {
      const w = item.im.naturalWidth,
        h = item.im.naturalHeight
      const c = document.createElement("canvas")
      c.width = w
      c.height = h
      const ctx = c.getContext("2d", { willReadFrequently: true })
      ctx.drawImage(item.im, 0, 0)
      const pixels = ctx.getImageData(0, 0, w, h).data,
        alpha = new Uint8Array(w * h)
      let l = w,
        t = h,
        r = -1,
        b = -1
      for (let i = 0; i < alpha.length; i++) {
        const a = pixels[i * 4 + 3]
        alpha[i] = a
        if (a < 24) continue
        const x = i % w,
          y = Math.floor(i / w)
        l = Math.min(l, x)
        r = Math.max(r, x)
        t = Math.min(t, y)
        b = Math.max(b, y)
      }
      l = Math.max(0, l - 3)
      t = Math.max(0, t - 3)
      r = Math.min(w, r + 4)
      b = Math.min(h, b + 4)
      item.box = r > l && b > t ? [l, t, r - l, b - t] : [0, 0, w, h]
      item.alpha = alpha
    }
    return item
  }
  async load(doc) {
    restoreLayerStacks(doc.objects)
    this.doc = doc
    this.selected = []
    this.frame = null
    this.last = null
    this.drag = null
    this.hovered = this.pickedLayer = null
    this.focused = null
    this.images.clear()
    this.progress.clear()
    this.fit(doc.view ? null : bounds(doc.objects))
    if (
      doc.view &&
      (!doc.viewport ||
        (Math.abs(doc.viewport.w - this.el.clientWidth) < 80 &&
          Math.abs(doc.viewport.h - this.el.clientHeight) < 100))
    )
      this.camera = { ...doc.view }
    else this.fit(bounds([...doc.objects, ...doc.frames]))
    this.draw()
    const failed = await Promise.allSettled(doc.objects.map((o) => this.image(o.src, !!o.crop)))
    this.draw()
    if (failed.some((x) => x.status === "rejected"))
      this.events.status("A saved image is unavailable.", true)
  }
  get currentFrame() {
    return this.doc.frames.find((f) => f.id === this.frame)
  }
  members(frame) {
    return this.doc.objects.filter((o) =>
      frame.members ? frame.members.includes(o.id) : encloses(frame, o),
    )
  }
  settle(items) {
    for (const f of this.doc.frames) {
      const ids = new Set(this.members(f).map((o) => o.id))
      for (const o of items) {
        if (contains(f, { x: o.x + o.w / 2, y: o.y + o.h / 2 })) ids.add(o.id)
        else if (!intersects(f, o)) ids.delete(o.id)
      }
      f.members = [...ids]
    }
  }
  get items() {
    return this.doc.objects.filter((o) => this.selected.includes(o.id))
  }
  get selection() {
    return this.currentFrame || bounds(this.items)
  }
  select(ids = [], frame = null) {
    this.hovered = this.pickedLayer = null
    this.selected = ids
    this.frame = frame
    this.draw()
  }
  fit(b) {
    const w = this.el.clientWidth,
      h = this.el.clientHeight
    if (!b) {
      this.camera = { x: w / 2, y: h / 2, z: 1 }
      return
    }
    const pad = Math.min(w * 0.07, 64),
      z = clamp(
        Math.min(
          (w - pad * 2) / Math.max(b.w, 1),
          (h - Math.min(150, h * 0.28)) / Math.max(b.h, 1),
        ),
        0.015,
        4,
      )
    this.camera = { z, x: (w - b.w * z) / 2 - b.x * z, y: (h - b.h * z) / 2 - b.y * z - 10 }
  }
  screen(p) {
    const { x, y, z } = this.camera
    return { x: p.x * z + x, y: p.y * z + y }
  }
  world(p) {
    const { x, y, z } = this.camera
    return { x: (p.x - x) / z, y: (p.y - y) / z }
  }
  center() {
    return this.world({ x: this.el.clientWidth / 2, y: this.el.clientHeight / 2 })
  }
  resize() {
    const r = Math.min(devicePixelRatio || 1, 2),
      w = this.el.clientWidth,
      h = this.el.clientHeight
    if (this.size) {
      this.camera.x += (w - this.size.w) / 2
      this.camera.y += (h - this.size.h) / 2
    }
    this.size = { w, h }
    this.el.width = Math.round(w * r)
    this.el.height = Math.round(h * r)
    this.draw()
  }
  reveal(ids) {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return
    this.revealing = { ids: new Set(ids), since: performance.now() }
    const tick = () => {
      if (!this.revealing) return
      if (performance.now() - this.revealing.since >= 440) this.revealing = null
      this.draw()
      if (this.revealing) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }
  paint(ctx, o, x, y, scale) {
    const im = this.images.get(o.src)?.im
    if (!im?.complete || !im.naturalWidth) {
      ctx.fillStyle = "#e6e5e0"
      ctx.fillRect(x, y, o.w * scale, o.h * scale)
      return
    }
    const crop = o.crop || [0, 0, im.naturalWidth, im.naturalHeight]
    ctx.drawImage(im, ...crop, x, y, o.w * scale, o.h * scale)
  }
  outline(o) {
    const item = this.images.get(o.src)
    if (!item?.alpha) return false
    const [x, y, w, h] = o.crop, stride = item.im.naturalWidth
    if (!item.edge) {
      // Trace each continuous run of mask edges once, in source-image pixels.
      const path = new Path2D()
      const solid = (col, row) => col >= 0 && row >= 0 && col < stride &&
        row < item.im.naturalHeight && item.alpha[row * stride + col] > 32
      for (let row = y; row <= y + h; row++) {
        let start = -1
        for (let col = x; col <= x + w; col++) {
          const edge = col < x + w && solid(col, row - 1) !== solid(col, row)
          if (edge && start < 0) start = col
          if (!edge && start >= 0) {
            path.moveTo(start, row)
            path.lineTo(col, row)
            start = -1
          }
        }
      }
      for (let col = x; col <= x + w; col++) {
        let start = -1
        for (let row = y; row <= y + h; row++) {
          const edge = row < y + h && solid(col - 1, row) !== solid(col, row)
          if (edge && start < 0) start = row
          if (!edge && start >= 0) {
            path.moveTo(col, start)
            path.lineTo(col, row)
            start = -1
          }
        }
      }
      item.edge = path
    }
    const p = this.screen(o), sx = o.w * this.camera.z / w, sy = o.h * this.camera.z / h
    const ctx = this.ctx
    ctx.save()
    ctx.translate(p.x, p.y)
    ctx.scale(sx, sy)
    ctx.translate(-x, -y)
    ctx.lineWidth = 2 / Math.sqrt(sx * sy)
    ctx.lineCap = "round"
    ctx.strokeStyle = "#3159e7"
    ctx.stroke(item.edge)
    ctx.restore()
    return true
  }
  draw() {
    if (!this.size) return
    const { w, h } = this.size,
      ctx = this.ctx,
      { z } = this.camera
    ctx.setTransform(this.el.width / (w || 1), 0, 0, this.el.height / (h || 1), 0, 0)
    ctx.clearRect(0, 0, w, h)
    const step = clamp(25 * z, 15, 32)
    ctx.fillStyle = "#d7d5ce"
    for (let x = ((this.camera.x % step) + step) % step; x < w; x += step)
      for (let y = ((this.camera.y % step) + step) % step; y < h; y += step)
        ctx.fillRect(Math.round(x), Math.round(y), 1.2, 1.2)
    ctx.font = "500 12px Studio,system-ui"
    ctx.lineWidth = 1
    for (const f of this.doc.frames) {
      const p = this.screen(f)
      ctx.fillStyle = "#fff9"
      ctx.fillRect(p.x, p.y, f.w * z, f.h * z)
      ctx.strokeStyle = "#999a96"
      ctx.strokeRect(p.x, p.y, f.w * z, f.h * z)
      ctx.fillStyle = "#575952"
      if (this.frame !== f.id) ctx.fillText(f.name, p.x, p.y - 8)
    }
    for (const o of this.doc.objects) {
      const p = this.screen(o)
      if (p.x > w || p.y > h || p.x + o.w * z < 0 || p.y + o.h * z < 0) continue
      const lift = this.revealing?.ids.has(o.id)
        ? 6 * Math.sin(Math.PI * Math.min(1, (performance.now() - this.revealing.since) / 440))
        : 0
      this.paint(ctx, o, p.x, p.y - lift, z)
      const msg = this.progress.get(o.pending)
      if (o.pending) {
        ctx.fillStyle = "#fff"
        const label = msg || "Splitting…"
        ctx.fillRect(p.x, p.y + o.h * z + 2, ctx.measureText(label).width + 12, 20)
        ctx.fillStyle = "#3159e7"
        ctx.fillText(label, p.x + 5, p.y + o.h * z + 16)
      } else if (
        !o.crop &&
        !this.selected.includes(o.id) &&
        !this.doc.frames.some((f) => encloses(f, o))
      ) {
        ctx.fillStyle = "#565752"
        ctx.fillText(o.name, p.x, p.y - 8)
      }
    }
    const b = this.selection
    if (this.drag?.preview) {
      const p = this.screen(this.drag.preview)
      this.paint(ctx, this.drag.preview, p.x, p.y, z)
    }
    const single = !this.frame && this.selected.length === 1 ? this.items[0] : null
    const hover = this.hovered && this.doc.objects.find(o => o.id === this.hovered)
    if (hover && hover !== single && !this.drag) {
      this.outline(hover)
      const p = this.screen(hover)
      const x = clamp(p.x, 2, Math.max(2, w - ctx.measureText(hover.name).width - 12))
      const y = Math.max(21, p.y - 4)
      ctx.fillStyle = "#294bce"
      ctx.fillRect(x, y - 18, ctx.measureText(hover.name).width + 10, 18)
      ctx.fillStyle = "#fff"
      ctx.fillText(hover.name, x + 5, y - 5)
    }
    if (b && !this.drag?.marquee && !this.drag?.preview) {
      const p = this.screen(b),
        right = p.x + b.w * z,
        bottom = p.y + b.h * z
      ctx.strokeStyle = "#3159e7"
      if (!single?.crop || !this.outline(single)) ctx.strokeRect(p.x, p.y, b.w * z, b.h * z)
      for (const x of [p.x, right])
        for (const y of [p.y, bottom]) {
          ctx.fillStyle = "white"
          ctx.fillRect(x - 2.5, y - 2.5, 5, 5)
          ctx.strokeRect(x - 2.5, y - 2.5, 5, 5)
        }
      const label =
        this.currentFrame?.name ||
        (this.selected.length === 1 ? this.items[0]?.name : this.selected.length + " objects")
      ctx.fillStyle = "#3159e7"
      ctx.fillText(label || "", p.x, p.y - 8)
    }
    if (this.drag?.marquee && this.drag.moved) {
      const { a, b } = this.drag
      ctx.fillStyle = "#3159e718"
      ctx.strokeStyle = "#3159e7"
      ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y)
      ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y)
    }
    this.events.render()
  }
  hit(p) {
    const matches = (o) => {
      if (!contains(o, p)) return false
      const item = this.images.get(o.src)
      if (!o.crop || !item?.alpha) return true
      const [x, y, w, h] = o.crop
      const col = clamp(Math.floor(x + ((p.x - o.x) * w) / o.w), x, x + w - 1),
        row = clamp(Math.floor(y + ((p.y - o.y) * h) / o.h), y, y + h - 1)
      return item.alpha[row * item.im.naturalWidth + col] > 32
    }
    const picked = this.pickedLayer && this.doc.objects.find(o => o.id === this.pickedLayer)
    return picked && matches(picked) ? picked : this.doc.objects.findLast(matches)
  }
  frameAt(p) {
    return this.doc.frames.findLast((f) => {
      const s = this.screen(f)
      return (
        p.x >= s.x - 3 &&
        p.x <= s.x + Math.max(65, f.name.length * 8) &&
        p.y >= s.y - 24 &&
        p.y <= s.y + 3
      )
    })
  }
  focus(f) {
    if (this.focused === f.id) {
      this.fit(bounds([...this.doc.objects, ...this.doc.frames]))
      this.focused = null
    } else {
      this.fit(f)
      this.focused = f.id
    }
    this.select(
      this.members(f).map((o) => o.id),
      f.id,
    )
    this.events.changed()
  }
  zoomAt(p, factor) {
    const src = this.world(p),
      z = clamp(this.camera.z * factor, 0.015, 12)
    this.camera = { x: p.x - src.x * z, y: p.y - src.y * z, z }
    this.draw()
    this.events.changed()
  }
  local(e) {
    const r = this.el.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  bind() {
    const el = this.el
    const touches = new Map()
    let pinch = null
    const touchPair = () => {
      const [a, b] = [...touches.values()]
      return {
        x: (a.x + b.x) / 2,
        y: (a.y + b.y) / 2,
        d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      }
    }
    el.addEventListener(
      "pointerdown",
      (e) => {
        if (e.pointerType !== "touch" || !this.events.enabled()) return
        touches.set(e.pointerId, this.local(e))
        if (touches.size === 2) {
          if (this.drag?.moved && !this.drag.marquee && !this.drag.preview) this.events.changed()
          this.drag = null
          this.draw()
          const pair = touchPair()
          pinch = { anchor: this.world(pair), z: this.camera.z, d: pair.d }
          el.setPointerCapture(e.pointerId)
        }
        if (pinch) e.stopImmediatePropagation()
      },
      true,
    )
    el.addEventListener(
      "pointermove",
      (e) => {
        if (!touches.has(e.pointerId)) return
        touches.set(e.pointerId, this.local(e))
        if (!pinch) return
        e.stopImmediatePropagation()
        if (touches.size < 2) return
        const pair = touchPair(),
          z = clamp((pinch.z * pair.d) / pinch.d, 0.015, 12)
        this.camera = { z, x: pair.x - pinch.anchor.x * z, y: pair.y - pinch.anchor.y * z }
        this.draw()
      },
      true,
    )
    for (const name of ["pointerup", "pointercancel"])
      el.addEventListener(
        name,
        (e) => {
          if (!touches.delete(e.pointerId) || !pinch) return
          e.stopImmediatePropagation()
          if (!touches.size) {
            pinch = null
            this.events.changed()
          }
        },
        true,
      )
    el.addEventListener("pointerdown", (e) => {
      if (e.button === 2 || this.drag || !this.events.enabled()) return
      el.focus({ preventScroll: true })
      this.events.dismiss()
      const p = this.local(e),
        wp = this.world(p),
        panAnywhere = this.space || e.button === 1,
        frame = panAnywhere ? null : this.frameAt(p)
      const b = this.selection,
        corner = b && this.screen({ x: b.x + b.w, y: b.y + b.h })
      const resize =
        !panAnywhere &&
        !e.shiftKey &&
        !frame &&
        this.selected.length === 1 &&
        !this.frame &&
        corner &&
        Math.hypot(p.x - corner.x, p.y - corner.y) < 10
      const hit = panAnywhere || frame || resize ? null : this.hit(wp)
      const background = !panAnywhere && !frame && !resize && !hit
      const marquee = !panAnywhere && !frame && e.shiftKey
      if (frame)
        this.select(
          this.members(frame).map((o) => o.id),
          frame.id,
        )
      else if (hit && !marquee && (!this.selected.includes(hit.id) || this.frame))
        this.select([hit.id])
      this.last = wp
      this.hovered = null
      this.drag = {
        pointer: e.pointerId,
        a: p,
        b: p,
        pan: panAnywhere || (background && !marquee),
        resize,
        marquee,
        background,
        toggle: marquee && hit?.id,
        touchDown: background && e.pointerType === "touch" ? e.timeStamp : null,
        frame: frame && { ...frame },
        camera: { ...this.camera },
        base: this.items.map((o) => ({ ...o })),
        copyLayer: hit?.stack && this.selected.length === 1 && !marquee ? hit : null,
        extra: e.shiftKey ? [...this.selected] : [],
      }
      el.setPointerCapture(e.pointerId)
      e.preventDefault()
    })
    el.addEventListener("pointermove", (e) => {
      const d = this.drag,
        p = this.local(e)
      if (!d) {
        const last = this.world(p)
        this.last = last
        el.style.cursor = e.shiftKey && !this.space ? "crosshair" : "grab"
        const layer = !this.space && !e.shiftKey && e.pointerType !== "touch" ? this.hit(last) : null
        const hovered = layer?.crop ? layer.id : null
        if (hovered !== this.hovered) {
          this.hovered = hovered
          this.draw()
        }
        return
      }
      if (d.pointer !== e.pointerId) return
      d.b = p
      const dx = p.x - d.a.x,
        dy = p.y - d.a.y,
        z = this.camera.z
      if (!d.moved && Math.hypot(dx, dy) < 3) return
      if (!d.moved) {
        d.moved = true
        if (d.touchDown !== null && e.timeStamp - d.touchDown >= 450) {
          d.marquee = true
          d.pan = false
        }
        el.style.cursor = d.marquee ? "crosshair" : "grabbing"
        if (d.copyLayer) {
          d.preview = { ...d.copyLayer, id: uid(), stack: null, base: false }
          delete d.preview.pending
          delete d.preview.started
        } else if (!d.pan && !d.marquee) {
          this.events.checkpoint()
          if (!d.frame && !d.resize) {
            const lifted = this.items.filter((o) => o.crop && !o.base)
            this.doc.objects = [...this.doc.objects.filter((o) => !lifted.includes(o)), ...lifted]
          }
        }
      }
      if (d.pan) {
        this.camera.x = d.camera.x + dx
        this.camera.y = d.camera.y + dy
      } else if (d.preview) {
        d.preview.x = d.copyLayer.x + dx / z
        d.preview.y = d.copyLayer.y + dy / z
      } else if (!d.marquee) {
        for (const before of d.base) {
          const o = this.doc.objects.find((item) => item.id === before.id)
          if (!o) continue
          if (d.resize) {
            const s = Math.max(
              0.02,
              1 + (dx * before.w + dy * before.h) / (z * (before.w ** 2 + before.h ** 2)),
            )
            o.w = before.w * s
            o.h = before.h * s
          } else {
            o.x = before.x + dx / z
            o.y = before.y + dy / z
          }
        }
        if (d.frame) {
          this.currentFrame.x = d.frame.x + dx / z
          this.currentFrame.y = d.frame.y + dy / z
        }
      }
      this.draw()
    })
    const end = (e) => {
      const d = this.drag
      if (!d || e.pointerId !== d.pointer) return
      if (!d.moved && e.type === "pointerup") {
        if (d.toggle)
          this.select(
            this.selected.includes(d.toggle)
              ? this.selected.filter((id) => id !== d.toggle)
              : [...this.selected, d.toggle],
          )
        else if (d.background && !d.marquee) this.select()
      } else if (d.marquee && d.moved && e.type === "pointerup") {
        const a = this.world(d.a),
          b = this.world(d.b),
          rect = {
            x: Math.min(a.x, b.x) - 1 / this.camera.z,
            y: Math.min(a.y, b.y) - 1 / this.camera.z,
            w: Math.abs(b.x - a.x) + 2 / this.camera.z,
            h: Math.abs(b.y - a.y) + 2 / this.camera.z,
          }
        this.selected = [
          ...new Set([
            ...d.extra,
            ...this.doc.objects.filter((o) => encloses(rect, o)).map((o) => o.id),
          ]),
        ]
        this.frame = null
      }
      this.last = this.world(d.b)
      this.drag = null
      if (d.preview && e.type === "pointerup") {
        this.events.checkpoint()
        this.doc.objects.push(d.preview)
        this.select([d.preview.id])
      }
      el.style.cursor = e.shiftKey && !this.space ? "crosshair" : "grab"
      this.draw()
      if (d.moved && !d.marquee && !(d.preview && e.type === "pointercancel")) {
        if (!d.pan && !d.frame) this.settle(this.items)
        this.events.changed()
      }
    }
    el.addEventListener("pointerup", end)
    el.addEventListener("pointercancel", end)
    el.addEventListener("pointerleave", () => {
      if (this.hovered) {
        this.hovered = null
        this.draw()
      }
    })
    el.addEventListener("dblclick", (e) => {
      const p = this.local(e),
        f = this.frameAt(p)
      if (f) this.focus(f)
      else if (!this.hit(this.world(p))) this.events.add()
    })
    // Safari on macOS reports trackpad pinches as gesture events. Touchscreens
    // already have a two-pointer handler; Chromium and Firefox send Ctrl+wheel.
    let gestureZoom = null
    el.addEventListener("gesturestart", (e) => {
      if (touches.size || this.drag || !this.events.enabled()) return
      e.preventDefault()
      gestureZoom = this.camera.z
    }, { passive: false })
    el.addEventListener("gesturechange", (e) => {
      if (gestureZoom === null) return
      e.preventDefault()
      this.zoomAt(this.local(e), (gestureZoom * e.scale) / this.camera.z)
    }, { passive: false })
    el.addEventListener("gestureend", () => { gestureZoom = null })
    el.addEventListener(
      "wheel",
      (e) => {
        if (!this.events.enabled()) return
        e.preventDefault()
        if (this.drag || pinch || gestureZoom !== null) return
        const mode = e.deltaMode
        const dx = e.deltaX * (mode === 1 ? 16 : mode === 2 ? el.clientWidth : 1)
        const dy = e.deltaY * (mode === 1 ? 16 : mode === 2 ? el.clientHeight : 1)
        const p = this.local(e)
        if (e.ctrlKey || e.metaKey) this.zoomAt(p, Math.exp(-clamp(dy, -120, 120) * 0.01))
        else {
          this.camera.x -= dx
          this.camera.y -= dy
          this.events.changed()
        }
        this.last = this.world(p)
      },
      { passive: false },
    )
  }
  async bitmap() {
    const b = this.selection
    if (!b) throw new Error("Select an image or frame first.")
    const list = this.currentFrame ? this.members(this.currentFrame) : this.items
    await Promise.all(list.map((o) => this.image(o.src)))
    const scale = Math.min(
      1,
      8192 / Math.max(1, b.w, b.h),
      Math.sqrt(32000000 / Math.max(1, b.w * b.h)),
    )
    const c = document.createElement("canvas")
    c.width = Math.max(1, Math.round(b.w * scale))
    c.height = Math.max(1, Math.round(b.h * scale))
    const ctx = c.getContext("2d")
    for (const o of list) this.paint(ctx, o, (o.x - b.x) * scale, (o.y - b.y) * scale, scale)
    return new Promise((resolve, reject) =>
      c.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error("PNG export failed."))),
        "image/png",
      ),
    )
  }
}
