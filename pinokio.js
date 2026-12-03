const fs = require("fs")
const path = require("path")
const model = require("./app/models.json")

module.exports = {
  version: "7.0",
  title: "Ming Layer Studio",
  description: "Local image decomposition with an embedded ComfyUI engine.",
  icon: "icon.png",
  menu: async (kernel, info) => {
    for (const [script, label] of [
      ["install.js", "Installing"],
      ["update.js", "Updating"],
      ["reset.js", "Resetting"],
    ]) {
      if (info.running(script))
        return [{ default: true, icon: "fa-solid fa-terminal", text: label, href: script }]
    }
    if (info.running("start.js")) {
      const runtime = info.local("start.js")
      const terminal = { icon: "fa-solid fa-terminal", text: "Terminal", href: "start.js" }
      return runtime && runtime.url
        ? [
            {
              default: true,
              icon: "fa-solid fa-layer-group",
              text: "Open Studio",
              id: runtime.url,
              href: "/asset/api/" + encodeURIComponent(path.basename(__dirname)) + "/open-studio.html",
            },
            terminal,
          ]
        : [{ ...terminal, default: true }]
    }
    const installed =
      info.exists("app/.ready") &&
      info.exists("app/engine/main.py") &&
      info.exists("app/env/pyvenv.cfg") &&
      model.files.every((file) => {
        try {
          return (
            fs.statSync(path.join(__dirname, "app", "data", "models", file.path)).size ===
            file.bytes
          )
        } catch {
          return false
        }
      })
    return [
      installed
        ? { default: true, icon: "fa-solid fa-play", text: "Start", href: "start.js" }
        : { default: true, icon: "fa-solid fa-download", text: "Install", href: "install.js" },
      ...(installed
        ? [
            {
              icon: "fa-solid fa-memory",
              text: "Start with CPU offload",
              href: "start.js",
              params: { mode: "offload" },
            },
          ]
        : []),
      { icon: "fa-solid fa-arrows-rotate", text: "Update", href: "update.js" },
      {
        icon: "fa-solid fa-rotate-left",
        text: "Reset runtime",
        href: "reset.js",
        confirm: "Remove this app's private runtime? Your models and images will be kept.",
      },
    ]
  },
}
