/**
 * Quanti Mobile — QuantID OIDC Authorization Code + PKCE (S256) sign-in.
 *
 * Uses the system browser (ASWebAuthenticationSession on iOS, Custom Tabs on
 * Android) through expo-auth-session, so credentials never enter an embedded
 * WebView. Mirrors the proven QuantMail flow: PKCE S256 + nonce + state, then
 * a single-use code exchange. Tokens are stored in expo-secure-store.
 */

import * as AuthSession from 'expo-auth-session';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import * as WebBrowser from 'expo-web-browser';

WebBrowser.maybeCompleteAuthSession();

export const QUANTID_ISSUER = 'https://id.quantmail.in/oidc';
export const QUANTID_CLIENT_ID = 'quanti-mobile';
export const QUANTID_REDIRECT_URI = 'quanti://auth/callback';

const SESSION_KEY = 'quanti.quantid.session.v1';
const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export interface QuantIdSession {
  accessToken: string;
  idToken: string;
  refreshToken?: string;
  tokenType: string;
  expiresAt: number;
  tenantId: string;
  ownerId: string;
  email?: string;
  name?: string;
}

export type QuantIdSignInResult =
  | { status: 'signed_in'; session: QuantIdSession }
  | { status: 'cancelled' };

interface IdTokenClaims {
  sub?: string;
  email?: string;
  name?: string;
  tid?: string;
  tenant_id?: string;
  nonce?: string;
  exp?: number;
  iss?: string;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = i + 1 < bytes.length ? bytes[i + 1] ?? 0 : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] ?? 0 : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64URL_ALPHABET[(triple >> 18) & 0x3f];
    out += BASE64URL_ALPHABET[(triple >> 12) & 0x3f];
    if (i + 1 < bytes.length) out += BASE64URL_ALPHABET[(triple >> 6) & 0x3f];
    if (i + 2 < bytes.length) out += BASE64URL_ALPHABET[triple & 0x3f];
  }
  return out;
}

async function generateNonce(): Promise<string> {
  const bytes = await Crypto.getRandomBytesAsync(24);
  return bytesToBase64Url(bytes);
}

const B64URL_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < BASE64URL_ALPHABET.length; i += 1) {
    const code = BASE64URL_ALPHABET.charCodeAt(i);
    table[code] = i;
  }
  return table;
})();

function base64UrlToBytes(input: string): Uint8Array {
  const clean = input.replace(/=+$/, '');
  const out = new Uint8Array(Math.floor((clean.length * 6) / 8));
  let buffer = 0;
  let bits = 0;
  let offset = 0;
  for (let i = 0; i < clean.length; i += 1) {
    const code = clean.charCodeAt(i);
    const value = code < 128 ? B64URL_LOOKUP[code] ?? -1 : -1;
    if (value < 0) throw new Error('QuantID returned a malformed token payload.');
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[offset] = (buffer >> bits) & 0xff;
      offset += 1;
    }
  }
  return out.subarray(0, offset);
}

function utf8Decode(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i] ?? 0;
    i += 1;
    if (b < 0x80) {
      out += String.fromCharCode(b);
    } else if (b >= 0xc0 && b < 0xe0) {
      const b2 = bytes[i] ?? 0;
      i += 1;
      out += String.fromCharCode(((b & 0x1f) << 6) | (b2 & 0x3f));
    } else if (b >= 0xe0 && b < 0xf0) {
      const b2 = bytes[i] ?? 0;
      const b3 = bytes[i + 1] ?? 0;
      i += 2;
      out += String.fromCharCode(((b & 0x0f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f));
    } else {
      const b2 = bytes[i] ?? 0;
      const b3 = bytes[i + 1] ?? 0;
      const b4 = bytes[i + 2] ?? 0;
      i += 3;
      let codePoint = ((b & 0x07) << 18) | ((b2 & 0x3f) << 12) | ((b3 & 0x3f) << 6) | (b4 & 0x3f);
      codePoint -= 0x10000;
      out += String.fromCharCode(0xd800 + (codePoint >> 10), 0xdc00 + (codePoint & 0x3ff));
    }
  }
  return out;
}

function decodeIdToken(idToken: string): IdTokenClaims {
  const parts = idToken.split('.');
  if (parts.length < 2) throw new Error('QuantID returned a malformed ID token.');
  const payload = parts[1] ?? '';
  const parsed = JSON.parse(utf8Decode(base64UrlToBytes(payload))) as Record<string, unknown>;
  const stringClaim = (key: string): string | undefined =>
    typeof parsed[key] === 'string' ? (parsed[key] as string) : undefined;
  return {
    sub: stringClaim('sub'),
    email: stringClaim('email'),
    name: stringClaim('name'),
    tid: stringClaim('tid'),
    tenant_id: stringClaim('tenant_id'),
    nonce: stringClaim('nonce'),
    exp: typeof parsed.exp === 'number' ? (parsed.exp as number) : undefined,
    iss: stringClaim('iss'),
  };
}

