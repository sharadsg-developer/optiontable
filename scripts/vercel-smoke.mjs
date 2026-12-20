import assert from 'node:assert/strict';
import { createServer } from 'node:http';

process.env.VERCEL = '1';
process.env.NODE_ENV = 'production';
process.env.APP_SESSION_SECRET = 'ci-only-session-secret-value-with-more-than-32-characters';

const { default: app } = await import('../server.ts');
const server = createServer(app);

await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});

const address = server.address();
if (!address || typeof address === 'string') {
  throw new Error('Smoke test server did not bind to a TCP port.');
}
const baseUrl = `http://127.0.0.1:${address.port}`;
process.env.APP_URL = baseUrl;

try {
  const healthResponse = await fetch(`${baseUrl}/healthz`);
  assert.equal(healthResponse.status, 200, 'health endpoint should return HTTP 200');
  const health = await healthResponse.json();
  assert.equal(health.status, 'ok');
  assert.equal(health.sessionSecurityConfigured, true);

  const homeResponse = await fetch(`${baseUrl}/`);
  assert.equal(homeResponse.status, 200, 'Vite index.html should be served by Express');
  const html = await homeResponse.text();
  assert.match(html, /<div id="root"><\/div>/, 'built SPA root should be present');

  const scriptPath = html.match(/src="([^"]+\.js)"/)?.[1];
  assert.ok(scriptPath, 'Vite JavaScript bundle should be referenced from index.html');
  const assetResponse = await fetch(new URL(scriptPath, baseUrl));
  assert.equal(assetResponse.status, 200, 'built JavaScript asset should be served');

  const rulesResponse = await fetch(`${baseUrl}/api/rules`);
  assert.equal(rulesResponse.status, 200, 'Express API routes should remain reachable');
  const rules = await rulesResponse.json();
  assert.ok(Array.isArray(rules.rules), 'rules endpoint should return a rules array');

  const authResponse = await fetch(`${baseUrl}/api/auth/url`, {
    method: 'POST',
    headers: {
      origin: baseUrl,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ appId: 'CI_APP_ID', secretId: 'CI_SECRET_ID' }),
  });
  assert.equal(authResponse.status, 200, 'OAuth URL endpoint should create encrypted cookies');
  const authPayload = await authResponse.json();
  assert.match(authPayload.url, /^https:\/\/api-t1\.fyers\.in\//);

  const cookies = authResponse.headers.getSetCookie();
  const credentialCookie = cookies.find((cookie) => cookie.startsWith('fyers_cred_sid='));
  assert.ok(credentialCookie, 'temporary encrypted credential cookie should be issued');

  const statusResponse = await fetch(`${baseUrl}/api/auth/status`, {
    headers: { cookie: credentialCookie.split(';', 1)[0] },
  });
  assert.equal(statusResponse.status, 200);
  const authStatus = await statusResponse.json();
  assert.equal(authStatus.configured, true);
  assert.equal(authStatus.hasSessionCredentials, true);

  console.log('Vercel Express smoke test passed: static SPA, assets, API routes, and encrypted OAuth cookies.');
} finally {
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
