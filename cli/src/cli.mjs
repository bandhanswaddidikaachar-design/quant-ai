// Command-line entry point. `setup`, `doctor`, `--help` and `--version` are
// handled here; every other argument list is passed to OpenCode unchanged.

import fs from 'node:fs';
import readline from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { KEY_ENV, isValidKey, maskKey } from './key.mjs';
import {
  DEFAULT_MODEL,
  baseUrlFromEnv,
  configsEqual,
  defaultConfigDir,
  hasComments,
  mergeConfig,
  normalizeBaseUrl,
  readConfig,
  resolveConfigPath,
  serializeConfig,
  writeConfig,
} from './config.mjs';
import { formatChecks, runDoctor } from './doctor.mjs';
import { launch } from './launcher.mjs';

const HELP = `Quanty Code: the OpenCode coding agent, set up for the Quantrinity API.

Usage:
  quanty [opencode args...]        Start OpenCode (the TUI when no args are given)
  quanty run "<prompt>"            Run one prompt without the TUI (opencode run)
  quanty setup [options]           Add the Quantrinity provider to the OpenCode config
  quanty doctor [--online]         Check Node, OpenCode, the API key and the config
  quanty -- <args...>              Pass args to OpenCode even if they look like ours
  quanty --help | --version
  (quanti-code is still installed as an alias of quanty.)

Setup options:
  --dry-run              Print the resulting config without writing it
  --config <file>        Config file to update (default: ~/.config/opencode/opencode.json[c])
  --base-url <url>       API origin (default: $QUANTY_BASE_URL or https://ai.quantrinity.in)
  --set-default-model    Make ${DEFAULT_MODEL} the default model even if one is set
  --yes                  Write without asking (required when not run in a terminal)

Doctor options:
  --config <file>        Config file to check
  --online               Also call GET /v1/models with your key

Environment:
  ${KEY_ENV}    Your qk_live_ API key. Read at runtime; never written to disk.
  QUANTY_BASE_URL        API origin override (QUANTI_BASE_URL is still read as a fallback).

Server, web, ACP and remote modes of OpenCode are refused.`;

function readVersion() {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  return pkg.version;
}

function keyInstructions(platform) {
  if (platform === 'win32') {
    return [
      `Set ${KEY_ENV} for your user account (PowerShell), then open a new terminal:`,
      `  [Environment]::SetEnvironmentVariable("${KEY_ENV}", "qk_live_...", "User")`,
    ].join('\n');
  }
  return [
    `Add this line to your shell profile (~/.bashrc, ~/.zshrc, ...), then open a new terminal:`,
    `  export ${KEY_ENV}="qk_live_..."`,
  ].join('\n');
}

function resolvePath(override) {
  return resolveConfigPath({ override, dir: defaultConfigDir() });
}

async function confirm(question, { stdin, stdout }) {
  const rl = readline.createInterface({ input: stdin, output: stdout });
  try {
    const answer = await rl.question(question);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

async function cmdSetup(argv, io) {
  const { stdout, stderr, env, platform } = io;
  const { values } = parseArgs({
    args: argv,
    options: {
      'dry-run': { type: 'boolean', default: false },
      config: { type: 'string' },
      'base-url': { type: 'string' },
      'set-default-model': { type: 'boolean', default: false },
      yes: { type: 'boolean', short: 'y', default: false },
    },
    strict: true,
    allowPositionals: false,
  });

  const baseURL = normalizeBaseUrl(values['base-url'] ?? baseUrlFromEnv(env));
  const file = io.resolveConfig(values.config);
  const { exists, config: current, text } = readConfig(file);
  const { config: next, warnings } = mergeConfig(current, {
    baseURL,
    setDefaultModel: values['set-default-model'],
  });

  for (const w of warnings) stderr.write(`warning: ${w}\n`);

  const key = env[KEY_ENV];
  if (!key) stdout.write(`${KEY_ENV} is not set.\n${keyInstructions(platform)}\n\n`);
  else if (!isValidKey(key)) stdout.write(`${KEY_ENV} is set but is not a valid qk_live_ key (${maskKey(key)}).\n\n`);
  else stdout.write(`${KEY_ENV}: ${maskKey(key)}\n`);

  if (values['dry-run']) {
    stdout.write(`Dry run. ${exists ? 'Would update' : 'Would create'} ${file}:\n${serializeConfig(next)}`);
    return 0;
  }

  if (exists && configsEqual(current, next)) {
    stdout.write(`${file} is already up to date.\n`);
    return 0;
  }

  if (exists && hasComments(text)) {
    stderr.write('warning: comments in this file will not be kept in the rewritten file (the backup keeps them).\n');
  }

  if (!values.yes) {
    if (!io.stdin.isTTY) {
      stderr.write('Not running in a terminal. Pass --yes to write the config, or --dry-run to preview it.\n');
      return 1;
    }
    const ok = await confirm(`${exists ? 'Update' : 'Create'} ${file}? [y/N] `, io);
    if (!ok) {
      stdout.write('No changes made.\n');
      return 1;
    }
  }

  const { backup } = writeConfig(file, next);
  stdout.write(`${exists ? 'Updated' : 'Created'} ${file}\n`);
  if (backup) stdout.write(`Backup: ${backup}\n`);
  stdout.write('Run "quanty doctor" to check the setup, then "quanty" to start.\n');
  return 0;
}

async function cmdDoctor(argv, io) {
  const { values } = parseArgs({
    args: argv,
    options: {
      config: { type: 'string' },
      online: { type: 'boolean', default: false },
    },
    strict: true,
    allowPositionals: false,
  });
  let configPath;
  try {
    configPath = io.resolveConfig(values.config);
  } catch (err) {
    io.stderr.write(`[fail] OpenCode config: ${err.message}\n`);
  }
  const result = await io.doctor({ env: io.env, platform: io.platform, configPath, online: values.online });
  io.stdout.write(`${formatChecks(result.checks)}\n`);
  return result.ok && configPath ? 0 : 1;
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const io = {
    stdout: process.stdout,
    stderr: process.stderr,
    stdin: process.stdin,
    env: process.env,
    platform: process.platform,
    launch,
    doctor: runDoctor,
    ...deps,
  };
  io.resolveConfig ??= resolvePath;

  const [first, ...rest] = argv;
  try {
    switch (first) {
      case '--help':
      case '-h':
      case 'help':
        io.stdout.write(`${HELP}\n`);
        return 0;
      case '--version':
      case '-v':
        io.stdout.write(`quanty ${readVersion()}\n`);
        return 0;
      case 'setup':
        return await cmdSetup(rest, io);
      case 'doctor':
        return await cmdDoctor(rest, io);
      case '--':
        return await io.launch(rest, { env: io.env, platform: io.platform, stderr: io.stderr });
      default:
        return await io.launch(argv, { env: io.env, platform: io.platform, stderr: io.stderr });
    }
  } catch (err) {
    io.stderr.write(`quanty: ${err.message}\n`);
    return 1;
  }
}
