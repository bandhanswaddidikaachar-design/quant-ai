// API key handling. The key is only ever read from the environment (or --key)
// and is never written to disk or printed in full.

export const KEY_ENV = 'QUANTRINITY_API_KEY';
export const KEY_PATTERN = /^qk_live_[A-Za-z0-9_-]{20,}$/;
// Matches anything that looks like a live key inside a larger string.
const KEY_LIKE = /qk_live_[A-Za-z0-9_-]{20,}/;

export function isValidKey(key) {
  return typeof key === 'string' && KEY_PATTERN.test(key);
}

export function containsKeyLike(text) {
  return typeof text === 'string' && KEY_LIKE.test(text);
}

// Shows the fixed prefix and the last 4 characters only.
export function maskKey(key) {
  if (key === undefined || key === null || key === '') return '(not set)';
  if (!isValidKey(key)) return `(invalid shape, ${String(key).length} chars, not shown)`;
  return `qk_live_...${key.slice(-4)}`;
}

// Removes the key from any text before it is printed (e.g. error messages).
export function redact(text, key) {
  const s = String(text);
  if (!key) return s;
  return s.split(key).join(maskKey(key));
}
