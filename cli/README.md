# Quanty Code

Quanty Code is a small launcher for the [OpenCode](https://opencode.ai) coding agent. It adds the Quantrinity API as an OpenCode provider and starts OpenCode with your Quantrinity API key. It has no npm dependencies and needs only Node.js.

Quanty Code is based on OpenCode (MIT). It does not bundle or modify OpenCode; you install OpenCode yourself and Quanty Code runs it.

## Requirements

- Node.js 20 or later.
- OpenCode on your `PATH`. See the [OpenCode docs](https://opencode.ai/docs/) for install options.
- A Quantrinity API key (`qk_live_...`).

## Get an API key

The Quantrinity API is live at `https://ai.quantrinity.in/v1`. It is OpenAI-compatible and supports `GET /v1/models` and `POST /v1/chat/completions` with `Authorization: Bearer qk_live_...`.

1. Open Quanty and go to **Settings > API keys**.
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

Quanty Code reads the key at runtime. It never writes the key to the OpenCode config or any other file, and it only prints a masked form such as `qk_live_...WXYZ`.

## Install

From a checkout of this repository:

```sh
node cli/bin/quanty.mjs --help
```

To get a `quanty` command, run `npm link` inside `cli/`, or add an alias to `node /path/to/cli/bin/quanty.mjs`. `npm link` also installs `quanti-code`, the command's name before the rename, as an alias.

## Set up

```sh
quanty setup --dry-run   # show the config that would be written
quanty setup             # write it (asks for confirmation)
```

`setup` adds a `quantrinity` provider to your OpenCode config (`~/.config/opencode/opencode.json` or `opencode.jsonc`) with these models:

| Model ID | Name |
| :--- | :--- |
| `quantrinity/quanty-pro` | Quanty Pro |
| `quantrinity/quanty-fast` | Quanty Fast |
| `quantrinity/quanty-think` | Quanty Think |
| `quantrinity/quanty-code` | Quanty Code |
| `quantrinity/quanty-open` | Quanty Open |
| `quantrinity/quanty-vision` | Quanty Vision |

Setup details:

- It keeps your other settings and providers.
- It sets the default model to `quantrinity/quanty-code` only if you have none. Pass `--set-default-model` to override an existing default.
- Configs written before the rename keep their `quanti-*` model entries and default model, and the API still accepts those IDs. Running setup again adds the `quanty-*` models next to them.
- It sets `"update": "disable"` only if you have not set `update` yourself.
- Before changing an existing file it saves a backup next to it (`opencode.json.bak-YYYYMMDD-HHMMSS`). It writes the new file atomically with mode `0600`. If nothing would change, it does not write.
- Comments in an `opencode.jsonc` file are not preserved. The backup keeps the original, and setup prints a warning.
- When stdin is not a terminal (scripts, CI), pass `--yes` to write.

Options:

| Option | Meaning |
| :--- | :--- |
| `--dry-run` | Print the result without writing. |
| `--config <file>` | Use a specific config file. |
| `--base-url <url>` | API origin. Default: `$QUANTY_BASE_URL` or `https://ai.quantrinity.in`. `/v1` is appended. Must be `https`, except for `localhost`. |
| `--set-default-model` | Make `quantrinity/quanty-code` the default model. |
| `--yes`, `-y` | Write without asking. |

## Use

```sh
quanty                          # start the OpenCode TUI
quanty run "explain this repo"  # one prompt, no TUI
quanty -- setup                 # pass "setup" to OpenCode instead of Quanty Code
```

Any arguments that are not Quanty Code commands go to OpenCode unchanged. Quanty Code checks that `QUANTRINITY_API_KEY` is set and well-formed, sets `OPENCODE_DISABLE_AUTOUPDATE=1` unless you set it, and returns OpenCode's exit code.

## Check your setup

```sh
quanty doctor           # local checks only
quanty doctor --online  # also calls GET /v1/models with your key
```

`doctor` checks the Node.js version, the OpenCode binary and version, the key format, the base URL, the OpenCode config, and the server password variables. It changes nothing. It exits with 1 if any check fails.

## Security

- **No sandbox.** OpenCode can read and write files and run shell commands with your user's permissions. Quanty Code does not add isolation. For untrusted code, run it inside a container, a VM or a dev container.
- **Server modes are refused.** Quanty Code exits with code 2 for `serve`, `web`, `acp`, `--remote`, and the network flags `--hostname`, `--port`, `--mdns` and `--cors`. It runs OpenCode only as a local terminal client. Run `opencode` directly if you need those modes.
- **Background service.** Recent OpenCode versions can run a shared background service that owns the config and environment ([OpenCode CLI docs](https://opencode.ai/docs/cli/)). If that service was started before you set `QUANTRINITY_API_KEY`, it will not see the key. Restart the service, or run `quanty --standalone` to use a private server for that session.
- **Server password.** If you set `OPENCODE_PASSWORD` or `OPENCODE_SERVER_PASSWORD`, use at least 16 characters. Quanty Code and `doctor` warn about shorter values.
- **Updates.** Setup turns off OpenCode's self-update (`"update": "disable"`) so the binary only changes when you update it.
- **Windows `.cmd` shims.** When OpenCode is installed as a `.cmd` file, Quanty Code refuses arguments that contain `"`, `%`, `!`, `^` or line breaks, because `cmd.exe` would interpret them.

## Environment variables

| Variable | Meaning |
| :--- | :--- |
| `QUANTRINITY_API_KEY` | Your `qk_live_` key. Required. |
| `QUANTY_BASE_URL` | API origin override, for example a staging host. `QUANTI_BASE_URL` is still read when this is not set. |

## Development

```sh
cd cli
npm test   # node --test, no network calls
```

## License

MIT. Based on [OpenCode](https://opencode.ai) (MIT).
