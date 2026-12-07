// Checks that run before deploy.mjs uploads the Worker (R3-3 in the parity ledger).
// cf(method, url) -> { status, ok, j } is the deploy script's Cloudflare API helper; api is the
// .../workers/scripts/<name> URL. Throws PreflightError, so nothing is uploaded when a check fails.

export class PreflightError extends Error {}

const errs = (j) => (j?.errors || []).map((e) => `${e.code}: ${e.message}`).join('; ');

// Secrets the Worker cannot run without. keep_bindings keeps them across uploads, so a missing one
// would only show up as broken connectors after the deploy.
export const REQUIRED_SECRETS = ['CONNECTOR_KEK'];

export async function preflight({ cf, api, noAdmins, metadata }) {
  const log = [];
  const list = await cf('GET', `${api}/secrets`);
  if (!list.ok || !Array.isArray(list.j?.result)) {
    throw new PreflightError(`Could not list Worker secrets (${list.status}) ${errs(list.j)}. Refusing to deploy without checking them.`);
  }
  const names = new Set(list.j.result.map((s) => s && s.name).filter(Boolean));
  const missing = REQUIRED_SECRETS.filter((n) => !names.has(n));
  if (missing.length) throw new PreflightError(`Missing Worker secret(s): ${missing.join(', ')}. Set them before deploying.`);
  log.push(`secrets present: ${REQUIRED_SECRETS.join(', ')}`);

  const adminBound = (metadata.bindings || []).some((b) => b.name === 'ADMIN_EMAILS');
  if (noAdmins) {
    if (adminBound) throw new PreflightError('--no-admins given but the upload still binds ADMIN_EMAILS.');
    // Delete before the upload: if this fails, the old admin list must not stay live under new code.
    if (names.has('ADMIN_EMAILS')) {
      const del = await cf('DELETE', `${api}/secrets/ADMIN_EMAILS`);
      if (!del.ok && del.status !== 404) throw new PreflightError(`ADMIN_EMAILS delete failed (${del.status}) ${errs(del.j)}. Nothing was uploaded.`);
    }
    log.push('ADMIN_EMAILS removed: /admin is unavailable to everyone.');
  } else if (!adminBound) {
    throw new PreflightError('ADMIN_EMAILS is not in the upload bindings. Refusing to deploy.');
  }
  return log;
}
