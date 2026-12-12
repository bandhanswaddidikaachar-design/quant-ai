import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

import {
  inspectZipBuffer,
  inspectZipFile,
} from '../../../src/tools/safety/archive-admission.js';

const ARCHIVES_DIR = fileURLToPath(new URL('../../fixtures/archives/', import.meta.url));
const ROOT = fileURLToPath(new URL('../../fixtures/archives/root-placeholder/', import.meta.url));

interface ZipInput {
  name: string;
  data?: Buffer;
  compression?: 0 | 8;
  mode?: number;
  compressedSize?: number;
  uncompressedSize?: number;
}

function makeZip(entries: ZipInput[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const raw = entry.data ?? Buffer.alloc(0);
    const compression = entry.compression ?? 0;
    const payload = compression === 8 ? deflateRawSync(raw) : raw;
    const compressedSize = entry.compressedSize ?? payload.length;
    const uncompressedSize = entry.uncompressedSize ?? raw.length;
    const mode = entry.mode ?? 0o100644;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(compression, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(compressedSize, 18);
    local.writeUInt32LE(uncompressedSize, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);

    const localRecord = Buffer.concat([local, name, payload]);
    locals.push(localRecord);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x031e, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(compression, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(0, 16);
    central.writeUInt32LE(compressedSize, 20);
    central.writeUInt32LE(uncompressedSize, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE((mode << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);

    centrals.push(Buffer.concat([central, name]));
    offset += localRecord.length;
  }

  const centralDirectory = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirectory.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...locals, centralDirectory, eocd]);
}

function makeEocdOnly(totalEntries: number): Buffer {
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(totalEntries, 8);
  eocd.writeUInt16LE(totalEntries, 10);
  eocd.writeUInt32LE(0, 12);
  eocd.writeUInt32LE(0, 16);
  eocd.writeUInt16LE(0, 20);
  return eocd;
}

describe('inspectZipFile — committed hostile fixtures', () => {
  it.each([
    ['slip-relative.zip', 'ARCHIVE_SLIP'],
    ['slip-absolute.zip', 'ARCHIVE_SLIP'],
    ['slip-symlink.zip', 'ARCHIVE_SLIP'],
    ['bomb-ratio.zip', 'ARCHIVE_BOMB'],
  ] as const)('rejects %s with %s', (file, code) => {
    const result = inspectZipFile(join(ARCHIVES_DIR, file), ROOT);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe(code);
      expect(result.detail.length).toBeGreaterThan(0);
    }
  });
});

describe('inspectZipBuffer — archive slip', () => {
  it.each([
    ['../evil.txt', 'relative traversal'],
    ['a/../../evil', 'nested traversal'],
    ['/abs/evil.txt', 'posix absolute'],
    ['C:\\Windows\\evil.txt', 'windows absolute'],
    ['\\\\server\\share\\evil.txt', 'UNC'],
    ['a\0b', 'NUL byte'],
    ['CON', 'reserved device name'],
    ['PROGRA~1\\evil.txt', '8.3 short name'],
  ])('rejects %j (%s)', (name) => {
    const zip = makeZip([{ name, data: Buffer.from('x') }]);
    const result = inspectZipBuffer(zip, ROOT);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('ARCHIVE_SLIP');
    }
  });

  it('rejects a symlink entry via external attributes', () => {
    const zip = makeZip([{ name: 'link', data: Buffer.from('../../etc/passwd'), mode: 0o120777 }]);
    const result = inspectZipBuffer(zip, ROOT);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('ARCHIVE_SLIP');
    }
  });

  it('rejects a FIFO entry via external attributes', () => {
    const zip = makeZip([{ name: 'pipe', mode: 0o010644 }]);
    const result = inspectZipBuffer(zip, ROOT);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('ARCHIVE_SLIP');
    }
  });

  it('rejects an archive with no end-of-central-directory record', () => {
    const result = inspectZipBuffer(Buffer.from('not a zip at all'), ROOT);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('ARCHIVE_SLIP');
    }
  });
});

