import crypto from 'node:crypto';

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const CREDENTIAL_TTL_MS = 30 * 60 * 1000; // 30 minutes for in-progress OAuth login
const MAX_PENDING_STATES = 1000;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours (Fyers tokens expire at 6:30 AM IST daily)
const MAX_SESSIONS = 5000;

interface PendingStateEntry {
  nonceHash: string;
  expiresAt: number;
}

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

const globalStore = globalThis as typeof globalThis & {
  __fyersOAuthPendingStates?: Map<string, PendingStateEntry>;
  __fyersPendingCredentials?: Map<string, PendingCredentialEntry>;
  __fyersOAuthSessions?: Map<string, FyersSessionEntry>;
};

const pendingStates = (globalStore.__fyersOAuthPendingStates ??= new Map());
const pendingCredentials = (globalStore.__fyersPendingCredentials ??= new Map());
const sessions = (globalStore.__fyersOAuthSessions ??= new Map());

export const STATE_COOKIE_NAME = 'oauth_state_nonce';
export const CRED_COOKIE_NAME = 'fyers_cred_sid';
export const SESSION_COOKIE_NAME = 'oauth_session';
export const FYERS_RETURN_URL = 'https://trade.fyers.in/api-login/redirect-uri/index.html';

export function getAppUrl(): string {
  const raw = process.env['APP_URL'] || 'http://localhost:3000';
  return raw.replace(/\/+$/, '');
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
      const originHost = new URL(originHeader).host;
      if (originHost === hostHeader) return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function getRedirectUri(): string {
  return FYERS_RETURN_URL;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function createOAuthState(): { state: string; nonce: string } {
  const now = Date.now();
  for (const [key, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) pendingStates.delete(key);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldestKey = pendingStates.keys().next().value;
    if (!oldestKey) break;
    pendingStates.delete(oldestKey);
  }
  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  pendingStates.set(state, {
    nonceHash: sha256Hex(nonce),
    expiresAt: now + STATE_TTL_MS,
  });
  return { state, nonce };
}

export function consumeOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
): boolean {
  if (!incomingState || !cookieNonce) return false;
  const entry = pendingStates.get(incomingState);
  if (!entry) return false;
  pendingStates.delete(incomingState);
  if (entry.expiresAt <= Date.now()) return false;

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  return (
    expectedBuf.length === actualBuf.length &&
    crypto.timingSafeEqual(expectedBuf, actualBuf)
  );
}

export function savePendingCredentials(appId: string, secretId: string): string {
  const now = Date.now();
  for (const [key, entry] of pendingCredentials.entries()) {
    if (entry.expiresAt <= now) pendingCredentials.delete(key);
  }
  while (pendingCredentials.size >= MAX_SESSIONS) {
    const oldestKey = pendingCredentials.keys().next().value;
    if (!oldestKey) break;
    pendingCredentials.delete(oldestKey);
  }
  const credId = crypto.randomBytes(32).toString('hex');
  pendingCredentials.set(credId, {
    appId,
    secretId,
    expiresAt: now + CREDENTIAL_TTL_MS,
  });
  return credId;
}

export function getPendingCredentials(credId: string | undefined): { appId: string; secretId: string } | null {
  if (!credId) return null;
  const entry = pendingCredentials.get(credId);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    pendingCredentials.delete(credId);
    return null;
  }
  return { appId: entry.appId, secretId: entry.secretId };
}

export function deletePendingCredentials(credId: string | undefined): void {
  if (credId) pendingCredentials.delete(credId);
}

export function saveSessionToken(
  sessionId: string,
  appId: string,
  accessToken: string,
  userName?: string,
): void {
  const now = Date.now();
  for (const [key, entry] of sessions.entries()) {
    if (entry.expiresAt <= now) sessions.delete(key);
  }
  while (sessions.size >= MAX_SESSIONS) {
    const oldestKey = sessions.keys().next().value;
    if (!oldestKey) break;
    sessions.delete(oldestKey);
  }
  sessions.set(sessionId, {
    appId,
    accessToken,
    userName,
    expiresAt: now + SESSION_TTL_MS,
  });
}

export function getSessionEntry(sessionId: string | undefined): FyersSessionEntry | null {
  if (!sessionId) return null;
  const entry = sessions.get(sessionId);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    sessions.delete(sessionId);
    return null;
  }
  return entry;
}

export function deleteSessionToken(sessionId: string | undefined): void {
  if (sessionId) sessions.delete(sessionId);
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
