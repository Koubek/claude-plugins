# Provider reviewers (Claude Code and Codex CLIs)

`scan` and `verify` start a fresh, read-only session of each selected CLI in the pinned workspace, in parallel. Each call
sends the prompt and whatever source the reviewer reads to that provider and uses the signed-in account's quota. Ask the
user which providers may read the project before the first call; `--share` records that consent per command.

## Before the first run

- Install the CLIs on PATH and sign in: `claude` (Claude Code) and `codex` (Codex CLI). `plan` lists the installed ones;
  installed is not signed in, and a failed sign-in shows up as a failed pass with a short diagnostic.
- Windows: native `.exe` installs or the standard global npm installs are supported; shell shims (`.cmd`) are never run.
- The CLI gets a reduced environment: platform and CLI-config paths, proxy and CA settings (needed in corporate networks
  and sandboxes), and its own provider's credential variables (`ANTHROPIC_*`/`CLAUDE_CODE_OAUTH_TOKEN` or
  `OPENAI_API_KEY`/`CODEX_API_KEY`). Add more names (for example a Bedrock or Vertex setup) in `.review-lens.json` under
  `providers.<name>.env`.

## What runs

| CLI | restrictions |
|---|---|
| `claude -p` | `--restricted --safe-mode` (no code-running tools, no settings files, no CLAUDE.md, skills, hooks, plugins or MCP), `--tools Read,Glob,Grep`, `--permission-mode dontAsk`, `--no-session-persistence`, `--json-schema` (validated `structured_output`), optional `--model`, `--effort`, `--max-budget-usd`. |
| `codex exec` | `--ephemeral --ignore-user-config --ignore-rules --strict-config`, a permissions profile that reads only the workspace and minimal runtime paths with network off, `approval_policy=never`, web search, apps, hooks, plugins, browser and computer use disabled, `--output-schema` and `-o` for the validated last message, optional `-m` and `model_reasoning_effort`. |

`--restricted` ignores user settings files; an `apiKeyHelper` configured there is therefore not used. Sign in with the
CLI's normal login or pass the credential variable instead.

An unsupported flag, expired sign-in, quota limit, timeout or malformed answer leaves that pass `ok: false` with the
reason. Nothing retries silently, switches providers or weakens restrictions. Raw answers are kept in `<dir>/raw/` for
local inspection (untrusted text). The workspace never contains private paths such as `.env*`, keys, credentials or
agent settings, nor links or submodules; it cannot recognize every secret inside ordinary files.

## Models, effort, cost

Per command: `--claude-model`, `--claude-effort`, `--codex-model`, `--codex-effort`, `--timeout`. Defaults per
repository in `.review-lens.json` (`providers.claude.model`, `.effort`, `.timeoutSeconds`, `.maxBudgetUsd`). Each pass
records the model the CLI reported, duration and cost when the CLI provides it. Keep runs bounded: a standard review is
two discovery calls and one verification call per eight findings.
