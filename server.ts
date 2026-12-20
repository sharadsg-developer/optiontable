import 'dotenv/config';
import crypto from 'node:crypto';
import path from 'node:path';
import express from 'express';
import cookieParser from 'cookie-parser';
import {
  CRED_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  STATE_COOKIE_NAME,
  consumeOAuthState,
  createOAuthState,
  deletePendingCredentials,
  deleteSessionToken,
  getPendingCredentials,
  getRedirectUri,
  getSessionEntry,
  isAllowedRequestOrigin,
  renderOAuthCallbackHtml,
  savePendingCredentials,
  saveSessionToken,
} from './server/oauthHelpers.ts';
import {
  EMPTY_MONTHLY_PCR,
  FYERS_MAX_BATCH_SIZE,
  FyersAuthError,
  fetchFuturesOiMap,
  fetchFyersProfileName,
  fetchInitialFnoRows,
  fetchNiftyMonthlyPcr,
  fetchNseEarningsMap,
  fetchQuotesMap,
  fetchStockStrategyDetails,
  getMarketScheduleInfo,
  getNiftyFnoUniverse,
  scanSingleFnoSymbol,
  type FuturesOiSnapshot,
  type MonthlyPcrSnapshot,
} from './server/fyersService.ts';
import { CONDITION_RULES, evaluateVolatilityCondition } from './server/conditionEngine.ts';

const FYERS_AUTHORIZE_URL = 'https://api-t1.fyers.in/api/v3/generate-authcode';
const FYERS_VALIDATE_URL = 'https://api-t1.fyers.in/api/v3/validate-authcode';

const app = express();
app.set('trust proxy', 1);
app.use(express.json());
app.use(cookieParser());

const BASE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env['NODE_ENV'] === 'production',
  sameSite: (process.env['NODE_ENV'] === 'production' ? 'none' : 'lax') as 'none' | 'lax',
  path: '/',
};

const STATE_COOKIE_BASE = {
  httpOnly: true,
  secure: process.env['NODE_ENV'] === 'production',
  sameSite: (process.env['NODE_ENV'] === 'production' ? 'none' : 'lax') as 'none' | 'lax',
  path: '/auth/callback',
};

function getEnvFyersCredentials(): { appId: string; secretId: string } {
  return {
    appId: (process.env['FYERS_APP_ID'] || '').trim(),
    secretId: (process.env['FYERS_SECRET_ID'] || '').trim(),
  };
}

function resolveCredentialsForRequest(
  req: express.Request,
  bodyAppId?: string,
  bodySecretId?: string,
): { appId: string; secretId: string } {
  const trimmedApp = (bodyAppId || '').trim();
  const trimmedSecret = (bodySecretId || '').trim();
  if (trimmedApp && trimmedSecret) {
    return { appId: trimmedApp, secretId: trimmedSecret };
  }
  const credSid = req.cookies?.[CRED_COOKIE_NAME] as string | undefined;
  const pending = getPendingCredentials(credSid);
  if (pending?.appId && pending?.secretId) {
    return pending;
  }
  return getEnvFyersCredentials();
}

function maskAppId(appId: string): string | undefined {
  if (!appId) return undefined;
  if (appId.length <= 4) return appId;
  return `${appId.slice(0, 4)}••••${appId.slice(-4)}`;
}

app.get('/healthz', (_req, res) => {
  res.json({
    status: 'ok',
    sessionSecurityConfigured: (process.env['APP_SESSION_SECRET'] || '').trim().length >= 32,
  });
});

app.get('/api/auth/status', (req, res) => {
  const envCreds = getEnvFyersCredentials();
  const credSid = req.cookies?.[CRED_COOKIE_NAME] as string | undefined;
  const pending = getPendingCredentials(credSid);
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getSessionEntry(sid);
  const activeAppId = session?.appId || pending?.appId || envCreds.appId;

  res.json({
    configured: Boolean((envCreds.appId && envCreds.secretId) || (pending?.appId && pending?.secretId)),
    hasSessionCredentials: Boolean(pending?.appId && pending?.secretId),
    appIdPreview: maskAppId(activeAppId),
    connected: Boolean(session?.accessToken && session?.appId),
    returnUrl: getRedirectUri(),
    userName: session?.userName,
  });
});

