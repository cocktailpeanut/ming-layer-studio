module.exports = {
  run: [
    {
      method: "shell.run",
      params: { path: "app", message: "python -u setup_studio.py --update" },
    },
  ],
}
