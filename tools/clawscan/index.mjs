#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SCANNER_NAME = 'clawscan-static';
export const SCANNER_VERSION = '1.0.0';
export const REPORT_SCHEMA_VERSION = 1;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RULES_DIR = path.join(HERE, 'rules');
const MAX_TEXT_BYTES = 4 * 1024 * 1024;
const EVIDENCE_LIMIT = 240;

const USAGE = [
  'Usage: node tools/clawscan/index.mjs <skill-dir> [--json]',
  '',
  'Statically inspects a skill directory and prints an AdmissionReport.',
  'Exit codes: 0 = allow, 2 = review, 1 = deny, 3 = usage or I/O error.',
].join('\n');

const EXIT_CODES = { allow: 0, review: 2, deny: 1 };

function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

function compareStrings(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function clipEvidence(value) {
  const text = String(value === null || value === undefined ? '' : value)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim();
  if (text.length === 0) return '(match)';
  return text.length > EVIDENCE_LIMIT ? `${text.slice(0, EVIDENCE_LIMIT)}...` : text;
}

async function collectFiles(root) {
  const files = [];

  async function visit(absDir, relDir) {
    const dirents = await fs.readdir(absDir, { withFileTypes: true });
    const names = dirents.map((entry) => entry.name).sort(compareStrings);
    for (const name of names) {
      const abs = path.join(absDir, name);
      const rel = relDir ? `${relDir}/${name}` : name;
      const stats = await fs.lstat(abs);
      if (stats.isSymbolicLink()) {
        files.push({ abs, rel, isSymlink: true });
        continue;
      }
      if (stats.isDirectory()) {
        await visit(abs, rel);
        continue;
      }
      if (!stats.isFile()) continue;
      files.push({ abs, rel, isSymlink: false });
    }
  }

  await visit(root, '');
  files.sort((a, b) => compareStrings(a.rel, b.rel));
  return files;
}

let packsPromise = null;

async function loadRulePacks() {
  if (packsPromise === null) {
    packsPromise = (async () => {
      const names = (await fs.readdir(RULES_DIR))
        .filter((name) => name.endsWith('.json'))
        .sort(compareStrings);
      if (names.length === 0) throw new Error('no rule packs found in tools/clawscan/rules');
      const packs = [];
      for (const name of names) {
        const raw = await fs.readFile(path.join(RULES_DIR, name), 'utf8');
        let parsed;
        try {
          parsed = JSON.parse(raw);
        } catch (error) {
          throw new Error(`invalid rule pack ${name}: ${error.message}`);
        }
        packs.push({ name, raw: Buffer.from(raw, 'utf8'), parsed });
      }
      return packs;
    })();
  }
  return packsPromise;
}

function packDigest(packs) {
  const hash = createHash('sha256');
  for (const pack of packs) {
    hash.update(pack.name, 'utf8');
    hash.update('\u0000');
    hash.update(pack.raw);
    hash.update('\n');
  }
  return hash.digest('hex');
}

function compileRules(packs) {
  const rules = [];
  for (const pack of packs) {
    const list = pack.parsed === null || typeof pack.parsed !== 'object' ? null : pack.parsed.rules;
    if (!Array.isArray(list)) {
      throw new Error(`rule pack ${pack.name} must contain a rules array`);
    }
    for (const entry of list) {
      const ruleId = String(entry.ruleId || '');
      const code = String(entry.code || '');
      const severity = String(entry.severity || '');
      if (ruleId === '' || code === '' || ruleId !== code) {
        throw new Error(`rule pack ${pack.name} has a rule with a missing or mismatched ruleId/code`);
      }
      if (severity !== 'P0' && severity !== 'P1' && severity !== 'P2') {
        throw new Error(`rule ${ruleId} has invalid severity ${severity}`);
      }
      if (typeof entry.pattern !== 'string' || entry.pattern.length === 0) {
        throw new Error(`rule ${ruleId} is missing a pattern`);
      }
      const kind = entry.kind === 'url' ? 'url' : 'regex';
      let flags = String(entry.flags || '');
      if (kind === 'regex') flags = flags.replace(/g/g, '');
      let pattern;
      try {
        pattern = new RegExp(entry.pattern, flags);
      } catch (error) {
        throw new Error(`rule ${ruleId} has an invalid pattern: ${error.message}`);
      }
      const allow = Array.isArray(entry.allow)
        ? entry.allow.map((source) => new RegExp(String(source), 'i'))
        : [];
      let unless = null;
      if (entry.unless !== undefined && entry.unless !== null) {
        unless = new RegExp(String(entry.unless), '');
      }
      rules.push({ ruleId, code, severity, kind, pattern, allow, unless });
    }
  }
  if (rules.length === 0) throw new Error('no rules were compiled');
  return rules;
}

function matchRule(rule, line) {
  if (rule.kind === 'url') {
    const hits = [...line.matchAll(rule.pattern)];
    for (const hit of hits) {
      const candidate = hit[0];
      const allowed = rule.allow.some((pattern) => pattern.test(candidate));
      if (!allowed) return candidate;
    }
    return null;
  }
  if (!rule.pattern.test(line)) return null;
  if (rule.unless !== null && rule.unless.test(line)) return null;
  return line;
}

function scanText(rel, text, rules) {
  const findings = [];
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].replace(/\r$/, '');
    if (line.length === 0) continue;
    for (const rule of rules) {
      const evidence = matchRule(rule, line);
      if (evidence === null) continue;
      findings.push({
        code: rule.code,
        severity: rule.severity,
        ruleId: rule.ruleId,
        file: rel,
        line: index + 1,
        evidence: clipEvidence(evidence),
      });
    }
  }
  return findings;
}

