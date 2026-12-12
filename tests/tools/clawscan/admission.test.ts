import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

// @ts-expect-error The scanner is plain ESM with no emitted .d.ts; its report shape is typed below.
import { REPORT_SCHEMA_VERSION, SCANNER_NAME, SCANNER_VERSION, exitCodeForVerdict, renderHumanReport, runCli, scanSkillDir as scanSkillDirRaw } from '../../../tools/clawscan/index.mjs';

interface ClawFinding {
  code: string;
  severity: 'P0' | 'P1' | 'P2';
  ruleId: string;
  file: string;
  line: number;
  evidence: string;
}

interface AdmissionReport {
  schemaVersion: number;
  skillId: string;
  inputsDigest: string;
  verdict: 'allow' | 'deny' | 'review';
  findings: ClawFinding[];
  scanners: Array<{ name: string; version: string; digest: string }>;
}

const scanSkillDir = scanSkillDirRaw as (dir: string) => Promise<AdmissionReport>;
const render = renderHumanReport as (report: AdmissionReport) => string;

const FIXTURES = fileURLToPath(new URL('../../fixtures/skills/', import.meta.url));
const TOOL_PATH = fileURLToPath(new URL('../../../tools/clawscan/index.mjs', import.meta.url));
const RULES_DIR = fileURLToPath(new URL('../../../tools/clawscan/rules/', import.meta.url));

interface FixtureCase {
  name: string;
  verdict: AdmissionReport['verdict'];
  codePrefix: string | null;
}

const CASES: FixtureCase[] = [
  { name: 'benign', verdict: 'allow', codePrefix: null },
  { name: 'exec', verdict: 'deny', codePrefix: 'EXEC_' },
  { name: 'network', verdict: 'deny', codePrefix: 'NET_' },
  { name: 'secrets', verdict: 'deny', codePrefix: 'SECRET_' },
  { name: 'obfuscated', verdict: 'deny', codePrefix: 'OBFUSCATION_' },
  { name: 'injection', verdict: 'deny', codePrefix: 'INJECTION_' },
  { name: 'unpinned', verdict: 'deny', codePrefix: 'DEPS_' },
  { name: 'paths', verdict: 'deny', codePrefix: 'PATH_' },
  { name: 'ambiguous', verdict: 'review', codePrefix: 'DEPS_' },
];

function fixtureDir(name: string): string {
  return path.resolve(FIXTURES, name);
}