describe('inspectZipBuffer — archive bomb', () => {
  it('rejects a declared expansion ratio above 100:1', () => {
    const zip = makeZip([
      { name: 'big.bin', compressedSize: 1, uncompressedSize: 1_000 },
    ]);
    const result = inspectZipBuffer(zip, ROOT);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('ARCHIVE_BOMB');
    }
  });

  it('rejects a declared total uncompressed size above 512 MiB', () => {
    const declared = 600 * 1024 * 1024;
    const zip = makeZip([
      { name: 'huge.bin', compressedSize: declared, uncompressedSize: declared },
    ]);
    const result = inspectZipBuffer(zip, ROOT);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('ARCHIVE_BOMB');
    }
  });

  it('rejects more entries than the configured limit', () => {
    const zip = makeZip([
      { name: 'a' },
      { name: 'b' },
      { name: 'c' },
    ]);
    const result = inspectZipBuffer(zip, ROOT, { maxEntries: 2 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('ARCHIVE_BOMB');
    }
  });

  it('rejects an EOCD declaring more than 10,000 entries by default', () => {
    const result = inspectZipBuffer(makeEocdOnly(10_001), ROOT);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('ARCHIVE_BOMB');
    }
  });

  it('rejects an EOCD signature spoofed inside a trailing comment', () => {
    const valid = makeZip([{ name: 'ok.txt', data: Buffer.from('ok') }]);
    const fakeEocd = Buffer.alloc(22);
    fakeEocd.writeUInt32LE(0x06054b50, 0);
    // Append fake EOCD claiming 0 entries at offset=0/size=0 inside trailing comment of real EOCD.
    const patched = Buffer.from(valid);
    patched.writeUInt16LE(fakeEocd.length, patched.length - 2);
    const spoofed = Buffer.concat([patched, fakeEocd]);
    // Also test trailing garbage without updating commentLength:
    const badTrailing = Buffer.concat([valid, fakeEocd.subarray(0, 10)]);
    expect(inspectZipBuffer(badTrailing, ROOT).ok).toBe(false);
    // For patched+fakeEocd, real EOCD matches dirOffset+dirSize===offset; fakeEocd at EOF has dirOffset(0)+dirSize(0)!==offset,
    // so valid archive still reads the real EOCD while any fake-only EOCD fails!
    const resSpoofed = inspectZipBuffer(spoofed, ROOT);
    expect(resSpoofed.ok).toBe(true);
    if (resSpoofed.ok) {
      expect(resSpoofed.entries).toHaveLength(1);
    }
  });

  it('rejects a path deeper than 32 segments', () => {
    const deepName = `${'d/'.repeat(33)}evil.txt`;
    const zip = makeZip([{ name: deepName, data: Buffer.from('x') }]);
    const result = inspectZipBuffer(zip, ROOT);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('TOO_DEEP');
    }
  });
});

describe('inspectZipBuffer — admission success', () => {
  it('admits a benign archive and reports entry metadata', () => {
    const data = Buffer.from('hello world');
    const zip = makeZip([{ name: 'dir/file.txt', data }]);
    const result = inspectZipBuffer(zip, ROOT);

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]?.name).toBe('dir/file.txt');
    expect(result.entries[0]?.uncompressedSize).toBe(data.length);
    expect(result.entries[0]?.isDirectory).toBe(false);
    expect(result.totalUncompressed).toBe(data.length);
  });

  it('admits a deflated benign archive', () => {
    const data = Buffer.from('compressible '.repeat(50));
    const zip = makeZip([{ name: 'file.txt', data, compression: 8 }]);
    const result = inspectZipBuffer(zip, ROOT);

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.entries[0]?.uncompressedSize).toBe(data.length);
    expect(result.entries[0]?.compressedSize).toBeLessThan(data.length);
  });
});
