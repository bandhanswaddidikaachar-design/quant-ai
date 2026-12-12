// ============================================================================
// QuantAI Safety — Root-Bounded Filesystem Containment Guard
// ============================================================================
// Lexical policy runs first (zero filesystem calls). Only after it passes do we
// canonicalize the root and walk existing ancestors with lstat/realpath to
// detect symlink or Windows junction escapes.
//
// This is path safety, not an OS sandbox: see docs/security/fs-safe.md.

import {
  existsSync as nodeExistsSync,
  lstatSync as nodeLstatSync,
  realpathSync as nodeRealpathSync,
} from 'node:fs';
import { join, sep } from 'node:path';

import {
  DEFAULT_MAX_DEPTH,
  DEFAULT_MAX_PATH_LENGTH,
  validateRelativePath,
  type PathDecision,
  type PathDenial,
  type PathDenialCode,
} from './path-policy.js';

export interface FsStatsLike {
  isSymbolicLink(): boolean;
  isDirectory(): boolean;
}

/**
 * Injectable filesystem surface. Unit tests replace this with spies to prove
 * that lexical denials never touch the filesystem.
 */
export interface FsOps {
  existsSync(path: string): boolean;
  lstatSync(path: string): FsStatsLike;
  realpathSync(path: string): string;
}

export interface ResolveSafePathOptions {
  maxDepth?: number;
  maxPathLength?: number;
  fsOps?: FsOps;
}

/** Production implementation backed by Node's synchronous `fs` API. */
export const nodeFsOps: FsOps = {
  existsSync: (path) => nodeExistsSync(path),
  lstatSync: (path) => nodeLstatSync(path),
  realpathSync: (path) => nodeRealpathSync(path),
};

function deny(code: PathDenialCode, input: string, detail: string): PathDenial {
  return { ok: false, code, input, detail };
}

const CASE_INSENSITIVE = process.platform === 'win32';
const SEPARATOR = sep;

function normalizeForCompare(path: string): string {
  return CASE_INSENSITIVE ? path.replace(/\//g, '\\') : path;
}

/**
 * True when `candidate` is `root` itself or lives beneath it. Comparison uses a
 * separator boundary so `C:\root2` is NOT treated as inside `C:\root`.
 */
function isWithin(root: string, candidate: string): boolean {
  let normalizedRoot = normalizeForCompare(root);
  let normalizedCandidate = normalizeForCompare(candidate);

  if (CASE_INSENSITIVE) {
    normalizedRoot = normalizedRoot.toLowerCase();
    normalizedCandidate = normalizedCandidate.toLowerCase();
  }

  if (normalizedCandidate === normalizedRoot) {
    return true;
  }

  const boundary = normalizedRoot.endsWith(SEPARATOR)
    ? normalizedRoot
    : `${normalizedRoot}${SEPARATOR}`;

  return normalizedCandidate.startsWith(boundary);
}

/**
 * Resolve `userInput` beneath `rootDir`, refusing traversal, symlink escapes,
 * and Windows junction escapes.
 *
 * Never throws for hostile input; all failures are typed denials.
 */
export function resolveSafePath(
  rootDir: string,
  userInput: string,
  options?: ResolveSafePathOptions,
): PathDecision {
  // Step 1: lexical policy first — no filesystem access whatsoever.
  const lexical = validateRelativePath(userInput, {
    maxDepth: options?.maxDepth ?? DEFAULT_MAX_DEPTH,
    maxPathLength: options?.maxPathLength ?? DEFAULT_MAX_PATH_LENGTH,
  });
  if (!lexical.ok) {
    return lexical;
  }

  const fsOps = options?.fsOps ?? nodeFsOps;

  // Step 2: canonicalize the root so prefix comparisons use real paths.
  let canonicalRoot: string;
  try {
    canonicalRoot = fsOps.realpathSync(rootDir);
  } catch {
    return deny(
      'OUTSIDE_ROOT',
      userInput,
      `root directory ${JSON.stringify(rootDir)} could not be canonicalized`,
    );
  }

  // Step 3: walk existing ancestors looking for symlink / junction escapes.
  let walk = canonicalRoot;
  let unresolvedIndex = lexical.segments.length;

  for (let i = 0; i < lexical.segments.length; i += 1) {
    const segment = lexical.segments[i];
    if (segment === undefined) {
      return deny('OUTSIDE_ROOT', userInput, 'internal segment resolution failed');
    }

    const candidate = join(walk, segment);

    let stat: FsStatsLike;
    try {
      stat = fsOps.lstatSync(candidate);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT' || !fsOps.existsSync(candidate)) {
        unresolvedIndex = i;
        break;
      }
      return deny(
        'OUTSIDE_ROOT',
        userInput,
        `could not inspect ${JSON.stringify(candidate)} while resolving the path`,
      );
    }

    let real: string;
    try {
      real = fsOps.realpathSync(candidate);
    } catch {
      return deny(
        stat.isSymbolicLink() ? 'SYMLINK_ESCAPE' : 'OUTSIDE_ROOT',
        userInput,
        stat.isSymbolicLink()
          ? `dangling symlink ${JSON.stringify(candidate)} rejected (fail-closed)`
          : `could not canonicalize ${JSON.stringify(candidate)}`,
      );
    }

    if (!isWithin(canonicalRoot, real)) {
      return deny(
        stat.isSymbolicLink() ? 'SYMLINK_ESCAPE' : 'OUTSIDE_ROOT',
        userInput,
        `path escapes canonical root: ${JSON.stringify(real)} is outside ${JSON.stringify(canonicalRoot)}`,
      );
    }

    walk = real;
    unresolvedIndex = i + 1;
  }

  let finalPath = walk;
  for (let i = unresolvedIndex; i < lexical.segments.length; i += 1) {
    const segment = lexical.segments[i];
    if (segment === undefined) {
      return deny('OUTSIDE_ROOT', userInput, 'internal segment resolution failed');
    }
    finalPath = join(finalPath, segment);
  }

  if (!isWithin(canonicalRoot, finalPath)) {
    return deny(
      'OUTSIDE_ROOT',
      userInput,
      `resolved path ${JSON.stringify(finalPath)} is outside ${JSON.stringify(canonicalRoot)}`,
    );
  }

  const abs = join(canonicalRoot, ...lexical.segments);

  return { ok: true, abs, real: finalPath };
}