function buildAuthorizePayload(appId: string, res: express.Response) {
  const { state, nonce } = createOAuthState();
  res.cookie(STATE_COOKIE_NAME, nonce, {
    ...STATE_COOKIE_BASE,
    maxAge: 10 * 60 * 1000,
  });

  const params = new URLSearchParams({
    client_id: appId,
    redirect_uri: getRedirectUri(),
    response_type: 'code',
    state,
  });
  return `${FYERS_AUTHORIZE_URL}?${params.toString()}`;
}

app.post('/api/auth/url', (req, res) => {
  if (!isAllowedRequestOrigin(req.headers.origin, req.headers.host)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }

  const bodyAppId = typeof req.body?.appId === 'string' ? req.body.appId : '';
  const bodySecretId = typeof req.body?.secretId === 'string' ? req.body.secretId : '';
  const { appId, secretId } = resolveCredentialsForRequest(req, bodyAppId, bodySecretId);

  if (!appId || !secretId) {
    res.status(400).json({
      error: 'Please enter both your Fyers App ID and Secret ID before connecting.',
    });
    return;
  }

  const oldCredId = req.cookies?.[CRED_COOKIE_NAME] as string | undefined;
  deletePendingCredentials(oldCredId);
  const credId = savePendingCredentials(appId, secretId);
  res.cookie(CRED_COOKIE_NAME, credId, {
    ...BASE_COOKIE_OPTIONS,
    maxAge: 30 * 60 * 1000,
  });

  res.json({ url: buildAuthorizePayload(appId, res) });
});

app.get('/api/auth/url', (req, res) => {
  const { appId, secretId } = resolveCredentialsForRequest(req);
  if (!appId || !secretId) {
    res.status(400).json({
      error: 'Please enter your Fyers App ID and Secret ID before connecting.',
    });
    return;
  }
  res.json({ url: buildAuthorizePayload(appId, res) });
});

function extractAuthCodeAndState(rawInput: string): { authCode?: string; state?: string } {
  const trimmed = rawInput.trim();
  if (!trimmed) return {};
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    try {
      const parsed = new URL(trimmed);
      const authCode =
        parsed.searchParams.get('auth_code') ||
        (parsed.searchParams.get('code') !== '200' ? parsed.searchParams.get('code') : null) ||
        undefined;
      const state = parsed.searchParams.get('state') || undefined;
      return { authCode, state };
    } catch {
      return {};
    }
  }
  if (trimmed.includes('auth_code=')) {
    const params = new URLSearchParams(trimmed.replace(/^\?/, ''));
    const authCode = params.get('auth_code') || undefined;
    const state = params.get('state') || undefined;
    return { authCode, state };
  }
  return { authCode: trimmed };
}

async function exchangeFyersAuthCode(authCode: string, appId: string, secretId: string) {
  const appIdHash = crypto
    .createHash('sha256')
    .update(`${appId}:${secretId}`, 'utf8')
    .digest('hex');

  let lastErrorMsg = 'Fyers token exchange failed';
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const tokenResp = await fetch(FYERS_VALIDATE_URL, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        appIdHash,
        code: authCode,
      }),
    });

    const tokenText = await tokenResp.text();
    let tokenData: {
      s?: string;
      code?: number;
      access_token?: string;
      message?: string;
    } | null = null;

    if (tokenText.trim()) {
      try {
        tokenData = JSON.parse(tokenText) as {
          s?: string;
          code?: number;
          access_token?: string;
          message?: string;
        };
      } catch {
        tokenData = null;
      }
    }

    if ((tokenResp.status === 502 || tokenResp.status === 503 || tokenResp.status === 504) && attempt < 2) {
      lastErrorMsg = `Fyers authentication server temporarily unavailable (HTTP ${tokenResp.status}).`;
      await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
      continue;
    }

    if (!tokenData) {
      throw new Error(
        `Fyers authentication returned HTTP ${tokenResp.status} (${tokenText.trim().slice(0, 80) || 'empty response'}). Please try again.`,
      );
    }

    if (!tokenResp.ok || tokenData.s !== 'ok' || !tokenData.access_token) {
      throw new Error(tokenData.message || `Fyers token exchange failed (HTTP ${tokenResp.status})`);
    }

    const userName = await fetchFyersProfileName(appId, tokenData.access_token);
    return { accessToken: tokenData.access_token, userName };
  }

  throw new Error(lastErrorMsg);
}

