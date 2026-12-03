module.exports = {
  run: ["app/.ready", "app/env", "app/engine"].map((path) => ({
    when: "{{exists('" + path + "')}}",
    method: "fs.rm",
    params: { path },
  })),
}