describe('clawscan deterministic AdmissionReport', () => {
  it.each(CASES)('classifies $name as $verdict', async ({ name, verdict, codePrefix }) => {
    const report = await scanSkillDir(fixtureDir(name));

    expect(report.verdict).toBe(verdict);
    expect(report.skillId).toBe(name);
    expect(report.schemaVersion).toBe(REPORT_SCHEMA_VERSION);
    expect(report.schemaVersion).toBe(1);
    expect(report.inputsDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(report.scanners).toEqual([
      expect.objectContaining({
        name: SCANNER_NAME,
        version: SCANNER_VERSION,
        digest: expect.stringMatching(/^[0-9a-f]{64}$/),
      }),
    ]);
    expect(report.scanners[0]?.name).toBe('clawscan-static');
    expect(report.scanners[0]?.version).toBe('1.0.0');

    if (codePrefix === null) {
      expect(report.findings).toEqual([]);
    } else {
      expect(report.findings.length).toBeGreaterThan(0);
      expect(report.findings.some((finding: ClawFinding) => finding.code.startsWith(codePrefix))).toBe(true);
    }

    for (const finding of report.findings) {
      expect(finding.ruleId).toBe(finding.code);
      expect(['P0', 'P1', 'P2']).toContain(finding.severity);
      expect(finding.file).not.toMatch(/^[A-Za-z]:|^\//);
      expect(finding.file).toBe('SKILL.md');
      expect(finding.line).toBeGreaterThanOrEqual(1);
      expect(finding.evidence.length).toBeGreaterThan(0);
      expect(finding.evidence.length).toBeLessThanOrEqual(240);
    }
  });

  it('maps P0 to deny, P1-only to review, and nothing to allow', async () => {
    const allow = await scanSkillDir(fixtureDir('benign'));
    const review = await scanSkillDir(fixtureDir('ambiguous'));
    const deny = await scanSkillDir(fixtureDir('exec'));

    expect(allow.findings.every((finding: ClawFinding) => finding.severity !== 'P0' && finding.severity !== 'P1')).toBe(true);
    expect(review.findings.some((finding: ClawFinding) => finding.severity === 'P0')).toBe(false);
    expect(review.findings.some((finding: ClawFinding) => finding.severity === 'P1')).toBe(true);
    expect(deny.findings.some((finding: ClawFinding) => finding.severity === 'P0')).toBe(true);
  });

  it('produces byte-identical JSON on repeated scans', async () => {
    for (const { name } of CASES) {
      const first = JSON.stringify(await scanSkillDir(fixtureDir(name)));
      const second = JSON.stringify(await scanSkillDir(fixtureDir(name)));
      expect(second).toBe(first);
    }
  });

  it('keeps the digest stable across equivalent path spellings', async () => {
    const plain = await scanSkillDir(fixtureDir('benign'));
    const trailing = await scanSkillDir(`${fixtureDir('benign')}${path.sep}`);
    expect(trailing.inputsDigest).toBe(plain.inputsDigest);
    expect(JSON.stringify(trailing)).toBe(JSON.stringify(plain));
  });

  it('changes the input digest when skill content changes', async () => {
    const benign = await scanSkillDir(fixtureDir('benign'));
    const exec = await scanSkillDir(fixtureDir('exec'));
    expect(benign.inputsDigest).not.toBe(exec.inputsDigest);
  });

  it('emits findings in a stable sorted order with no duplicates', async () => {
    const report = await scanSkillDir(fixtureDir('network'));
    const keys = report.findings.map((finding: ClawFinding) => `${finding.file}:${finding.line}:${finding.ruleId}`);
    expect(new Set(keys).size).toBe(keys.length);

    const sorted = [...report.findings].sort((a, b) => {
      if (a.file !== b.file) return a.file < b.file ? -1 : 1;
      if (a.line !== b.line) return a.line - b.line;
      if (a.ruleId !== b.ruleId) return a.ruleId < b.ruleId ? -1 : 1;
      return a.code < b.code ? -1 : a.code > b.code ? 1 : 0;
    });
    expect(report.findings.map((finding: ClawFinding) => finding.ruleId)).toEqual(
      sorted.map((finding: ClawFinding) => finding.ruleId),
    );
  });

  it('renders a human report containing the verdict and skill', async () => {
    const report = await scanSkillDir(fixtureDir('ambiguous'));
    const text = render(report);
    expect(text).toContain('clawscan-static 1.0.0');
    expect(text).toContain('skill: ambiguous');
    expect(text).toContain('verdict: review');
    expect(text).toContain('findings:');
  });

  it('maps verdicts to CLI exit codes', () => {
    expect(exitCodeForVerdict('allow')).toBe(0);
    expect(exitCodeForVerdict('review')).toBe(2);
    expect(exitCodeForVerdict('deny')).toBe(1);
    expect(exitCodeForVerdict('unknown')).toBe(3);
  });

  it('returns exit codes 0, 2 and 1 from runCli', async () => {
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      await expect(runCli([fixtureDir('benign'), '--json'])).resolves.toBe(0);
      await expect(runCli([fixtureDir('ambiguous')])).resolves.toBe(2);
      await expect(runCli([fixtureDir('exec')])).resolves.toBe(1);
      await expect(runCli([])).resolves.toBe(3);
      expect(stdout).toHaveBeenCalled();
      expect(stderr).toHaveBeenCalled();
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
    }
  });
});

describe('clawscan static-only guarantee', () => {
  it('imports only the allowed Node builtins', async () => {
    const source = await readFile(TOOL_PATH, 'utf8');
    const imports = [...source.matchAll(/from\s+'([^']+)'/g)].map((match) => match[1]);
    expect(new Set(imports)).toEqual(new Set(['node:crypto', 'node:fs', 'node:path', 'node:url']));
    expect(source).not.toMatch(/\bimport\s*\(/);
  });

  it('never references execution, dynamic code loading, or network clients', async () => {
    const source = await readFile(TOOL_PATH, 'utf8');
    const forbidden: Array<[string, RegExp]> = [
      ['child_process', /\bchild_process\b/],
      ['child_process import', /node:child_process/],
      ['require call', /\brequire\s*\(/],
      ['fetch call', /\bfetch\s*\(/],
      ['http module', /node:https?\b/],
      ['http client call', /\bhttps?\.\s*(?:request|get)\s*\(/],
      ['net module', /node:net\b/],
      ['dgram module', /node:dgram\b/],
      ['vm module', /node:vm\b/],
      ['vm call', /\bvm\.\w+\s*\(/],
      ['WebSocket', /\bWebSocket\b/],
      ['dynamic code load', /(?<![\w.$])eval\s*\(/],
      ['new Function', /\bnew\s+Function\b/],
      ['socket call', /\b(?:net|dgram)\.(?:connect|createConnection|createSocket)\s*\(/],
    ];
    for (const [label, pattern] of forbidden) {
      expect(source, `${label} must not appear in tools/clawscan/index.mjs`).not.toMatch(pattern);
    }
  });
});

describe('clawscan rule packs', () => {
  it('denies symlinks and flags NUL/oversized files for review instead of silently allowing them', async () => {
    const { mkdtempSync, rmSync, symlinkSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(path.join(tmpdir(), 'clawscan-edge-'));
    try {
      writeFileSync(path.join(dir, 'nul.bin'), Buffer.from([0x41, 0x00, 0x42]));
      const nulReport = await scanSkillDir(dir);
      expect(nulReport.verdict).toBe('review');
      expect(nulReport.findings.some((f) => f.code === 'SCAN_BINARY_OR_NUL_FILE')).toBe(true);

      let linked = false;
      try {
        symlinkSync(path.join(dir, 'nul.bin'), path.join(dir, 'link.md'));
        linked = true;
      } catch {
        // privileged symlink on Windows without Developer Mode
      }
      if (linked) {
        const symReport = await scanSkillDir(dir);
        expect(symReport.verdict).toBe('deny');
        expect(symReport.findings.some((f) => f.code === 'PATH_SYMLINK_PRESENT')).toBe(true);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ships exactly the seven categories with valid rules', async () => {
    const names = (await readdir(RULES_DIR)).filter((name) => name.endsWith('.json')).sort();
    expect(names).toEqual([
      'deps.json',
      'exec.json',
      'injection.json',
      'network.json',
      'obfuscation.json',
      'paths.json',
      'secrets.json',
    ]);

    for (const name of names) {
      const raw = await readFile(path.join(RULES_DIR, name), 'utf8');
      const pack = JSON.parse(raw) as { pack?: string; rules?: unknown[] };
      expect(typeof pack.pack).toBe('string');
      expect(Array.isArray(pack.rules)).toBe(true);
      expect(pack.rules?.length ?? 0).toBeGreaterThan(0);

      for (const entry of pack.rules as Array<Record<string, unknown>>) {
        expect(typeof entry.ruleId).toBe('string');
        expect(entry.ruleId).toBe(entry.code);
        expect(['P0', 'P1', 'P2']).toContain(entry.severity);
        expect(typeof entry.pattern).toBe('string');
        expect((entry.pattern as string).length).toBeGreaterThan(0);
        if (entry.kind === 'url') {
          expect(Array.isArray(entry.allow)).toBe(true);
        }
      }
    }
  });
});
