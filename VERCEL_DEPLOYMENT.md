# Deploying Option Table to Vercel

## Vercel project settings

Import `sharadsg-developer/optiontable` into Vercel and use:

- Framework preset: Vite
- Build command: `npm run build`
- Output directory: `dist`

The repository includes `vercel.json` and an Express API function at `api/index.ts`. API and OAuth callback requests are routed to that function; Vite assets are served from `dist`.

## Environment variables

Set these in Vercel → Project → Settings → Environment Variables:

| Variable | Required | Purpose |
| --- | --- | --- |
| `APP_SESSION_SECRET` | Yes | Encrypts stateless OAuth and Fyers session cookies. Use a unique random value of at least 32 characters. |
| `APP_URL` | Recommended | Public production URL, e.g. `https://your-project.vercel.app`. |
| `FYERS_APP_ID` | Optional | Default Fyers app ID; users can also enter it in the UI. |
| `FYERS_SECRET_ID` | Optional | Default Fyers secret; users can also enter it in the UI. |
| `GEMINI_API_KEY` | Optional | Required only for Gemini-powered features. |

Generate the session secret locally with:

```bash
openssl rand -base64 48
```

Do not commit actual credentials or paste them into source files. Add environment variables in Vercel and redeploy after changing them.

## Fyers OAuth

Keep the Fyers redirect URI configured in the Fyers developer console consistent with the app's configured return URL. After deploying, open the Setup tab and connect Fyers. Production cookies are Secure and HttpOnly.

## Operational notes

- OAuth state, temporary credentials, and the Fyers access token are stored in authenticated, encrypted, short-lived cookies rather than process memory. This allows different serverless invocations to validate the same browser session.
- Stateless logout clears the browser cookie; it does not revoke the Fyers token at the broker.
- The live scanner uses Server-Sent Events. The API function is configured for up to 300 seconds, which is the current Hobby-plan maximum with Fluid compute. Streaming still ends when the function reaches that limit; a full-universe scan may need to be split into smaller user-triggered batches if it exceeds the limit.
- `/healthz` reports whether the required session secret is configured.
