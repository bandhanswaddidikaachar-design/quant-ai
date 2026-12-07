// Refuses OpenCode invocations that start a network-reachable server.
// Quanty Code runs OpenCode only as a local terminal client. Anything that
// could listen on a port or expose the agent remotely is blocked, and when
// the intent of an argument list is ambiguous we block (fail closed).
//
// Commands and flags come from https://opencode.ai/docs/cli/ (V2) and
// https://opencode.ai/v1/docs/cli (V1: serve, web, acp, --port, --hostname,
// --mdns, --cors).

const SERVER_COMMANDS = new Set(['serve', 'web', 'acp']);
const SERVER_FLAGS = ['--hostname', '--port', '--mdns', '--cors'];
const REMOTE_FLAG = '--remote';

function flagName(arg) {
  const eq = arg.indexOf('=');
  return eq === -1 ? arg : arg.slice(0, eq);
}

function isServerFlag(arg) {
  const name = flagName(arg);
  // --mdns-domain and similar variants count as well.
  return SERVER_FLAGS.some((f) => name === f || name.startsWith(`${f}-`));
}

// Returns null when the arguments are allowed, or a reason string.
export function serverModeReason(args) {
  if (!Array.isArray(args)) return 'arguments are not a list';
  const positionals = args.filter((a) => typeof a === 'string' && !a.startsWith('-'));
  const first = positionals[0];

  for (const arg of args) {
    if (typeof arg !== 'string') return 'arguments contain a non-string value';
    if (arg.startsWith('-') && isServerFlag(arg)) {
      return `"${flagName(arg)}" makes OpenCode listen on the network`;
    }
  }

  if (first !== undefined && SERVER_COMMANDS.has(first)) {
    return `"opencode ${first}" starts a server`;
  }

  if (args.some((a) => a.startsWith('-') && flagName(a) === REMOTE_FLAG)) {
    return '"--remote" exposes the OpenCode server outside this machine';
  }

  // After "run", the remaining words are prompt text and may say anything.
  if (first === 'run') return null;

  const hidden = positionals.find((p) => SERVER_COMMANDS.has(p));
  if (hidden !== undefined) {
    return `"${hidden}" may be read as a server command; refusing an ambiguous command line`;
  }
  return null;
}