app.post('/api/auth/exchange-code', async (req, res) => {
  if (!isAllowedRequestOrigin(req.headers.origin, req.headers.host)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }

  const bodyAppId = typeof req.body?.appId === 'string' ? req.body.appId : '';
  const bodySecretId = typeof req.body?.secretId === 'string' ? req.body.secretId : '';
  const { appId, secretId } = resolveCredentialsForRequest(req, bodyAppId, bodySecretId);

  if (!appId || !secretId) {
    res.status(400).json({
      error: 'Please enter your Fyers App ID and Secret ID before verifying the auth code.',
    });
    return;
  }

  const rawInput = typeof req.body?.input === 'string' ? req.body.input : '';
  const { authCode } = extractAuthCodeAndState(rawInput);

  if (!authCode) {
    res.status(400).json({
      error: 'Please paste the Fyers auth_code or full redirected URL.',
    });
    return;
  }

  try {
    const { accessToken, userName } = await exchangeFyersAuthCode(authCode, appId, secretId);
    const sessionCookie = saveSessionToken(appId, accessToken, userName);

    const credSid = req.cookies?.[CRED_COOKIE_NAME] as string | undefined;
    deletePendingCredentials(credSid);
    res.clearCookie(CRED_COOKIE_NAME, BASE_COOKIE_OPTIONS);

    res.cookie(SESSION_COOKIE_NAME, sessionCookie, {
      ...BASE_COOKIE_OPTIONS,
      maxAge: 24 * 60 * 60 * 1000,
    });
    res.json({ connected: true, userName });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Fyers token exchange failed',
    });
  }
});

app.get(['/auth/callback', '/auth/callback/'], async (req, res) => {
  const error =
    typeof req.query['error'] === 'string'
      ? req.query['error']
      : typeof req.query['message'] === 'string' && req.query['s'] === 'error'
        ? req.query['message']
        : undefined;
  const authCode =
    typeof req.query['auth_code'] === 'string'
      ? req.query['auth_code']
      : typeof req.query['code'] === 'string' && req.query['code'] !== '200'
        ? req.query['code']
        : undefined;
  const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
  const stateNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;

  res.clearCookie(STATE_COOKIE_NAME, STATE_COOKIE_BASE);

  if (error || !authCode || !consumeOAuthState(state, stateNonce)) {
    res
      .status(400)
      .type('html')
      .send(renderOAuthCallbackHtml(false, error || 'Invalid or expired OAuth state'));
    return;
  }

  const { appId, secretId } = resolveCredentialsForRequest(req);
  if (!appId || !secretId) {
    res
      .status(500)
      .type('html')
      .send(renderOAuthCallbackHtml(false, 'Fyers credentials are not configured'));
    return;
  }

  try {
    const { accessToken, userName } = await exchangeFyersAuthCode(authCode, appId, secretId);
    const sessionCookie = saveSessionToken(appId, accessToken, userName);

    res.cookie(SESSION_COOKIE_NAME, sessionCookie, {
      ...BASE_COOKIE_OPTIONS,
      maxAge: 24 * 60 * 60 * 1000,
    });
    res.type('html').send(renderOAuthCallbackHtml(true));
  } catch (err) {
    console.error('Fyers OAuth callback error:', err);
    res
      .status(500)
      .type('html')
      .send(
        renderOAuthCallbackHtml(
          false,
          err instanceof Error ? err.message : 'Token exchange failed',
        ),
      );
  }
});

app.post('/api/auth/logout', (req, res) => {
  if (!isAllowedRequestOrigin(req.headers.origin, req.headers.host)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const credSid = req.cookies?.[CRED_COOKIE_NAME] as string | undefined;
  deleteSessionToken(sid);
  deletePendingCredentials(credSid);
  res.clearCookie(SESSION_COOKIE_NAME, BASE_COOKIE_OPTIONS);
  res.clearCookie(CRED_COOKIE_NAME, BASE_COOKIE_OPTIONS);
  res.json({ ok: true });
});

app.get('/api/rules', (_req, res) => {
  res.json({ rules: CONDITION_RULES });
});

app.post('/api/evaluate', (req, res) => {
  const { atmImpliedVolatility, hv10, ivRank, ivPercentile } = req.body as {
    atmImpliedVolatility?: number;
    hv10?: number;
    ivRank?: number;
    ivPercentile?: number;
  };
  if (
    typeof atmImpliedVolatility !== 'number' ||
    typeof hv10 !== 'number' ||
    typeof ivRank !== 'number' ||
    typeof ivPercentile !== 'number' ||
    !Number.isFinite(atmImpliedVolatility) ||
    !Number.isFinite(hv10) ||
    !Number.isFinite(ivRank) ||
    !Number.isFinite(ivPercentile)
  ) {
    res.status(400).json({
      error: 'Valid numeric atmImpliedVolatility, hv10, ivRank, and ivPercentile are required.',
    });
    return;
  }

  res.json(
    evaluateVolatilityCondition({
      atmImpliedVolatility,
      hv10,
      ivRank,
      ivPercentile,
    }),
  );
});

app.get('/api/fno-universe', async (req, res) => {
  try {
    const refresh = req.query['refresh'] === '1';
    const items = await getNiftyFnoUniverse(refresh);
    res.json({
      count: items.length,
      symbols: items,
      marketSchedule: getMarketScheduleInfo(items),
    });
  } catch (err) {
    console.error('F&O universe fetch error:', err);
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unable to load Nifty F&O universe',
    });
  }
});

