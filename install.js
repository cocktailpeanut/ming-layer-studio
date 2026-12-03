module.exports = {
  requires: { bundle: "ai" },
  run: ["runtime", "models"].map((stage) => ({
    method: "shell.run",
    params: {
      path: "app",
      message: `python -u setup_studio.py ${stage}`,
      env: { PYTHONNOUSERSITE: "1" },
    },
  })),
}
