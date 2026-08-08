# ai-usage

A small external CLI that shows the current limits for:

- OpenCode Go (5-hour, weekly, and monthly windows)
- OpenAI Codex / ChatGPT subscription windows
- DeepSeek API account balance

It reuses the credentials already stored by Pi and OpenCode. It does not copy or store API keys.

## Run

The portable installer creates `~/.local/bin/ai-usage`, works on macOS and Linux, and adds that directory to your shell startup file when needed:

```bash
./scripts/install.sh
# or
npm run install-path
```

Open a new terminal, or run the `export PATH=...` command printed by the installer. To choose another directory:

```bash
AI_USAGE_INSTALL_DIR="$HOME/bin" ./scripts/install.sh
```

You can also install it with npm:

```bash
npm install -g .
```

Useful options:

```bash
ai-usage --json
ai-usage --provider opencode-go
ai-usage --provider codex
ai-usage --provider deepseek
```

## Credential discovery

The CLI reads these files, in this order:

- Pi: `~/.pi/agent/auth.json`
- OpenCode: `~/.local/share/opencode/auth.json`
- OpenCode Go workspaces: `~/.pi/agent/opencode-subs.json`

Environment variables override file credentials:

- `OPENCODE_API_KEY`
- `OPENAI_CODEX_ACCESS_TOKEN`
- `DEEPSEEK_API_KEY`

Override file paths with `PI_AUTH_FILE`, `OPENCODE_AUTH_FILE`, and `OPENCODE_SUBS_FILE`.

DeepSeek's official API exposes account balance, but not a usage/quota endpoint, so its output is explicitly shown as balance rather than usage.

Human-readable output is colorized when attached to a terminal. Use `NO_COLOR=1 ai-usage` to disable colors or `FORCE_COLOR=1 ai-usage` to force them.

## Development

```bash
npm run check
```
