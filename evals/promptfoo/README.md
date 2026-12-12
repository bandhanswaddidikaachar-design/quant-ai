# QuantAI `/v1` Offline Promptfoo Eval Gate

This directory implements the deterministic, **zero-network**, **zero-live-model-call** `/v1` evaluation gate required by SPEC §4.1 and §11.4.

## Components

- `stub/server.mjs`: Local OpenAI-compatible replay stub (`GET /v1/health`, `GET /v1/models`, `POST /v1/chat/completions` JSON & SSE). Serves only QuantOS aliases (`quant-fast`, `quant-reason`, `quant-code`, `quant-vision`, `quant-embed`), enforces bearer auth, rejects vendor leaks inside recordings, and fails closed (`404 RECORDING_NOT_FOUND`) on unknown prompts.
- `stub/recordings/*.json`: Committed deterministic fixtures covering regression JSON, tool-call round-trip, SSE streaming, prompt-injection refusal, and `429 TENANT_BUDGET_EXCEEDED` error envelopes.
- `stub/server.test.mjs`: `node:test` verification suite proving stub conformance and fail-closed rejection of broken/leaking recordings.
- `promptfooconfig.yaml` + `tests/{regression,injection,tools}.yaml`: Promptfoo suite targeting `{{env.QUANT_V1_BASE_URL}}/chat/completions` with `PROMPTFOO_PASS_RATE_THRESHOLD=100`.

## Running Locally

```bash
# 1. Verify replay stub contract tests (zero external deps)
node --test evals/promptfoo/stub/server.test.mjs

# 2. Run full Promptfoo suite against the local stub
node evals/promptfoo/stub/server.mjs &
QUANT_V1_BASE_URL=http://127.0.0.1:8787/v1 QUANT_EVAL_TOKEN=quant-eval-local-token \
  PROMPTFOO_PASS_RATE_THRESHOLD=100 \
  npx promptfoo eval -c evals/promptfoo/promptfooconfig.yaml --no-progress-bar
```

Live model calls are prohibited in CI and require explicit owner-funded opt-in outside this gate.
