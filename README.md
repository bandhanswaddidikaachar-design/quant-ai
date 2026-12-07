# quant-ai

> **Wave:** W1 · **Domains:** ai.quantrinity.in

Quanty — Omnipresent Personal AI OS (Hermes Self-Growing Skills + OpenClaw Always-On Daemon + LiveKit Voice Orb + Tauri v2 Desktop Agent)

## Verified Permissive Open-Source Stack

| Upstream Repository | License | Integration Pattern |
| :--- | :---: | :---: |
| `NousResearch/hermes-agent` | `MIT` | `soft-fork` |
| `openclaw/openclaw` | `MIT` | `soft-fork` |
| `livekit/livekit` | `Apache-2.0` | `sidecar` |
| `tauri-apps/tauri` | `MIT OR Apache-2.0` | `pinned-crate` |

## Architectural Laws
- **Isolated Database(s):** `quant_ai`
- **Event Spine Prefix:** `quant.ai.*`
- **Quanty MCP Endpoint:** `/mcp`
- **License Policy:** Strictly permissive (`MIT`, `Apache-2.0`, `BSD-2/3`, isolated `MPL-2.0`). Zero AGPL/GPL.

## Quanty Code

Quanty Code (`cli/`) is a launcher that configures the [OpenCode](https://opencode.ai) coding agent (MIT) for the live Quantrinity API at `https://ai.quantrinity.in/v1` and starts it with your `QUANTRINITY_API_KEY`. Create a key in Quanty under Settings > API keys. See [cli/README.md](cli/README.md) for setup, usage and security notes.
