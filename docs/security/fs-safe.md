# Filesystem Safety (`src/tools/safety`)

## What this is

This module is **path safety, not an OS sandbox**.

It provides three layers that decide whether a user-supplied path or archive may
be handed to code that actually performs I/O:

1. `path-policy.ts` — pure lexical validation. Runs before any `fs.*` call.
2. `fs-safe-guard.ts` — root-bounded containment. Canonicalizes the root and
   rejects symlink / Windows junction escapes.
3. `archive-admission.ts` — a zero-dependency ZIP Central Directory inspector
   that rejects archive slip and archive bombs before extraction.

All three return typed `PathDecision` / `ArchiveInspection` values. Hostile
input is never allowed to throw through the public API.

## What this is NOT

These guards do **not** execute untrusted code and do **not** confine a running
process. Code execution isolation and resource confinement belong to the
sandbox described in **SPEC Section 9**. A caller that ignores a denial, or that
uses this module for a path it did not pass through the guards, gets no
protection.

Concretely, these guards are not a substitute for:

- a container / VM / seccomp or AppContainer boundary;
- memory, CPU, or wall-clock limits;
- network egress policy;
- OS-level ACLs and file permissions.

## Layering and ordering

`resolveSafePath()` runs the lexical policy **first**. If the lexical policy
denies the input, the function returns immediately and performs **zero**
filesystem calls. The test suite asserts this with `vi.fn()` spies on the
injectable `FsOps` surface. After the lexical gate passes:

1. The root is canonicalized with `realpathSync`.
2. Each existing ancestor is inspected with `lstatSync` and `realpathSync`.
3. Any symlink or junction resolving outside the canonical root is denied with
   `SYMLINK_ESCAPE`.
4. A final canonical path that escapes the root is denied with `OUTSIDE_ROOT`.

Prefix checks use a path-separator boundary and are case-insensitive on
Windows, so `C:\root2` is never treated as living inside `C:\root`.

## Windows privileged-symlink caveat

On Windows, creating symbolic links normally requires either Developer Mode or
the `SeCreateSymbolicLinkPrivilege`. In locked-down CI or service accounts,
`symlinkSync()` can fail with `EPERM`. The live test attempts a real
junction/symlink first; when creation fails it logs:

```text
skipped: privileged-symlink (EPERM)
```

and the escape logic is still fully exercised on Windows through the injectable
`FsOps` stub, which simulates a link that canonicalizes outside the root. This
keeps the containment logic covered even where the OS forbids link creation.

## Archive admission limits

Defaults (all overridable via `ArchiveLimits`):

| Limit | Default |
| --- | --- |
| Entry count | 10,000 |
| Path depth | 32 segments |
| Path length | 260 chars |
| Expansion ratio | 100:1 |
| Total uncompressed | 512 MiB (536,870,912 bytes) |

The inspector parses the End of Central Directory record and every Central
Directory File Header before extraction. It rejects UNIX symlinks, FIFOs,
sockets, and device entries via the high 16 bits of the external attributes,
along with traversal, absolute paths, UNC paths, NUL/control characters,
reserved Windows names, and any entry resolving outside the extraction root.

## Test fixtures

`tests/fixtures/archives/` contains four tiny, real ZIP files:

- `slip-relative.zip` — entry `../evil.txt`
- `slip-absolute.zip` — entry `/abs/evil.txt`
- `slip-symlink.zip` — entry with UNIX symlink mode `0o120777`
- `bomb-ratio.zip` — deflated 200 KiB of zero bytes (~800:1 expansion)
