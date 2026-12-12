// ============================================================================
// QuantAI Safety — Pure Lexical Path Policy
// ============================================================================
// Every check in this module is purely lexical: it NEVER touches the
// filesystem. Callers MUST run this before any `fs.*` call so hostile input can
// be rejected without side effects or TOCTOU exposure.

export type PathDenialCode =
  | 'TRAVERSAL'
  | 'NULL_BYTE'
  | 'CONTROL_CHAR'
  | 'SYMLINK_ESCAPE'
  | 'RESERVED_NAME'
  | 'UNC_PATH'
  | 'DRIVE_RELATIVE'
  | 'LONG_PATH_PREFIX'
  | 'OUTSIDE_ROOT'
  | 'ARCHIVE_SLIP'
  | 'ARCHIVE_BOMB'
  | 'TOO_DEEP'
  | 'TOO_LARGE';

export type PathDenial = {
  ok: false;
  code: PathDenialCode;
  input: string;
  detail: string;
};

export type PathDecision =
  | { ok: true; abs: string; real: string }
  | PathDenial;

export const DEFAULT_MAX_DEPTH = 32;
export const DEFAULT_MAX_PATH_LENGTH = 260;

export interface LexicalPolicyOptions {
  maxDepth?: number;
  maxPathLength?: number;
}

export type LexicalDecision =
  | { ok: true; normalized: string; segments: string[] }
  | PathDenial;

const NULL_BYTE_PATTERN = /%00/i;
const ENCODED_TRAVERSAL_PATTERN = /%2e%2e/i;
const ENCODED_SEPARATOR_PATTERN = /%2f|%5c/i;
const SHORT_NAME_PATTERN = /~[1-9]/;
const EXTENDED_PREFIX_PATTERN = /^[\\/]{2}[?.][\\/]/;
const UNC_PATTERN = /^[\\/]{2}/;
const DRIVE_ABSOLUTE_PATTERN = /^[A-Za-z]:[\\/]/;
const DRIVE_RELATIVE_PATTERN = /^[A-Za-z]:(?![\\/])/;
const SINGLE_ROOTED_PATTERN = /^[\\/]/;
const RESERVED_BASENAME_PATTERN = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

function deny(code: PathDenialCode, input: string, detail: string): PathDenial {
  return { ok: false, code, input, detail };
}

function isBlank(input: string): boolean {
  return input.trim().length === 0;
}

function hasControlChar(input: string): boolean {
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if ((code >= 0x01 && code <= 0x1f) || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function isReservedSegment(segment: string): boolean {
  if (segment.endsWith('.') || segment.endsWith(' ')) {
    return true;
  }
  const base = segment.split('.')[0] ?? segment;
  if (RESERVED_BASENAME_PATTERN.test(base)) {
    return true;
  }
  return SHORT_NAME_PATTERN.test(segment);
}

/**
 * Validate a user-supplied path intended to stay inside a root directory.
 *
 * Pure lexical only — safe to call before any filesystem operation.
 */
export function validateRelativePath(
  userInput: string,
  options?: LexicalPolicyOptions,
): LexicalDecision {
  const maxDepth = options?.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxPathLength = options?.maxPathLength ?? DEFAULT_MAX_PATH_LENGTH;

  if (isBlank(userInput) || userInput.includes('\0') || NULL_BYTE_PATTERN.test(userInput)) {
    return deny('NULL_BYTE', userInput, 'path is empty, whitespace-only, or contains a NUL byte');
  }

  if (hasControlChar(userInput)) {
    return deny('CONTROL_CHAR', userInput, 'path contains a C0 or DEL control character');
  }

  if (EXTENDED_PREFIX_PATTERN.test(userInput)) {
    return deny('LONG_PATH_PREFIX', userInput, 'Win32 extended/device path prefix is not allowed');
  }

  if (UNC_PATTERN.test(userInput)) {
    return deny('UNC_PATH', userInput, 'UNC network paths are not allowed');
  }

  if (DRIVE_ABSOLUTE_PATTERN.test(userInput)) {
    return deny('OUTSIDE_ROOT', userInput, 'absolute Windows drive path escapes the root');
  }

  if (DRIVE_RELATIVE_PATTERN.test(userInput)) {
    return deny('DRIVE_RELATIVE', userInput, 'drive-relative paths are ambiguous and not allowed');
  }

  if (SINGLE_ROOTED_PATTERN.test(userInput)) {
    return deny('OUTSIDE_ROOT', userInput, 'absolute or root-relative path escapes the root');
  }

  if (
    ENCODED_TRAVERSAL_PATTERN.test(userInput) ||
    ENCODED_SEPARATOR_PATTERN.test(userInput)
  ) {
    return deny(
      'TRAVERSAL',
      userInput,
      'percent-encoded traversal or separator sequence is not allowed',
    );
  }

  const normalized = userInput.replace(/\\/g, '/');
  const rawSegments = normalized.split('/');
  const segments: string[] = [];

  for (const segment of rawSegments) {
    if (segment === '' || segment === '.') {
      continue;
    }
    if (segment === '..') {
      return deny('TRAVERSAL', userInput, 'parent-directory (..) segment escapes the root');
    }
    if (isReservedSegment(segment)) {
      return deny(
        'RESERVED_NAME',
        userInput,
        `segment ${JSON.stringify(segment)} is a reserved Windows name, has a trailing dot/space, or uses an 8.3 short name`,
      );
    }
    segments.push(segment);
  }

  if (segments.length === 0) {
    return deny('NULL_BYTE', userInput, 'path resolves to no segments');
  }

  if (segments.length > maxDepth) {
    return deny(
      'TOO_DEEP',
      userInput,
      `path depth ${segments.length} exceeds maximum of ${maxDepth}`,
    );
  }

  if (userInput.length > maxPathLength) {
    return deny(
      'TOO_LARGE',
      userInput,
      `path length ${userInput.length} exceeds maximum of ${maxPathLength}`,
    );
  }

  return { ok: true, normalized: segments.join('/'), segments };
}