function buildSession(payload: Record<string, unknown>, nonce: string): QuantIdSession {
  const accessToken = payload.access_token;
  const idToken = payload.id_token;
  if (typeof accessToken !== 'string' || accessToken === '') {
    throw new Error('QuantID token exchange did not return an access token.');
  }
  if (typeof idToken !== 'string' || idToken === '') {
    throw new Error('QuantID token exchange did not return an ID token.');
  }

  const claims = decodeIdToken(idToken);
  if (claims.nonce !== undefined && claims.nonce !== nonce) {
    throw new Error('QuantID ID token nonce did not match the request.');
  }
  if (typeof claims.exp === 'number' && claims.exp * 1000 <= Date.now()) {
    throw new Error('QuantID returned an expired ID token.');
  }

  const expiresIn = typeof payload.expires_in === 'number' ? payload.expires_in : 3600;
  const session: QuantIdSession = {
    accessToken,
    idToken,
    tokenType: typeof payload.token_type === 'string' ? payload.token_type : 'Bearer',
    expiresAt: Date.now() + expiresIn * 1000,
    tenantId: claims.tid ?? claims.tenant_id ?? 'quantrinity',
    ownerId: claims.sub ?? claims.email ?? 'owner',
  };
  if (typeof payload.refresh_token === 'string') session.refreshToken = payload.refresh_token;
  if (claims.email !== undefined) session.email = claims.email;
  if (claims.name !== undefined) session.name = claims.name;
  return session;
}

/**
 * Runs the native QuantID OIDC PKCE (S256) flow and persists the session.
 */
export async function signInWithQuantId(): Promise<QuantIdSignInResult> {
  const redirectUri = AuthSession.makeRedirectUri({
    scheme: 'quanti',
    path: 'auth/callback',
    native: QUANTID_REDIRECT_URI,
  });

  const discovery = await AuthSession.fetchDiscoveryAsync(QUANTID_ISSUER);
  const nonce = await generateNonce();

  const request = new AuthSession.AuthRequest({
    clientId: QUANTID_CLIENT_ID,
    scopes: ['openid', 'email', 'profile'],
    redirectUri,
    responseType: AuthSession.ResponseType.Code,
    usePKCE: true,
    codeChallengeMethod: AuthSession.CodeChallengeMethod.S256,
    extraParams: { nonce },
  });

  await request.makeAuthUrlAsync(discovery);
  if (!request.codeVerifier) {
    throw new Error('Could not initialize the PKCE verifier for QuantID.');
  }

  const result = await request.promptAsync(discovery);
  if (result.type === 'cancel' || result.type === 'dismiss') {
    return { status: 'cancelled' };
  }
  if (result.type === 'error') {
    const description =
      result.params?.error_description || result.error?.message || 'QuantID sign-in failed.';
    throw new Error(description);
  }
  if (result.type !== 'success') {
    throw new Error('QuantID sign-in did not complete.');
  }

  const code = result.params?.code;
  const returnedState = result.params?.state;
  if (!code || (request.state && returnedState !== request.state)) {
    throw new Error('QuantID returned an invalid authorization response.');
  }

  const tokenEndpoint = discovery.tokenEndpoint ?? `${QUANTID_ISSUER}/token`;
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: QUANTID_CLIENT_ID,
    code_verifier: request.codeVerifier,
  });

  const response = await fetch(tokenEndpoint, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: form.toString(),
  });

  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    const description =
      typeof payload.error_description === 'string' ? payload.error_description : `HTTP ${response.status}`;
    throw new Error(`QuantID token exchange failed: ${description}`);
  }

  const session = buildSession(payload, nonce);
  await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(session));
  return { status: 'signed_in', session };
}

export async function loadStoredSession(): Promise<QuantIdSession | null> {
  try {
    const raw = await SecureStore.getItemAsync(SESSION_KEY);
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as Partial<QuantIdSession>;
    if (typeof parsed.accessToken !== 'string' || typeof parsed.idToken !== 'string') return null;
    return {
      accessToken: parsed.accessToken,
      idToken: parsed.idToken,
      tokenType: typeof parsed.tokenType === 'string' ? parsed.tokenType : 'Bearer',
      expiresAt: typeof parsed.expiresAt === 'number' ? parsed.expiresAt : 0,
      tenantId: typeof parsed.tenantId === 'string' ? parsed.tenantId : 'quantrinity',
      ownerId: typeof parsed.ownerId === 'string' ? parsed.ownerId : 'owner',
      ...(typeof parsed.refreshToken === 'string' ? { refreshToken: parsed.refreshToken } : {}),
      ...(typeof parsed.email === 'string' ? { email: parsed.email } : {}),
      ...(typeof parsed.name === 'string' ? { name: parsed.name } : {}),
    };
  } catch {
    return null;
  }
}

export async function clearStoredSession(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(SESSION_KEY);
  } catch {
    // Nothing to clear.
  }
}