app.get('/api/market-schedule', async (req, res) => {
  try {
    const items = await getNiftyFnoUniverse();
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const session = getSessionEntry(sid);
    const appId = session?.appId || getEnvFyersCredentials().appId;
    let niftyMonthlyPcr: MonthlyPcrSnapshot | null = null;
    if (appId && session?.accessToken) {
      niftyMonthlyPcr = await fetchNiftyMonthlyPcr(appId, session.accessToken).catch((err) => {
        if (err instanceof FyersAuthError) {
          deleteSessionToken(sid);
        }
        return null;
      });
    }
    res.json(getMarketScheduleInfo(items, niftyMonthlyPcr));
  } catch (err) {
    console.error('Market schedule error:', err);
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unable to load market schedule',
    });
  }
});

app.get('/api/initial-rows', async (_req, res) => {
  try {
    const [rows, items] = await Promise.all([
      fetchInitialFnoRows(),
      getNiftyFnoUniverse(),
    ]);
    res.json({
      count: rows.length,
      rows,
      marketSchedule: getMarketScheduleInfo(items),
    });
  } catch (err) {
    console.error('Initial rows fetch error:', err);
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unable to load Nifty F&O table rows',
    });
  }
});

app.get('/api/strategy/:symbol', async (req, res) => {
  const symbolParam = typeof req.params.symbol === 'string' ? req.params.symbol : '';
  if (!symbolParam || !/^[A-Za-z0-9&-]{1,24}$/.test(symbolParam)) {
    res.status(400).json({ error: 'Invalid stock symbol.' });
    return;
  }

  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getSessionEntry(sid);
  const activeAppId = session?.appId || getEnvFyersCredentials().appId;

  const numQuery = (key: string): number | undefined => {
    const raw = req.query[key];
    if (typeof raw !== 'string' || !raw.trim()) return undefined;
    const val = Number(raw);
    return Number.isFinite(val) && val > 0 ? val : undefined;
  };
  const signedNumQuery = (key: string): number | undefined => {
    const raw = req.query[key];
    if (typeof raw !== 'string' || !raw.trim()) return undefined;
    const val = Number(raw);
    return Number.isFinite(val) ? val : undefined;
  };

  try {
    const strategy = await fetchStockStrategyDetails({
      symbol: symbolParam,
      appId: activeAppId || undefined,
      accessToken: session?.accessToken || undefined,
      overrideAtmIv: numQuery('atmIv'),
      overrideHv10: numQuery('hv10'),
      overrideHv30: numQuery('hv30'),
      overrideIvRank: signedNumQuery('ivRank'),
      overrideIvPercentile: signedNumQuery('ivPercentile'),
      overrideSpot: numQuery('spot'),
      overrideChangePct: signedNumQuery('changePct'),
    });
    res.json(strategy);
  } catch (err) {
    if (err instanceof FyersAuthError) {
      deleteSessionToken(sid);
      res.status(401).json({ error: err.message });
      return;
    }
    const msg = err instanceof Error ? err.message : 'Unable to build option strategy';
    res.status(msg.includes('not in the Nifty F&O') ? 404 : 500).json({ error: msg });
  }
});

