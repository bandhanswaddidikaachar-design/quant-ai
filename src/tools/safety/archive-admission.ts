// ============================================================================
// QuantAI Safety — ZIP Archive Admission Control
// ============================================================================
// A zero-dependency ZIP Central Directory inspector. It parses archive metadata
// only (no extraction, no decompression) so hostile archives are rejected
// BEFORE any filesystem write.
//
// This is path safety, not an OS sandbox: see docs/security/fs-safe.md.

import { readFileSync } from 'node:fs';
import { join, resolve as resolvePath, sep } from 'node:path';

import {
  DEFAULT_MAX_DEPTH,
  DEFAULT_MAX_PATH_LENGTH,
  validateRelativePath,
  type PathDenialCode,
} from './path-policy.js';

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_DIRECTORY_SIGNATURE = 0x02014b50;
const EOCD_MIN_SIZE = 22;
const MAX_COMMENT_SIZE = 0xffff;
const CENTRAL_DIRECTORY_HEADER_SIZE = 46;

const S_IFMT = 0o170000;
const S_IFIFO = 0o010000;
const S_IFCHR = 0o020000;
const S_IFBLK = 0o060000;
const S_IFLNK = 0o120000;
const S_IFSOCK = 0o140000;

const NON_REGULAR_FILE_TYPES = new Set([S_IFIFO, S_IFCHR, S_IFBLK, S_IFLNK, S_IFSOCK]);

export const DEFAULT_MAX_ARCHIVE_ENTRIES = 10_000;
export const DEFAULT_MAX_ARCHIVE_RATIO = 100;
export const DEFAULT_MAX_TOTAL_UNCOMPRESSED = 536_870_912; // 512 MiB

export interface ArchiveLimits {
  maxEntries?: number;
  maxDepth?: number;
  maxPathLength?: number;
  maxRatio?: number;
  maxTotalUncompressed?: number;
  /** Logical label used in denial messages (defaults to the archive path). */
  label?: string;
}

export interface ZipEntrySummary {
  name: string;
  compressedSize: number;
  uncompressedSize: number;
  ratio: number;
  unixMode: number | null;
  isDirectory: boolean;
}

export interface ArchiveInspectionSuccess {
  ok: true;
  entries: ZipEntrySummary[];
  totalUncompressed: number;
}

export interface ArchiveInspectionFailure {
  ok: false;
  code: PathDenialCode;
  input: string;
  detail: string;
}

export type ArchiveInspection = ArchiveInspectionSuccess | ArchiveInspectionFailure;

class MalformedZipError extends Error {
  public constructor(detail: string) {
    super(detail);
    this.name = 'MalformedZipError';
  }
}

function ensureRange(buffer: Buffer, offset: number, size: number, what: string): void {
  if (offset < 0 || size < 0 || offset + size > buffer.length) {
    throw new MalformedZipError(`${what} extends past the end of the archive`);
  }
}

function readUInt16(buffer: Buffer, offset: number, what: string): number {
  ensureRange(buffer, offset, 2, what);
  return buffer.readUInt16LE(offset);
}

function readUInt32(buffer: Buffer, offset: number, what: string): number {
  ensureRange(buffer, offset, 4, what);
  return buffer.readUInt32LE(offset);
}

function findEndOfCentralDirectory(buffer: Buffer): number {
  if (buffer.length < EOCD_MIN_SIZE) {
    throw new MalformedZipError('archive is too small to contain an end-of-central-directory record');
  }

  const lowest = Math.max(0, buffer.length - EOCD_MIN_SIZE - MAX_COMMENT_SIZE);
  for (let offset = buffer.length - EOCD_MIN_SIZE; offset >= lowest; offset -= 1) {
    if (buffer.readUInt32LE(offset) === EOCD_SIGNATURE) {
      const commentLength = buffer.readUInt16LE(offset + 20);
      if (offset + EOCD_MIN_SIZE + commentLength === buffer.length) {
        const dirSize = buffer.readUInt32LE(offset + 12);
        const dirOffset = buffer.readUInt32LE(offset + 16);
        if (dirOffset + dirSize === offset) {
          return offset;
        }
      }
    }
  }

  throw new MalformedZipError('valid end-of-central-directory record not found');
}

