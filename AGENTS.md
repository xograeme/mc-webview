# MC WebView agent handoff

- Review `AGENT-LOG.md` and `ROADMAP-NEXT.md` when present, then check Git status before changing files. Keep local log and roadmap notes out of release commits. Review and test delegated changes before integrating them.
- On this Windows workspace, use the existing OpenCode Desktop CLI v2.6.5 and the user's normal OpenCode profile for Go workers. Use the executable directly. It can run from the repository with a narrowly scoped task prompt. The following smoke test passed on 2026-12-20 from an empty temporary directory.

  ```powershell
  & 'C:\Users\Admin\AppData\Local\Programs\ai.opencode.desktop\opencode-cli.exe' run --model opencode-go/deepseek-v4.1-flash 'Reply with exactly GO_WORKER_OK. Do not use tools or inspect files.'
  ```

- Use the installed CLI and normal profile for future Go work. Leave credentials, provider settings, XDG paths, and global permissions alone. If sandbox permissions block the invocation, request one-time approval for it and report the exact blocker if it still fails.
