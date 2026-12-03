module.exports = {
  run: [
    {
      method: "shell.run",
      params: { path: "app", message: "python -u setup_studio.py pull" },
    },
    {
      method: "script.start",
      params: { uri: "install.js" },
    },
  ],
}
