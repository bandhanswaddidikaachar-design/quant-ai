# Quanti Code

Quanti Code is a small launcher for the [OpenCode](https://opencode.ai) coding agent. It adds the Quantrinity API as an OpenCode provider and starts OpenCode with your Quantrinity API key. It has no npm dependencies and needs only Node.js.

Quanti Code is based on OpenCode (MIT). It does not bundle or modify OpenCode; you install OpenCode yourself and Quanti Code runs it.

## Requirements

- Node.js 20 or later.
- OpenCode on your `PATH`. See the [OpenCode docs](https://opencode.ai/docs/) for install options.
- A Quantrinity API key (`qk_live_...`).

## Get an API key

The Quantrinity API is live at `https://ai.quantrinity.in/v1`. It is OpenAI-compatible and supports `GET /v1/models` and `POST /v1/chat/completions` with `Authorization: Bearer qk_live_...`.

1. Open Quanti and go to **Settings > API keys**.
2. Create a key and copy it. It starts with `qk_live_`.
3. Store it in the `QUANTRINITY_API_KEY` environment variable.

Windows (PowerShell), then open a new terminal:

```powershell
[Environment]::SetEnvironmentVariable("QUANTRINITY_API_KEY", "qk_live_...", "User")
```

macOS and Linux: add this to your shell profile (`~/.bashrc`, `~/.zshrc`, ...), then open a new terminal:

```sh
export QUANTRINITY_API_KEY="qk_live_..."
```

Quanti Code reads the key at runtime. It never writes the key to the OpenCode config or any other file, and it only prints a masked form such as `qk_live_...WXYZ`.

## Install

From a checkout of this repository:

```sh
node cli/bin/quanti-code.mjs --help
```

To get a `quanti-code` command, run `npm link` inside `cli/`, or add an alias to `node /path/to/cli/bin/quanti-code.mjs`.

## Set up

```sh
quanti-code setup --dry-run   # show the config that would be written
quanti-code setup             # write it (asks for confirmation)
```

`setup` adds a `quantrinity` provider to your OpenCode config (`~/.config/opencode/opencode.json` or `opencode.jsonc`) with these models:

| Model ID | Name |
| :--- | :--- |
| `quantrinity/quanti-pro` | Quanti Pro |
| `quantrinity/quanti-fast` | Quanti Fast |
| `quantrinity/quanti-think` | Quanti Think |
| `quantrinity/quanti-code` | Quanti Code |
| `quantrinity/quanti-open` | Quanti Open |
| `quantrinity/quanti-vision` | Quanti Vision |

Setup details:

- It keeps your other settings and providers.
- It sets the default model to `quantrinity/quanti-code` only if you have none. Pass `--set-default-model` to override an existing default.
- It sets `"update": "disable"` only if you have not set `update` yourself.
- Before changing an existing file it saves a backup next to it (`opencode.json.bak-YYYYMMDD-HHMMSS`). It writes the new file atomically with mode `0600`. If nothing would change, it does not write.
- Comments in an `opencode.jsonc` file are not preserved. The backup keeps the original, and setup prints a warning.
- When stdin is not a terminal (scripts, CI), pass `--yes` to write.

Options:

| Option | Meaning |
| :--- | :--- |
| `--dry-run` | Print the result without writing. |
| `--config <file>` | Use a specific config file. |
| `--base-url <url>` | API origin. Default: `$QUANTI_BASE_URL` or `https://ai.quantrinity.in`. `/v1` is appended. Must be `https`, except for `localhost`. |
| `--set-default-model` | Make `quantrinity/quanti-code` the default model. |
| `--yes`, `-y` | Write without asking. |

## Use

```sh
quanti-code                          # start the OpenCode TUI
quanti-code run "explain this repo"  # one prompt, no TUI
quanti-code -- setup                 # pass "setup" to OpenCode instead of Quanti Code
```

Any arguments that are not Quanti Code commands go to OpenCode unchanged. Quanti Code checks that `QUANTRINITY_API_KEY` is set and well-formed, sets `OPENCODE_DISABLE_AUTOUPDATE=1` unless you set it, and returns OpenCode's exit code.

## Check your setup

```sh
quanti-code doctor           # local checks only
quanti-code doctor --online  # also calls GET /v1/models with your key
```

`doctor` checks the Node.js version, the OpenCode binary and version, the key format, the base URL, the OpenCode config, and the server password variables. It changes nothing. It exits with 1 if any check fails.

## Security

- **No sandbox.** OpenCode can read and write files and run shell commands with your user's permissions. Quanti Code does not add isolation. For untrusted code, run it inside a container, a VM or a dev container.
- **Server modes are refused.** Quanti Code exits with code 2 for `serve`, `web`, `acp`, `--remote`, and the network flags `--hostname`, `--port`, `--mdns` and `--cors`. It runs OpenCode only as a local terminal client. Run `opencode` directly if you need those modes.
- **Background service.** Recent OpenCode versions can run a shared background service that owns the config and environment ([OpenCode CLI docs](https://opencode.ai/docs/cli/)). If that service was started before you set `QUANTRINITY_API_KEY`, it will not see the key. Restart the service, or run `quanti-code --standalone` to use a private server for that session.
- **Server password.** If you set `OPENCODE_PASSWORD` or `OPENCODE_SERVER_PASSWORD`, use at least 16 characters. Quanti Code and `doctor` warn about shorter values.
- **Updates.** Setup turns off OpenCode's self-update (`"update": "disable"`) so the binary only changes when you update it.
- **Windows `.cmd` shims.** When OpenCode is installed as a `.cmd` file, Quanti Code refuses arguments that contain `"`, `%`, `!`, `^` or line breaks, because `cmd.exe` would interpret them.

## Environment variables

| Variable | Meaning |
| :--- | :--- |
| `QUANTRINITY_API_KEY` | Your `qk_live_` key. Required. |
| `QUANTI_BASE_URL` | API origin override, for example a staging host. |

## Development

```sh
cd cli
npm test   # node --test, no network calls
```

## License

MIT. Based on [OpenCode](https://opencode.ai) (MIT).