function normalizedRoot(rootDir: string): string {
  return resolvePath(rootDir);
}

function isWithin(root: string, candidate: string): boolean {
  const caseInsensitive = process.platform === 'win32';
  const normalize = (value: string): string => {
    const withSeparators = caseInsensitive ? value.replace(/\//g, sep) : value;
    return caseInsensitive ? withSeparators.toLowerCase() : withSeparators;
  };

  const normalizedRoot = normalize(root);
  const normalizedCandidate = normalize(candidate);

  if (normalizedCandidate === normalizedRoot) {
    return true;
  }

  const boundary = normalizedRoot.endsWith(sep) ? normalizedRoot : `${normalizedRoot}${sep}`;
  return normalizedCandidate.startsWith(boundary);
}

function mapLexicalCode(code: PathDenialCode): PathDenialCode {
  return code === 'TOO_DEEP' || code === 'TOO_LARGE' ? code : 'ARCHIVE_SLIP';
}

function failure(
  code: PathDenialCode,
  input: string,
  detail: string,
): ArchiveInspectionFailure {
  return { ok: false, code, input, detail };
}

/**
 * Inspect a ZIP archive held in memory. Never throws on hostile or malformed
 * input; every problem becomes a typed denial.
 */
export function inspectZipBuffer(
  buffer: Buffer,
  rootDir: string,
  limits?: ArchiveLimits,
): ArchiveInspection {
  const label = limits?.label ?? '<buffer>';
  const maxEntries = limits?.maxEntries ?? DEFAULT_MAX_ARCHIVE_ENTRIES;
  const maxDepth = limits?.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxPathLength = limits?.maxPathLength ?? DEFAULT_MAX_PATH_LENGTH;
  const maxRatio = limits?.maxRatio ?? DEFAULT_MAX_ARCHIVE_RATIO;
  const maxTotalUncompressed = limits?.maxTotalUncompressed ?? DEFAULT_MAX_TOTAL_UNCOMPRESSED;

  try {
    const eocdOffset = findEndOfCentralDirectory(buffer);
    const totalEntries = readUInt16(buffer, eocdOffset + 10, 'EOCD total entry count');
    const directorySize = readUInt32(buffer, eocdOffset + 12, 'EOCD central directory size');
    const directoryOffset = readUInt32(buffer, eocdOffset + 16, 'EOCD central directory offset');

    if (directoryOffset > buffer.length || directoryOffset + directorySize > buffer.length) {
      throw new MalformedZipError('central directory range is outside the archive');
    }

    if (totalEntries > maxEntries) {
      return failure(
        'ARCHIVE_BOMB',
        label,
        `archive declares ${totalEntries} entries, exceeding the limit of ${maxEntries}`,
      );
    }

    const root = normalizedRoot(rootDir);
    const entries: ZipEntrySummary[] = [];
    let totalUncompressed = 0;
    let offset = directoryOffset;
    const directoryEnd = directoryOffset + directorySize;

    for (let index = 0; index < totalEntries; index += 1) {
      if (offset + CENTRAL_DIRECTORY_HEADER_SIZE > directoryEnd) {
        throw new MalformedZipError(
          `central directory entry ${index} exceeds declared central directory bounds`,
        );
      }

      const signature = readUInt32(buffer, offset, 'central directory signature');
      if (signature !== CENTRAL_DIRECTORY_SIGNATURE) {
        throw new MalformedZipError(
          `central directory entry ${index} has an invalid signature 0x${signature.toString(16)}`,
        );
      }

      const compressedSize = readUInt32(buffer, offset + 20, 'entry compressed size');
      const uncompressedSize = readUInt32(buffer, offset + 24, 'entry uncompressed size');
      const nameLength = readUInt16(buffer, offset + 28, 'entry filename length');
      const extraLength = readUInt16(buffer, offset + 30, 'entry extra-field length');
      const commentLength = readUInt16(buffer, offset + 32, 'entry comment length');
      const externalAttributes = readUInt32(buffer, offset + 38, 'entry external attributes');

      const variableSize = nameLength + extraLength + commentLength;
      if (offset + CENTRAL_DIRECTORY_HEADER_SIZE + variableSize > directoryEnd) {
        throw new MalformedZipError(
          `central directory entry ${index} variable fields exceed declared directory bounds`,
        );
      }
      ensureRange(buffer, offset + CENTRAL_DIRECTORY_HEADER_SIZE, variableSize, 'entry variable fields');

      const nameStart = offset + CENTRAL_DIRECTORY_HEADER_SIZE;
      const name = buffer.toString('utf8', nameStart, nameStart + nameLength);

      if (name.length === 0) {
        throw new MalformedZipError(`central directory entry ${index} has an empty filename`);
      }

      const unixMode = (externalAttributes >>> 16) & 0xffff;
      const fileType = unixMode & S_IFMT;

      if (NON_REGULAR_FILE_TYPES.has(fileType)) {
        return failure(
          'ARCHIVE_SLIP',
          name,
          `entry ${JSON.stringify(name)} is a symlink, FIFO, socket, or device (unix mode 0o${unixMode.toString(8)})`,
        );
      }

      const lexical = validateRelativePath(name, {
        maxDepth,
        maxPathLength,
      });

      if (!lexical.ok) {
        return failure(
          mapLexicalCode(lexical.code),
          name,
          `entry ${JSON.stringify(name)} rejected: ${lexical.detail}`,
        );
      }

      const entryPath = join(root, ...lexical.segments);
      if (!isWithin(root, entryPath)) {
        return failure(
          'ARCHIVE_SLIP',
          name,
          `entry ${JSON.stringify(name)} resolves outside the extraction root`,
        );
      }

      const ratio = uncompressedSize / Math.max(compressedSize, 1);
      if (ratio > maxRatio) {
        return failure(
          'ARCHIVE_BOMB',
          name,
          `entry ${JSON.stringify(name)} expansion ratio ${ratio.toFixed(1)}:1 exceeds ${maxRatio}:1`,
        );
      }

      totalUncompressed += uncompressedSize;
      if (totalUncompressed > maxTotalUncompressed) {
        return failure(
          'ARCHIVE_BOMB',
          name,
          `total uncompressed size ${totalUncompressed} exceeds ${maxTotalUncompressed} bytes`,
        );
      }

      entries.push({
        name,
        compressedSize,
        uncompressedSize,
        ratio,
        unixMode,
        isDirectory: name.endsWith('/'),
      });

      offset = nameStart + variableSize;
    }

    if (entries.length !== totalEntries) {
      throw new MalformedZipError(
        `parsed ${entries.length} entries but EOCD declared ${totalEntries}`,
      );
    }

    return { ok: true, entries, totalUncompressed };
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'unknown archive parsing error';
    return failure('ARCHIVE_SLIP', label, `malformed ZIP archive: ${detail}`);
  }
}

/**
 * Read `zipPath` from disk and inspect it with `inspectZipBuffer`.
 */
export function inspectZipFile(
  zipPath: string,
  rootDir: string,
  limits?: ArchiveLimits,
): ArchiveInspection {
  let buffer: Buffer;
  try {
    buffer = readFileSync(zipPath);
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'unknown read error';
    return failure('ARCHIVE_SLIP', zipPath, `could not read archive: ${detail}`);
  }

  return inspectZipBuffer(buffer, rootDir, { ...limits, label: limits?.label ?? zipPath });
}
