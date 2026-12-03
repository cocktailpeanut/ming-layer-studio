export async function request(url, options = {}) {
  const response = await fetch(url, { cache: "no-store", ...options })
  const data = await response.json().catch(() => null)
  if (!response.ok || !data) {
    const message =
      data?.error ||
      (response.status === 404
        ? "This item is unavailable in this studio."
        : "The studio could not complete the request.")
    throw Object.assign(new Error(message), { status: response.status })
  }
  return data
}
export function createProject(name) {
  return request("/studio/canvases", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  })
}

// Serialize saves so a slow request cannot overwrite a later drag or a completed split.
export class CanvasStore {
  constructor(onError) {
    this.onError = onError
    this.generation = 0
    this.saved = 0
  }
  get dirty() {
    return this.generation !== this.saved
  }
  attach(project) {
    clearTimeout(this.timer)
    this.project = project
    this.generation = this.saved = 0
    this.conflict = false
  }
  changed() {
    if (!this.project) return
    ++this.generation
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.flush().catch(() => {}), 280)
  }
  async flush() {
    clearTimeout(this.timer)
    if (this.writing) return this.writing
    if (!this.dirty) return
    if (this.conflict)
      throw new Error(
        "This canvas changed in another window. Type ‘save a copy’ to keep your edits.",
      )
    this.writing = this.commit()
      .catch((err) => {
        this.conflict = err.status === 409
        this.onError(
          this.conflict
            ? "This canvas changed in another window. Type ‘save a copy’ to keep your edits."
            : "Could not save this canvas. Retrying…",
          true,
        )
        if (!this.conflict) this.timer = setTimeout(() => this.flush().catch(() => {}), 3000)
        throw err
      })
      .finally(() => {
        this.writing = null
      })
    return this.writing
  }
  async commit() {
    while (this.dirty) {
      const project = this.project,
        version = this.generation
      const result = await request("/studio/canvases/" + project.id, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: project.name,
          revision: project.revision,
          document: project.document,
        }),
      })
      project.revision = result.revision
      this.saved = version
    }
  }
}
