import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  resolveSafePath,
  type FsOps,
} from '../../../src/tools/safety/fs-safe-guard.js';

describe('resolveSafePath — lexical gate never touches fs', () => {
  it('returns a denial and performs ZERO filesystem calls for traversal input', () => {
    const fsOps: FsOps = {
      existsSync: vi.fn(),
      lstatSync: vi.fn(),
      realpathSync: vi.fn(),
    };

    const decision = resolveSafePath('C:\\root', '../etc/passwd', { fsOps });

    expect(decision.ok).toBe(false);
    if (!decision.ok) {
      expect(decision.code).toBe('TRAVERSAL');
    }
    expect(fsOps.realpathSync).not.toHaveBeenCalled();
    expect(fsOps.existsSync).not.toHaveBeenCalled();
    expect(fsOps.lstatSync).not.toHaveBeenCalled();
  });

  it.each([
    ['C:\\Windows\\System32', 'OUTSIDE_ROOT'],
    ['a\0b', 'NULL_BYTE'],
    ['\\\\server\\share', 'UNC_PATH'],
    ['C:foo', 'DRIVE_RELATIVE'],
    ['CON', 'RESERVED_NAME'],
    ['a'.repeat(300), 'TOO_LARGE'],
  ])('rejects %j before any fs call (%s)', (input, code) => {
    const fsOps: FsOps = {
      existsSync: vi.fn(),
      lstatSync: vi.fn(),
      realpathSync: vi.fn(),
    };

    const decision = resolveSafePath('C:\\root', input, { fsOps });

    expect(decision.ok).toBe(false);
    if (!decision.ok) {
      expect(decision.code).toBe(code);
    }
    expect(fsOps.realpathSync).not.toHaveBeenCalled();
    expect(fsOps.existsSync).not.toHaveBeenCalled();
    expect(fsOps.lstatSync).not.toHaveBeenCalled();
  });
});

describe('resolveSafePath — real filesystem containment', () => {
  it('resolves an ordinary relative path inside the canonical root', () => {
    const root = mkdtempSync(join(tmpdir(), 'quant-safe-ok-'));
    try {
      mkdirSync(join(root, 'notes'));
      const decision = resolveSafePath(root, 'notes/todo.txt');

      expect(decision.ok).toBe(true);
      if (!decision.ok) {
        return;
      }
      const canonicalRoot = realpathSync(root);
      expect(decision.real.toLowerCase().startsWith(canonicalRoot.toLowerCase())).toBe(true);
      expect(decision.abs.toLowerCase()).toContain('todo.txt');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects input whose root cannot be canonicalized', () => {
    const decision = resolveSafePath(
      join(tmpdir(), 'quant-safe-does-not-exist-123456789'),
      'file.txt',
    );
    expect(decision.ok).toBe(false);
    if (!decision.ok) {
      expect(decision.code).toBe('OUTSIDE_ROOT');
    }
  });
});

describe('resolveSafePath — symlink / junction escape logic', () => {
  function symlinkStub(outsideTarget: string, isSymlink: boolean): { root: string; fsOps: FsOps } {
    const root = resolve(join(tmpdir(), 'quant-fs-safe-root'));
    const link = join(root, 'link');
    return {
      root,
      fsOps: {
        realpathSync: vi.fn((p: string) => {
          if (p === root) {
            return root;
          }
          if (p === link) {
            return outsideTarget;
          }
          return p;
        }),
        existsSync: vi.fn((p: string) => p === link),
        lstatSync: vi.fn((p: string) => ({
          isSymbolicLink: () => p === link && isSymlink,
          isDirectory: () => true,
        })),
      },
    };
  }

  it('rejects a symlink resolving outside the root as SYMLINK_ESCAPE', () => {
    const outside = resolve(join(tmpdir(), 'quant-fs-safe-outside', 'evil'));
    const { root, fsOps } = symlinkStub(outside, true);
    const decision = resolveSafePath(root, 'link/evil.txt', { fsOps });

    expect(decision.ok).toBe(false);
    if (!decision.ok) {
      expect(decision.code).toBe('SYMLINK_ESCAPE');
    }
  });

  it('does not treat a case-insensitive sibling prefix as inside the root', () => {
    const sibling = resolve(join(tmpdir(), 'quant-fs-safe-root2', 'evil'));
    const { root, fsOps } = symlinkStub(sibling, true);
    const decision = resolveSafePath(root, 'link/evil.txt', { fsOps });

    expect(decision.ok).toBe(false);
    if (!decision.ok) {
      expect(decision.code).toBe('SYMLINK_ESCAPE');
    }
  });

  it('rejects a non-symlink ancestor canonicalized outside the root as OUTSIDE_ROOT', () => {
    const sibling = resolve(join(tmpdir(), 'quant-fs-safe-root2', 'evil'));
    const { root, fsOps } = symlinkStub(sibling, false);
    const decision = resolveSafePath(root, 'link/evil.txt', { fsOps });

    expect(decision.ok).toBe(false);
    if (!decision.ok) {
      expect(decision.code).toBe('OUTSIDE_ROOT');
    }
  });

  it('rejects a dangling symlink before any write can follow it', () => {
    const root = resolve(join(tmpdir(), 'quant-fs-safe-root'));
    const fsOps: FsOps = {
      existsSync: () => false,
      lstatSync: (target) => ({
        isSymbolicLink: () => target.endsWith('dangling'),
        isDirectory: () => false,
      }),
      realpathSync: (target) => {
        if (target === root) return root;
        throw new Error('ENOENT');
      },
    };

    const decision = resolveSafePath(root, 'dangling/out.txt', { fsOps });
    expect(decision.ok).toBe(false);
    if (!decision.ok) {
      expect(decision.code).toBe('SYMLINK_ESCAPE');
    }
  });

  it('detects a real symlink/junction escape when creation is permitted', () => {
    const base = mkdtempSync(join(tmpdir(), 'quant-safe-junction-'));
    const root = join(base, 'root');
    const outside = join(base, 'outside');
    const link = join(root, 'link');
    mkdirSync(root);
    mkdirSync(outside);
    writeFileSync(join(outside, 'evil.txt'), 'escaped');

    let created = false;
    try {
      symlinkSync(outside, link, 'junction');
      created = true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? 'unknown';
      console.log(`skipped: privileged-symlink (${code})`);
    }

    try {
      if (!created) {
        return;
      }
      const decision = resolveSafePath(root, 'link/evil.txt');
      expect(decision.ok).toBe(false);
      if (!decision.ok) {
        expect(decision.code).toBe('SYMLINK_ESCAPE');
      }
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
