// Minimal PATH lookup, so we can report a missing OpenCode before spawning
// and pick the right way to start it on Windows (.exe vs .cmd shim).

import fs from 'node:fs';
import path from 'node:path';

function envValue(env, name) {
  // Windows env names are case-insensitive, but plain objects are not.
  const key = Object.keys(env).find((k) => k.toUpperCase() === name);
  return key === undefined ? undefined : env[key];
}

function defaultIsFile(p, platform) {
  try {
    if (!fs.statSync(p).isFile()) return false;
    if (platform !== 'win32') fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function findExecutable(name, { env = process.env, platform = process.platform, isFile } = {}) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const check = isFile ?? ((file) => defaultIsFile(file, platform));
  const dirs = (envValue(env, 'PATH') ?? '')
    .split(platform === 'win32' ? ';' : ':')
    .map((d) => d.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);

  let exts = [''];
  if (platform === 'win32') {
    const listed = (envValue(env, 'PATHEXT') ?? '.COM;.EXE;.BAT;.CMD')
      .split(';')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);
    // A real binary is preferred over a .cmd/.bat shim in the same folder.
    exts = ['.exe', ...listed.filter((e) => e !== '.exe')];
  }

  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = p.join(dir, name + ext);
      if (check(candidate)) return candidate;
    }
  }
  return null;
}