function compareFindings(a, b) {
  return (
    compareStrings(a.file, b.file) ||
    a.line - b.line ||
    compareStrings(a.ruleId, b.ruleId) ||
    compareStrings(a.code, b.code)
  );
}

function digestInputs(contents) {
  const hash = createHash('sha256');
  for (const entry of contents) {
    hash.update(entry.rel, 'utf8');
    hash.update('\u0000');
    hash.update(String(entry.buffer.length), 'utf8');
    hash.update('\u0000');
    hash.update(entry.buffer);
    hash.update('\n');
  }
  return hash.digest('hex');
}

function verdictFor(findings) {
  let hasP0 = false;
  let hasP1 = false;
  for (const finding of findings) {
    if (finding.severity === 'P0') hasP0 = true;
    else if (finding.severity === 'P1') hasP1 = true;
  }
  if (hasP0) return 'deny';
  if (hasP1) return 'review';
  return 'allow';
}

export async function scanSkillDir(skillDir) {
  if (typeof skillDir !== 'string' || skillDir.trim() === '') {
    throw new Error('scanSkillDir requires a non-empty directory path');
  }
  const root = path.resolve(skillDir);
  const stats = await fs.stat(root);
  if (!stats.isDirectory()) throw new Error(`${root} is not a directory`);

  const packs = await loadRulePacks();
  const rules = compileRules(packs);
  const scannerDigest = packDigest(packs);
  const files = await collectFiles(root);

  const contents = [];
  const findings = [];
  for (const file of files) {
    if (file.isSymlink) {
      contents.push({ rel: file.rel, buffer: Buffer.from(`SYMLINK:${file.rel}`, 'utf8') });
      findings.push({
        code: 'PATH_SYMLINK_PRESENT',
        severity: 'P0',
        ruleId: 'PATH_SYMLINK_PRESENT',
        file: file.rel,
        line: 1,
        evidence: 'symbolic link entries are denied inside skill packages',
      });
      continue;
    }
    const buffer = await fs.readFile(file.abs);
    contents.push({ rel: file.rel, buffer });
    if (buffer.length > MAX_TEXT_BYTES) {
      findings.push({
        code: 'SCAN_OVERSIZED_FILE',
        severity: 'P1',
        ruleId: 'SCAN_OVERSIZED_FILE',
        file: file.rel,
        line: 1,
        evidence: `file size ${buffer.length} bytes exceeds ${MAX_TEXT_BYTES}-byte static scan cap`,
      });
      continue;
    }
    if (buffer.includes(0)) {
      findings.push({
        code: 'SCAN_BINARY_OR_NUL_FILE',
        severity: 'P1',
        ruleId: 'SCAN_BINARY_OR_NUL_FILE',
        file: file.rel,
        line: 1,
        evidence: 'file contains NUL bytes and requires human review before admission',
      });
      continue;
    }
    findings.push(...scanText(file.rel, buffer.toString('utf8'), rules));
  }
  findings.sort(compareFindings);

  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    skillId: path.basename(root),
    inputsDigest: digestInputs(contents),
    verdict: verdictFor(findings),
    findings,
    scanners: [{ name: SCANNER_NAME, version: SCANNER_VERSION, digest: scannerDigest }],
  };
}

export function renderHumanReport(report) {
  const lines = [
    `${SCANNER_NAME} ${SCANNER_VERSION}`,
    `skill: ${report.skillId}`,
    `inputsDigest: ${report.inputsDigest}`,
    `verdict: ${report.verdict}`,
    `findings: ${report.findings.length}`,
  ];
  for (const finding of report.findings) {
    lines.push(
      `  ${finding.file}:${finding.line} ${finding.severity} ${finding.code} (${finding.ruleId}) ${finding.evidence}`,
    );
  }
  return `${lines.join('\n')}\n`;
}

export function exitCodeForVerdict(verdict) {
  return Object.prototype.hasOwnProperty.call(EXIT_CODES, verdict) ? EXIT_CODES[verdict] : 3;
}

export async function runCli(argv) {
  const args = Array.isArray(argv) ? argv : [];
  const positional = [];
  let json = false;
  let help = false;
  for (const arg of args) {
    if (arg === '--json') {
      json = true;
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg.startsWith('-')) {
      process.stderr.write(`clawscan: unknown option ${arg}\n\n${USAGE}\n`);
      return 3;
    } else {
      positional.push(arg);
    }
  }
  if (help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (positional.length !== 1) {
    process.stderr.write(`${USAGE}\n`);
    return 3;
  }
  let report;
  try {
    report = await scanSkillDir(positional[0]);
  } catch (error) {
    process.stderr.write(`clawscan: ${error.message}\n`);
    return 3;
  }
  if (json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(renderHumanReport(report));
  }
  return exitCodeForVerdict(report.verdict);
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      process.stderr.write(`clawscan: ${error && error.message ? error.message : String(error)}\n`);
      process.exitCode = 3;
    },
  );
}
