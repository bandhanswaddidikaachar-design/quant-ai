// ============================================================================
// QuantAI — Shared HMAC-session authentication helper
// ----------------------------------------------------------------------------
// Reuses the same HMAC-SHA256 signed session token as Quanti Muse: the
// verified token is the ONLY source of (tenantId, ownerId). Client-asserted
// tenant/owner headers, query params, or body fields that disagree with the
// token are rejected with 403.
// ============================================================================

import type { IncomingMessage } from 'node:http';
import { createQuantAiError } from './errors.js';
import { verifyMuseSessionToken, type MuseSessionClaims } from './muse/http-routes.js';

export type QuantSessionClaims = MuseSessionClaims;

function headerValue(req: IncomingMessage, name: string): string | undefined {
  const raw = req.headers[name];
  if (Array.isArray(raw)) {
    const first = raw[0];
    return typeof first === 'string' && first.trim().length > 0 ? first.trim() : undefined;
  }
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : undefined;
}

export function extractBearerToken(req: IncomingMessage): string | undefined {
  const header = headerValue(req, 'authorization');
  if (header === undefined) return undefined;
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match?.[1];
}

function firstNonEmpty(...values: readonly (string | undefined)[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  }
  return undefined;
}

function bodyString(body: Record<string, unknown> | undefined, key: string): string | undefined {
  if (body === undefined) return undefined;
  const value = body[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

export interface AuthenticateSessionOptions {
  /** Allow `?token=` (only for SSE / EventSource endpoints that cannot set headers). */
  readonly allowQueryToken?: boolean;
  /** Parsed JSON body, used to reject mismatched asserted tenantId/ownerId. */
  readonly body?: Record<string, unknown>;
}

/**
 * Verifies the session token and returns its tenant/owner claims. Throws
 * QuantAiError 401 when the token is missing/invalid/expired and 403 when a
 * request asserts a tenant/owner that disagrees with the token.
 */
export function authenticateQuantSession(
  req: IncomingMessage,
  url: URL,
  options: AuthenticateSessionOptions = {},
): QuantSessionClaims {
  const token =
    extractBearerToken(req) ??
    (options.allowQueryToken === true ? url.searchParams.get('token') ?? undefined : undefined);
  if (token === undefined || token.length === 0) {
    throw createQuantAiError('Missing session token', 401, 'UNAUTHORIZED');
  }
  const claims = verifyMuseSessionToken(token);
  if (claims === null) {
    throw createQuantAiError('Invalid or expired session token', 401, 'UNAUTHORIZED');
  }

  const assertedTenant = firstNonEmpty(
    bodyString(options.body, 'tenantId'),
    url.searchParams.get('tenantId') ?? undefined,
    headerValue(req, 'x-quant-tenant'),
    headerValue(req, 'x-quant-tenant-id'),
  );
  if (assertedTenant !== undefined && assertedTenant !== claims.tenantId) {
    throw createQuantAiError('Tenant does not match the authenticated session', 403, 'FORBIDDEN');
  }

  const assertedOwner = firstNonEmpty(
    bodyString(options.body, 'ownerId'),
    url.searchParams.get('ownerId') ?? undefined,
    headerValue(req, 'x-quant-owner'),
    headerValue(req, 'x-quant-owner-id'),
  );
  if (assertedOwner !== undefined && assertedOwner !== claims.ownerId) {
    throw createQuantAiError('Owner does not match the authenticated session', 403, 'FORBIDDEN');
  }

  return claims;
}
