import crypto from 'node:crypto';

const STATE_TTL_MS = 10 * 60 * 1000;
const CREDENTIAL_TTL_MS = 30 * 60 * 1000;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

interface PendingCredentialEntry {
  appId: string;
  secretId: string;
  expiresAt: number;
}

export interface FyersSessionEntry {
  appId: string;
  accessToken: string;
  userName?: string;
  expiresAt: number;
}

export const STATE_COOKIE_NAME = 'oauth_state_nonce';
export const CRED_COOKIE_NAME = 'fyers_cred_sid';
export const SESSION_COOKIE_NAME = 'oauth_session';
export const FYERS_RETURN_URL = 'https://trade.fyers.in/api-login/redirect-uri/index.html';

function getSessionSecret(): Buffer {
  const secret = (process.env['APP_SESSION_SECRET'] || '').trim();
  if (secret.length < 32) {
    throw new Error('APP_SESSION_SECRET must be set to a random value of at least 32 characters.');
  }
  return crypto.createHash('sha256').update(secret, 'utf8').digest();
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function encryptPayload(value: unknown): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getSessionSecret(), iv);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(value), 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64url'), tag.toString('base64url'), encrypted.toString('base64url')].join('.');
}

function decryptPayload<T>(token: string | undefined): T | null {
  if (!token || token.length > 7000) return null;
  try {
    const [version, ivText, tagText, encryptedText] = token.split('.');
    if (version !== 'v1' || !ivText || !tagText || !encryptedText) return null;
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      getSessionSecret(),
      Buffer.from(ivText, 'base64url'),
    );
    decipher.setAuthTag(Buffer.from(tagText, 'base64url'));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(encryptedText, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
    return JSON.parse(plaintext) as T;
  } catch {
    return null;
  }
}

function signState(payload: string): string {
  return crypto.createHmac('sha256', getSessionSecret()).update(payload, 'utf8').digest('base64url');
}

export function getAppUrl(): string {
  const configured = process.env['APP_URL'];
  const vercelUrl = process.env['VERCEL_URL'];
  const raw = configured || (vercelUrl ? `https://${vercelUrl}` : 'http://localhost:3000');
  return raw.replace(/\\/+$/, '');
}

export function getExpectedOrigin(): string {
  try {
    return new URL(getAppUrl()).origin;
  } catch {
    return 'http://localhost:3000';
  }
}

export function isAllowedRequestOrigin(
  originHeader: string | undefined,
  hostHeader?: string | undefined,
): boolean {
  if (!originHeader) return false;
  if (originHeader === getExpectedOrigin()) return true;
  if (hostHeader) {
    try {
      return new URL(originHeader).host === hostHeader;
    } catch {
      return false;
    }
  }
  return false;
}

export function getRedirectUri(): string {
  return FYERS_RETURN_URL;
}

export function createOAuthState(): { state: string; nonce: string } {
  const nonce = crypto.randomBytes(32).toString('hex');
  const payload = Buffer.from(JSON.stringify({
    issuedAt: Date.now(),
    nonceHash: sha256Hex(nonce),
    random: crypto.randomBytes(16).toString('hex'),
  })).toString('base64url');
  return { state: `${payload}.${signState(payload)}`, nonce };
}

export function consumeOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
): boolean {
  if (!incomingState || !cookieNonce) return false;
  const [payload, signature] = incomingState.split('.');
  if (!payload || !signature || !safeEqual(signState(payload), signature)) return false;
  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      issuedAt?: number;
      nonceHash?: string;
    };
    if (
      typeof decoded.issuedAt !== 'number' ||
      Date.now() - decoded.issuedAt < 0 ||
      Date.now() - decoded.issuedAt > STATE_TTL_MS ||
      typeof decoded.nonceHash !== 'string'
    ) return false;
    return safeEqual(decoded.nonceHash, sha256Hex(cookieNonce));
  } catch {
    return false;
  }
}

export function savePendingCredentials(appId: string, secretId: string): string {
  return encryptPayload({
    appId,
    secretId,
    expiresAt: Date.now() + CREDENTIAL_TTL_MS,
  } satisfies PendingCredentialEntry);
}

export function getPendingCredentials(token: string | undefined): { appId: string; secretId: string } | null {
  const entry = decryptPayload<PendingCredentialEntry>(token);
  if (!entry || entry.expiresAt <= Date.now() || !entry.appId || !entry.secretId) return null;
  return { appId: entry.appId, secretId: entry.secretId };
}

export function deletePendingCredentials(_token: string | undefined): void {
  // Encrypted, short-lived cookie payloads need no server-side cleanup.
}

export function saveSessionToken(
  appId: string,
  accessToken: string,
  userName?: string,
): string {
  return encryptPayload({
    appId,
    accessToken,
    userName,
    expiresAt: Date.now() + SESSION_TTL_MS,
  } satisfies FyersSessionEntry);
}

export function getSessionEntry(token: string | undefined): FyersSessionEntry | null {
  const entry = decryptPayload<FyersSessionEntry>(token);
  if (!entry || entry.expiresAt <= Date.now() || !entry.appId || !entry.accessToken) return null;
  return entry;
}

export function deleteSessionToken(_token: string | undefined): void {
  // Session revocation is performed by clearing the browser's HttpOnly cookie.
}

export function renderOAuthCallbackHtml(
  success: boolean,
  errorMessage?: string,
): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS' }
    : { type: 'OAUTH_AUTH_ERROR', error: errorMessage || 'Authentication failed' };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'Fyers authentication successful. This window will close automatically.'
    : 'Fyers authentication failed. You can close this window and try again.';

  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>Fyers OAuth Callback</title></head>
  <body style="font-family: system-ui, sans-serif; background:#F8FAFC; color:#0F172A; padding:24px;">
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}
