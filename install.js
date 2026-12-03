module.exports = {
  requires: { bundle: "ai" },
  run: [
    {
      method: "shell.run",
      params: { path: "app", message: "python -u setup_studio.py", env: { PYTHONNOUSERSITE: "1" } },
    },
  ],
}
