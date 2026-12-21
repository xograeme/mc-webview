# MC WebView agent handoff

- Review `AGENT-LOG.md` and `ROADMAP-NEXT.md` when present, then check Git status before changing files. Keep local log and roadmap notes out of release commits. Review and test delegated changes before integrating them.
- On this Windows workspace, use the existing OpenCode Desktop CLI v2.6.5 and the user's normal OpenCode profile for Go workers. Use the executable directly. It can run from the repository or a detached worktree with a narrowly scoped task prompt. The following smoke test passed on 2026-12-20 from an empty temporary directory.

  ```powershell
  & 'C:\Users\Admin\AppData\Local\Programs\ai.opencode.desktop\opencode-cli.exe' run --model opencode-go/deepseek-v4.1-flash 'Reply with exactly GO_WORKER_OK. Do not use tools or inspect files.'
  ```

- **Non-TTY / scripted shells:** `opencode-cli.exe run` reads piped stdin until EOF when not attached to a TTY, which can hang indefinitely in non-interactive agent runners. Spawn it with closed stdin (`stdio: ['ignore', 'pipe', 'pipe']` in Node, or `< NUL` in `cmd`), and pass `--auto` when delegating file edits in an isolated worktree:

  ```powershell
  node -e "const cp=require('child_process');const r=cp.spawnSync('C:\\Users\\Admin\\AppData\\Local\\Programs\\ai.opencode.desktop\\opencode-cli.exe',['run','--model','opencode-go/deepseek-v4.1-flash','Reply with exactly GO_WORKER_OK. Do not use tools or inspect files.'],{cwd:process.env.TEMP,stdio:['ignore','pipe','pipe'],encoding:'utf8',timeout:30000});console.log(r.stdout.trim());process.exit(r.status??1);"
  ```

- **Model tiers:** Use `opencode-go/deepseek-v4.1-flash` for routine/UI work and `opencode-go/deepseek-v4-pro` (when global models are enabled) for complex backend work. Use `--continue` in the same worktree if a worker times out before finishing.

- Use the installed CLI and normal profile for future Go work. Leave credentials, provider settings, XDG paths, and global permissions alone. If sandbox permissions block the invocation, request one-time approval for it and report the exact blocker if it still fails.
