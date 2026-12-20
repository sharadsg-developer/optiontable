# Deploying Option Table to Vercel

## Vercel project settings

Import `sharadsg-developer/optiontable` into Vercel and use the repository root as the Root Directory.

The committed `vercel.json` pins the deployment settings:

- Framework preset: **Express**
- Install command: `bun install --frozen-lockfile`
- Build command: `bun run build`
- Node.js runtime: `22.x` (from `package.json`)
- Function entry point: root `server.ts`
- Static build assets: `dist/**` included in the Express function bundle

Do not override these settings in the Vercel dashboard. The Express app serves the Vite-generated SPA and its assets, while keeping all existing `/api/*` and `/auth/*` routes on the same Express application. No separate API rewrite or API wrapper is required.

## Environment variables

Set these in Vercel → Project → Settings → Environment Variables for the environments you deploy:

| Variable | Required | Purpose |
| --- | --- | --- |
| `APP_SESSION_SECRET` | Yes for Fyers login | Encrypts stateless OAuth and Fyers session cookies. Use a unique random value of at least 32 characters. |
| `APP_URL` | Recommended | Public app URL, e.g. `https://your-project.vercel.app`. Vercel's `VERCEL_URL` is used as a fallback. |
| `FYERS_APP_ID` | Optional | Default Fyers app ID; users can also enter it in the UI. |
| `FYERS_SECRET_ID` | Optional | Default Fyers secret; users can also enter it in the UI. |
| `GEMINI_API_KEY` | Optional | Used only by Gemini-powered features. |

Generate the session secret locally with:

```powershell
$bytes = New-Object byte[] 48
[Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
[Convert]::ToBase64String($bytes)
```

Add the generated value directly in Vercel Environment Variables. Do not commit actual credentials or put secrets in source files. Redeploy after changing environment variables.

## Fyers OAuth

Keep the Fyers redirect URI in the Fyers developer console consistent with the return URL shown in the app. After deployment, open the Setup tab and connect Fyers. Production cookies are Secure and HttpOnly.

## Build and runtime validation

GitHub Actions runs all of the following on pushes and pull requests:

1. Install the exact dependency graph from `bun.lock` using `bun install --frozen-lockfile`.
2. Type-check with `bun run lint`.
3. Build production assets with `bun run build`.
4. Start the app in Vercel mode and smoke-test the SPA, generated JS asset, API routes, health endpoint, and encrypted OAuth credential cookie.

The live scanner streams Server-Sent Events from the Express function. Vercel supports streamed Node.js responses, but each invocation is subject to the configured function duration (300 seconds here). Very large scans must complete within that limit.

## Health check

After deployment, open `https://YOUR-DEPLOYMENT/healthz`. A healthy app responds with JSON containing `"status":"ok"` and `"sessionSecurityConfigured":true`.