app.get('/api/scan/stream', async (req, res) => {
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getSessionEntry(sid);
  const appId = session?.appId || getEnvFyersCredentials().appId;

  if (!appId || !session?.accessToken) {
    res.status(401).json({ error: 'Fyers account is not connected. Please authenticate first.' });
    return;
  }

  const instrumentFilter = req.query['instrument'] === 'EQ' ? 'EQ' : 'ALL';
  const limitParam = Number(req.query['limit'] || 0);

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  let aborted = false;
  req.on('close', () => {
    aborted = true;
  });

  const sendEvent = (event: string, data: unknown) => {
    if (aborted) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  try {
    const allUniverse = await getNiftyFnoUniverse();
    let targets =
      instrumentFilter === 'EQ'
        ? allUniverse.filter((s) => s.instrumentType === 'EQ')
        : allUniverse;

    if (Number.isFinite(limitParam) && limitParam > 0) {
      targets = targets.slice(0, Math.min(limitParam, targets.length));
    }

    const niftyMonthlyPcr = await fetchNiftyMonthlyPcr(appId, session.accessToken, true).catch(
      (err) => {
        if (err instanceof FyersAuthError) throw err;
        return EMPTY_MONTHLY_PCR;
      },
    );
    const marketSchedule = getMarketScheduleInfo(allUniverse, niftyMonthlyPcr);

    sendEvent('start', {
      total: targets.length,
      batchSize: FYERS_MAX_BATCH_SIZE,
      marketSchedule,
    });

    const earningsMap = await fetchNseEarningsMap(targets);

    const batchSize = FYERS_MAX_BATCH_SIZE;
    let processed = 0;
    let skipped = 0;
    let lastSkipReason: string | null = null;

    for (let i = 0; i < targets.length; i += batchSize) {
      if (aborted) break;
      const batch = targets.slice(i, i + batchSize);

      // Fetch spot quotes & monthly futures OI deltas in lean batches of at most 3 symbols
      const [batchQuotesMap, batchFuturesOiMap] = await Promise.all([
        fetchQuotesMap(
          appId,
          session.accessToken,
          batch.map((t) => t.quoteSymbol),
        ).catch((err) => {
          if (err instanceof FyersAuthError) throw err;
          return new Map<string, { lp: number; chp: number; prevClose?: number }>();
        }),
        fetchFuturesOiMap(appId, session.accessToken, batch).catch((err) => {
          if (err instanceof FyersAuthError) throw err;
          return new Map<string, FuturesOiSnapshot>();
        }),
      ]);

      const batchResults = await Promise.all(
        batch.map(async (item) => {
          if (aborted) return null;
          const quote = batchQuotesMap.get(item.quoteSymbol);
          const futuresOi = batchFuturesOiMap.get(item.symbol) ?? null;
          const earnings = earningsMap.get(item.symbol);
          try {
            const row = await scanSingleFnoSymbol({
              item,
              spotPrice: quote?.lp ?? 0,
              changePct: quote?.chp ?? 0,
              prevClose: quote?.prevClose,
              earnings,
              monthlyPcrOverride: item.symbol === 'NIFTY' ? niftyMonthlyPcr : undefined,
              futuresOiOverride: futuresOi,
              appId,
              accessToken: session.accessToken,
            });
            return {
              row,
              error: row ? null : `No live option chain IV/LTP returned for ${item.symbol}`,
            };
          } catch (err) {
            if (err instanceof FyersAuthError) {
              throw err;
            }
            return { row: null, error: err instanceof Error ? err.message : 'Scan error' };
          }
        }),
      );

      for (const result of batchResults) {
        processed += 1;
        if (result?.row) {
          sendEvent('row', result.row);
        } else {
          skipped += 1;
          if (result?.error) lastSkipReason = result.error;
        }
      }

      sendEvent('progress', {
        processed,
        total: targets.length,
        skipped,
        lastSkipReason,
      });

      if (i + batchSize < targets.length && !aborted) {
        await new Promise((resolve) => setTimeout(resolve, 350));
      }
    }

    sendEvent('done', { processed, total: targets.length, skipped, lastSkipReason });
    res.end();
  } catch (err) {
    if (err instanceof FyersAuthError) {
      deleteSessionToken(sid);
      sendEvent('auth_expired', { message: err.message });
    } else {
      sendEvent('scan_error', {
        message: err instanceof Error ? err.message : 'Fyers market scan failed',
      });
    }
    res.end();
  }
});

function serveProductionAssets() {
  const distPath = path.resolve(process.cwd(), 'dist');
  app.use(express.static(distPath));
  app.get(/.*/, (_req, res) => {
    res.sendFile(path.join(distPath, 'index.html'));
  });
}

async function startServer() {
  const port = Number(process.env['PORT'] || 3000);
  if (process.env['NODE_ENV'] !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    serveProductionAssets();
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Option Table server listening on http://0.0.0.0:${port}`);
  });
}

if (process.env['VERCEL']) {
  // Vercel invokes the exported Express app directly; it does not run app.listen().
  // Include dist/** in the function bundle so Express can serve the Vite build.
  serveProductionAssets();
} else {
  startServer();
}

export default app;
