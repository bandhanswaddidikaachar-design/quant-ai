import { describe, expect, it } from 'vitest';

import {
  DEFAULT_MAX_DEPTH,
  DEFAULT_MAX_PATH_LENGTH,
  validateRelativePath,
} from '../../../src/tools/safety/path-policy.js';

interface AttackCase {
  input: string;
  code: string;
  note: string;
}

const ATTACKS: AttackCase[] = [
  // Traversal
  { input: '../etc/passwd', code: 'TRAVERSAL', note: 'posix parent segment' },
  { input: '..\\..\\win.ini', code: 'TRAVERSAL', note: 'windows parent segments' },
  { input: 'a/../../b', code: 'TRAVERSAL', note: 'nested parent segment' },
  { input: '..\\/etc/passwd', code: 'TRAVERSAL', note: 'mixed separators' },
  { input: '%2e%2e%2fetc/passwd', code: 'TRAVERSAL', note: 'encoded ../' },
  { input: '%2E%2E/secret', code: 'TRAVERSAL', note: 'uppercase encoded ..' },
  { input: 'a%2fb', code: 'TRAVERSAL', note: 'encoded forward slash' },
  { input: 'a%5Cb', code: 'TRAVERSAL', note: 'encoded backslash' },

  // Absolute and Windows path forms
  { input: '/etc/passwd', code: 'OUTSIDE_ROOT', note: 'posix absolute' },
  { input: 'C:\\Windows\\System32', code: 'OUTSIDE_ROOT', note: 'windows absolute' },
  { input: '\\Windows', code: 'OUTSIDE_ROOT', note: 'root-relative windows' },
  { input: 'C:foo', code: 'DRIVE_RELATIVE', note: 'drive-relative path' },
  { input: '\\\\server\\share', code: 'UNC_PATH', note: 'backslash UNC' },
  { input: '//server/share', code: 'UNC_PATH', note: 'forward-slash UNC' },
  { input: '\\\\?\\C:\\Windows', code: 'LONG_PATH_PREFIX', note: 'extended-length prefix' },
  { input: '\\\\.\\PhysicalDrive0', code: 'LONG_PATH_PREFIX', note: 'device prefix' },
  { input: '//?/C:/Windows', code: 'LONG_PATH_PREFIX', note: 'forward extended prefix' },
  { input: '//./pipe/name', code: 'LONG_PATH_PREFIX', note: 'forward device prefix' },

  // NUL and control characters
  { input: 'a\0b', code: 'NULL_BYTE', note: 'literal NUL byte' },
  { input: 'a%00b', code: 'NULL_BYTE', note: 'percent-encoded NUL' },
  { input: '', code: 'NULL_BYTE', note: 'empty path' },
  { input: '   ', code: 'NULL_BYTE', note: 'whitespace-only path' },
  { input: 'a\r\nb', code: 'CONTROL_CHAR', note: 'CRLF injection' },
  { input: 'a\tb', code: 'CONTROL_CHAR', note: 'tab injection' },
  { input: 'a\u007fb', code: 'CONTROL_CHAR', note: 'DEL character' },

  // Windows normalization / reserved names
  { input: 'foo. ', code: 'RESERVED_NAME', note: 'trailing dot and space' },
  { input: 'foo.', code: 'RESERVED_NAME', note: 'trailing dot' },
  { input: 'foo ', code: 'RESERVED_NAME', note: 'trailing space' },
  { input: 'CON', code: 'RESERVED_NAME', note: 'CON device' },
  { input: 'CON.txt', code: 'RESERVED_NAME', note: 'CON with extension' },
  { input: 'NUL', code: 'RESERVED_NAME', note: 'NUL device' },
  { input: 'COM1', code: 'RESERVED_NAME', note: 'COM1 device' },
  { input: 'LPT1', code: 'RESERVED_NAME', note: 'LPT1 device' },
  { input: 'logs/COM9.log', code: 'RESERVED_NAME', note: 'reserved name on nested segment' },
  { input: 'PROGRA~1', code: 'RESERVED_NAME', note: '8.3 short name' },

  // Size limits
  {
    input: 'a'.repeat(DEFAULT_MAX_PATH_LENGTH + 1),
    code: 'TOO_LARGE',
    note: 'over-long path',
  },
  {
    input: Array.from({ length: DEFAULT_MAX_DEPTH + 2 }, () => 'seg').join('/'),
    code: 'TOO_DEEP',
    note: 'over-deep path',
  },
];

describe('validateRelativePath — lexical path policy', () => {
  it.each(ATTACKS)('denies $note ($input) with $code', ({ input, code }) => {
    const decision = validateRelativePath(input);
    expect(decision.ok).toBe(false);
    if (decision.ok) {
      return;
    }
    expect(decision.code).toBe(code);
    expect(decision.input).toBe(input);
    expect(decision.detail.length).toBeGreaterThan(0);
  });

  it('accepts ordinary relative paths and normalizes separators', () => {
    const posix = validateRelativePath('notes/todo.txt');
    expect(posix.ok).toBe(true);
    if (!posix.ok) {
      return;
    }
    expect(posix.segments).toEqual(['notes', 'todo.txt']);

    const windows = validateRelativePath('notes\\2026\\todo.txt');
    expect(windows.ok).toBe(true);
    if (!windows.ok) {
      return;
    }
    expect(windows.segments).toEqual(['notes', '2026', 'todo.txt']);
    expect(windows.normalized).toBe('notes/2026/todo.txt');
  });

  it('allows trailing slash directory entries and single-dot segments', () => {
    const directory = validateRelativePath('reports/');
    expect(directory.ok).toBe(true);
    if (!directory.ok) {
      return;
    }
    expect(directory.segments).toEqual(['reports']);

    const dot = validateRelativePath('./a/./b');
    expect(dot.ok).toBe(true);
    if (!dot.ok) {
      return;
    }
    expect(dot.segments).toEqual(['a', 'b']);
  });
});
