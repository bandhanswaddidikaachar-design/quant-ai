// Starts OpenCode as a child process with the user's terminal attached.

import { spawn as nodeSpawn } from 'node:child_process';
import path from 'node:path';
import { KEY_ENV, isValidKey } from './key.mjs';
import { serverModeReason } from './guard.mjs';
import { findExecutable } from './which.mjs';
// doctor.mjs imports this module too; opencodeVersion is only called at run time, so the cycle is safe.
import { opencodeVersion } from './doctor.mjs';
import { MIN_OPENCODE, isUnsafeOpencode } from './version.mjs';

export const PASSWORD_ENVS = ['OPENCODE_SERVER_PASSWORD', 'OPENCODE_PASSWORD'];
export const MIN_PASSWORD_LENGTH = 16;

// Characters cmd.exe treats specially even inside double quotes.
const UNSAFE_CMD_ARG = /["%!\r\n\0^]/;

export function needsCmdShell(file, platform = process.platform) {
  return platform === 'win32' && /\.(cmd|bat)$/i.test(file);
}

// Node refuses to spawn .cmd/.bat files without a shell (CVE-2024-27980).
// We build the cmd.exe line ourselves, quote every argument, and reject
// arguments that cmd.exe could still interpret.
export function buildCmdInvocation(file, args, env = process.env) {
  for (const a of args) {
    if (UNSAFE_CMD_ARG.test(a)) {
      throw new Error(
        'An argument contains a character (" % ! ^ or a line break) that cannot be passed safely to the OpenCode .cmd shim. Install the native opencode.exe or remove the character.',
      );
    }
  }
  const quoted = [file, ...args].map((a) => `"${a}"`).join(' ');
  const comspec = env.ComSpec || env.COMSPEC || 'cmd.exe';
  return { command: comspec, args: ['/d', '/s', '/c', `"${quoted}"`], windowsVerbatimArguments: true };
}

export function buildChildEnv(env) {
  const child = { ...env };
  // V1 name; V2 uses the "update" config key, which setup writes.
  if (child.OPENCODE_DISABLE_AUTOUPDATE === undefined) child.OPENCODE_DISABLE_AUTOUPDATE = '1';
  return child;
}

export function passwordWarnings(env) {
  const found = PASSWORD_ENVS.filter((n) => env[n] !== undefined && env[n] !== '');
  return found
    .filter((n) => env[n].length < MIN_PASSWORD_LENGTH)
    .map((n) => `${n} is shorter than ${MIN_PASSWORD_LENGTH} characters. Use a long random value.`);
}

// Returns a Promise of the exit code to use for quanty itself.
export function launch(args, deps = {}) {
  const {
    env = process.env,
    platform = process.platform,
    spawn = nodeSpawn,
    find = (name) => findExecutable(name, { env, platform }),
    getVersion = (bin) => opencodeVersion(bin, { platform, env }),
    stderr = process.stderr,
  } = deps;

  const reason = serverModeReason(args);
  if (reason !== null) {
    stderr.write(
      `quanty: refused: ${reason}.\nQuanty Code runs OpenCode only as a local terminal app. Server, web, ACP and remote modes are disabled.\n`,
    );
    return Promise.resolve(2);
  }

  if (!isValidKey(env[KEY_ENV])) {
    stderr.write(
      `quanty: ${KEY_ENV} is ${env[KEY_ENV] ? 'not a valid qk_live_ key' : 'not set'}. Run "quanty doctor" for help.\n`,
    );
    return Promise.resolve(1);
  }

  const bin = find('opencode');
  if (!bin) {
    stderr.write('quanty: "opencode" was not found on PATH. Install OpenCode first: https://opencode.ai/docs/\n');
    return Promise.resolve(127);
  }

  let version = null;
  try {
    version = getVersion(bin);
  } catch {
    version = null;
  }
  if (isUnsafeOpencode(version)) {
    stderr.write(
      `quanty: refused: OpenCode ${version.raw} has known security issues. Upgrade to ${MIN_OPENCODE.raw} or newer: https://opencode.ai/docs/\n`,
    );
    return Promise.resolve(2);
  }
  if (version === null) {
    stderr.write(`quanty: warning: could not read the OpenCode version. ${MIN_OPENCODE.raw} or newer is required.\n`);
  }

  for (const w of passwordWarnings(env)) stderr.write(`quanty: warning: ${w}\n`);

  const childEnv = buildChildEnv(env);
  let command = bin;
  let childArgs = args;
  const options = { stdio: 'inherit', env: childEnv };
  if (needsCmdShell(bin, platform)) {
    let inv;
    try {
      inv = buildCmdInvocation(bin, args, env);
    } catch (err) {
      stderr.write(`quanty: ${err.message}\n`);
      return Promise.resolve(2);
    }
    command = inv.command;
    childArgs = inv.args;
    options.windowsVerbatimArguments = inv.windowsVerbatimArguments;
  }

  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, childArgs, options);
    } catch (err) {
      stderr.write(`quanty: could not start ${path.basename(bin)}: ${err.message}\n`);
      resolve(1);
      return;
    }
    // Ctrl+C reaches the child directly through the shared terminal; keep
    // this process alive until the child decides to exit.
    const ignore = () => {};
    process.on('SIGINT', ignore);
    const done = (code) => {
      process.off('SIGINT', ignore);
      resolve(code);
    };
    child.on('error', (err) => {
      stderr.write(`quanty: could not start ${path.basename(bin)}: ${err.message}\n`);
      done(1);
    });
    child.on('exit', (code, signal) => {
      done(code ?? (signal ? 128 + (signalNumber(signal) ?? 1) : 1));
    });
  });
}

function signalNumber(signal) {
  return { SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGKILL: 9, SIGTERM: 15 }[signal];
}
