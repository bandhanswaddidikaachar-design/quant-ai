// OpenCode version parsing and the minimum version Quanty Code will run.

// Oldest OpenCode without known security advisories that affect local use:
// CVE-2026-22812 (fixed 1.0.216), CVE-2026-22813 (fixed 1.1.10) and
// GHSA-632h-h47v-g4x4 (fixed 1.18.22). Older versions are refused.
export const MIN_OPENCODE = Object.freeze({ major: 1, minor: 18, patch: 22, raw: '1.18.22' });

export function parseVersion(text) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(text));
  return m ? { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), raw: m[0] } : null;
}

export function compareVersions(a, b) {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

// Unknown versions (null) are not treated as unsafe here; callers decide.
export const isUnsafeOpencode = (v) => v !== null && compareVersions(v, MIN_OPENCODE) < 0;
