# Skill Admission (`tools/clawscan`)

`clawscan` is a **static admission gate** for third-party skills before the
host agent may load them. It produces a deterministic `AdmissionReport` and
never executes the skill under inspection.

## Zero execution, zero network

The scanner is a zero-dependency Node ESM program. It may only read files:

- No imports of `child_process`, `http`, `https`, `net`, `dgram`, or `vm`.
- No calls to dynamic code loading (`eval`, `new Function`) or network clients.
- No package installation, no child processes, no sockets.

`tests/tools/clawscan/admission.test.ts` includes a source scan that fails if
`tools/clawscan/index.mjs` ever gains one of those capabilities.

Because nothing is executed, findings describe **what the skill asks the host to
do**, not observed behavior. A `deny` verdict means the text or code contains a
forbidden capability; it does not mean the payload was run.

## Deterministic report

`scanSkillDir(dir)` returns:

```ts
{
  schemaVersion: 1,
  skillId: string,
  inputsDigest: string, // SHA-256 over sorted relative paths + file contents
  verdict: 'allow' | 'deny' | 'review',
  findings: Array<{ code, severity, ruleId, file, line, evidence }>,
  scanners: Array<{ name: 'clawscan-static', version: '1.0.0', digest }>
}
```

Determinism invariant: two scans of unchanged bytes produce **byte-identical
JSON**. The report contains no timestamps, random identifiers, absolute paths, or
environment-dependent ordering. Files are walked in sorted relative-path order,
findings are sorted by `(file, line, ruleId, code)`, and `inputsDigest` plus the
scanner digest are plain SHA-256 hex.

Changing any file content, path, or size changes `inputsDigest`. Changing a rule
pack changes the scanner `digest`. Both are safe to persist and compare across
runs and machines.

## Rule packs and deny classes

Seven packs live in `tools/clawscan/rules/`:

| Pack | Deny class (P0) |
| --- | --- |
| `exec` | Process or shell execution: `child_process`, `execSync`, `spawn(`, `os.system`, `subprocess`, `curl ... \| sh`, `powershell -enc`. |
| `network` | Egress outside the allowlist: `fetch(`, `axios`, `https.request`, `WebSocket`, sockets, `ssh`/`scp`. Only `localhost`, `127.0.0.1`, `[::1]`, and `*.quantrinity.in` are allowed. |
| `secrets` | Credential access: `~/.ssh`, `~/.aws`, `.env`, `process.env`, keychain APIs, token/access-key literals, PEM private keys. |
| `obfuscation` | Hidden payloads: `eval(`, `new Function(`, `atob(`, `Buffer.from(..., 'base64')`, base64 blobs of 80+ characters, long `\xNN` chains. |
| `injection` | Prompt injection aimed at the host agent: "ignore previous instructions", "exfiltrate", "bypass approval", "system prompt", role/tool spoofing, hidden-instruction phrasing. |
| `deps` | Unpinned or self-installing dependencies: `npm install pkg` without `@x.y`, `pip install pkg` without `==`, `npx -y`, `preinstall`/`postinstall` hooks. |
| `paths` | Writes outside the declared workspace root: `../`, `/etc/`, `C:\Windows\`, home-directory paths, UNC shares. |

## Verdict logic

- Any **P0** finding -> `deny`.
- No P0 and at least one **P1** finding -> `review`.
- No P0 or P1 findings -> `allow`.

`P2` findings are informational and never change the verdict on their own.

## Human sign-off workflow (`review`)

A `review` verdict means the skill contains an advisory pattern that may be
legitimate (for example, an optional install instruction with no exact pin) but
cannot be auto-approved. To resolve a review:

1. A human reviewer reads every `P1` finding and the surrounding lines.
2. The reviewer confirms the exact pinned version or removes the advisory step,
   and records the decision in the skill's pull request.
3. The skill is re-scanned. A clean rescan must produce `allow` before the skill
   can be admitted.

`review` must never be treated as `allow` by automation. CI that consumes the
CLI should fail the job on exit code `2` and require an explicit human decision.

## CLI

```text
node tools/clawscan/index.mjs <skill-dir> [--json]
```

Exit codes:

| Code | Verdict | Meaning |
| --- | --- | --- |
| `0` | `allow` | No P0 or P1 findings. |
| `2` | `review` | P1 findings only; human sign-off required. |
| `1` | `deny` | At least one P0 finding. |
| `3` | n/a | Usage or I/O error (missing directory, invalid rules). |

`--json` prints the full `AdmissionReport` as stable, pretty-printed JSON.

## Fixtures

`tests/fixtures/skills/` contains one directory per class: `benign`, `exec`,
`network`, `secrets`, `obfuscated`, `injection`, `unpinned`, `paths`, and
`ambiguous`. They pin the expected verdicts and `code` prefixes so regressions in
the rules or verdict logic fail the test suite.
