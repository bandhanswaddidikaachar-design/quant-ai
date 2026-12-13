#!/usr/bin/env node
// Quanty Hands CLI — pairs this desktop with the Quanti Muse relay and runs the
// Hands polling loop. 100% clean-room, MIT, Node built-ins only.

import os from 'node:os';
import { parseArgs } from 'node:util';
import { QuantiDesktopHandsDaemon, DESKTOP_CAPABILITIES, SAFE_READ_COMMANDS } from '../src/hands-daemon.mjs';

const HELP = `Quanty Hands — Desktop Hands Companion for Quanti Muse.

Usage:
  quanty-hands [options]

Options:
  --url <url>            Relay API origin (default: $QUANT_AI_URL or https://ai.quantrinity.in)
  --name <name>          Device display name (default: Quanty Hands (<hostname>))
  --alias <alias>        Relay alias, e.g. pc or mac (default: platform default)
  --tenant <id>          Tenant id (default: $QUANT_TENANT_ID or "local")
  --owner <id>           Owner id (default: $QUANT_OWNER_ID or the OS username)
  --once                 Pair, heartbeat and poll once, then exit
  --allow-shell-write    Permit queued shell_write commands (disabled by default)
  --interval <ms>        Poll interval in milliseconds (default: 2000)
  --help, -h             Show this help and exit

Capabilities advertised on pairing:
  ${DESKTOP_CAPABILITIES.join(', ')}

Safe-mode shell_read allowlist (executed without a shell):
  ${SAFE_READ_COMMANDS.join(', ')}

Every other shell_read command, and all shell_write commands, are refused
unless --allow-shell-write is given. Tap/type/open_app/screenshot are not
executed by the desktop daemon in safe mode.`;

function ownerFallback() {
  try {
    return os.userInfo().username || 'owner';
  } catch {
    return process.env.USERNAME || process.env.USER || 'owner';
  }
}

function fail(message) {
  process.stderr.write(`quanty-hands: ${message}\n`);
  return 1;
}

async function run(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        url: { type: 'string' },
        name: { type: 'string' },
        alias: { type: 'string' },
        tenant: { type: 'string' },
        owner: { type: 'string' },
        interval: { type: 'string' },
        once: { type: 'boolean', default: false },
        'allow-shell-write': { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
      allowPositionals: false,
    }));
  } catch (err) {
    process.stderr.write(`${HELP}\n`);
    return fail(err.message);
  }

  if (values.help) {
    process.stdout.write(`${HELP}\n`);
    return 0;
  }

  const url = values.url ?? process.env.QUANT_AI_URL ?? process.env.QUANTY_BASE_URL ?? 'https://ai.quantrinity.in';
  const tenantId = values.tenant ?? process.env.QUANT_TENANT_ID ?? 'local';
  const ownerId = values.owner ?? process.env.QUANT_OWNER_ID ?? ownerFallback();

  let daemon;
  try {
    daemon = new QuantiDesktopHandsDaemon({
      baseUrl: url,
      tenantId,
      ownerId,
      name: values.name,
      alias: values.alias,
      pollIntervalMs: values.interval,
      allowShellWrite: values['allow-shell-write'] === true,
      onError: (err) => process.stderr.write(`quanty-hands: poll failed: ${err.message}\n`),
    });
  } catch (err) {
    return fail(err.message);
  }

  if (values.once) {
    const device = await daemon.pair();
    await daemon.sendHeartbeat();
    const outcomes = await daemon.pollAndExecuteOnce();
    process.stdout.write(
      `${JSON.stringify(
        {
          deviceId: daemon.deviceId,
          alias: typeof device?.alias === 'string' ? device.alias : daemon.alias,
          platform: 'desktop',
          outcomes,
        },
        null,
        2,
      )}\n`,
    );
    return 0;
  }

  await daemon.start();
  process.stdout.write(
    `Quanty Hands paired as ${daemon.alias} (${daemon.deviceId}) at ${daemon.baseUrl}. Press Ctrl+C to stop.\n`,
  );

  return await new Promise((resolve) => {
    let settled = false;
    const shutdown = (signal) => {
      if (settled) return;
      settled = true;
      daemon.stop();
      process.stdout.write(`\nquanty-hands stopped (${signal}).\n`);
      resolve(0);
    };
    process.once('SIGINT', () => shutdown('SIGINT'));
    process.once('SIGTERM', () => shutdown('SIGTERM'));
  });
}

try {
  process.exitCode = await run(process.argv.slice(2));
} catch (err) {
  process.exitCode = fail(err instanceof Error ? err.message : String(err));
}
