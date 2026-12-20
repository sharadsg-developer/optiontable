import { useState, type FormEvent } from 'react';
import { Check, Copy, ExternalLink, RefreshCw, Search } from 'lucide-react';
import type { AuthStatusResponse, FnoUniverseSymbol } from '../types/optionTable';

const FIXED_RETURN_URL = 'https://trade.fyers.in/api-login/redirect-uri/index.html';

interface FyersSetupViewProps {
  authStatus: AuthStatusResponse | null;
  appId: string;
  secretId: string;
  onChangeAppId: (val: string) => void;
  onChangeSecretId: (val: string) => void;
  connecting: boolean;
  exchanging: boolean;
  authError: string | null;
  onConnect: () => void;
  onExchangeCode: (input: string) => Promise<void>;
  onDisconnect: () => void;
  universe: FnoUniverseSymbol[];
  universeLoading: boolean;
  universeError: string | null;
  onRefreshUniverse: () => void;
}

export function FyersSetupView({
  authStatus,
  appId,
  secretId,
  onChangeAppId,
  onChangeSecretId,
  connecting,
  exchanging,
  authError,
  onConnect,
  onExchangeCode,
  onDisconnect,
  universe,
  universeLoading,
  universeError,
  onRefreshUniverse,
}: FyersSetupViewProps) {
  const [copied, setCopied] = useState(false);
  const [search, setSearch] = useState('');
  const [authCodeInput, setAuthCodeInput] = useState('');

  const displayReturnUrl = authStatus?.returnUrl || FIXED_RETURN_URL;
  const canConnect =
    Boolean(appId.trim() && secretId.trim()) || Boolean(authStatus?.configured);

  const handleCopyReturnUrl = async () => {
    try {
      await navigator.clipboard.writeText(displayReturnUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback ignored
    }
  };

  const handleSubmitCode = async (e: FormEvent) => {
    e.preventDefault();
    if (!authCodeInput.trim()) return;
    await onExchangeCode(authCodeInput.trim());
    setAuthCodeInput('');
  };

  const filteredUniverse = universe.filter((item) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      item.symbol.toLowerCase().includes(q) ||
      item.companyName.toLowerCase().includes(q) ||
      item.quoteSymbol.toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-8">
      <section className="border border-slate-200 rounded-lg bg-white p-6 space-y-5 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
          <div className="space-y-1">
            <h2 className="text-lg font-semibold text-slate-900">Fyers API v3 Connection</h2>
            <p className="text-sm text-slate-600">
              Enter your Fyers App ID and Secret ID, verify the Return URL in your Fyers dashboard,
              and sign in to scan Nifty F&amp;O options using the next forthcoming futures expiry.
            </p>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {authStatus?.connected ? (
              <button
                type="button"
                onClick={onDisconnect}
                className="px-4 py-2 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 transition-colors whitespace-nowrap"
              >
                Disconnect Fyers
              </button>
            ) : (
              <button
                type="button"
                onClick={onConnect}
                disabled={connecting}
                className="px-4 py-2 text-xs font-semibold rounded-md bg-sky-600 text-white hover:bg-sky-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
              >
                {connecting ? 'Opening Fyers Login...' : 'Login to Fyers'}
              </button>
            )}
          </div>
        </div>

        {authError && (
          <div
            role="alert"
            className="border border-rose-300 bg-rose-50 rounded-md px-4 py-3 text-xs text-rose-800"
          >
            {authError}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 text-sm">
          <div className="space-y-3">
            <h3 className="text-xs font-semibold text-slate-800">
              1. Enter Fyers App ID &amp; Secret ID
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-xs text-slate-600">App ID (Client ID)</span>
                <input
                  type="text"
                  value={appId}
                  onChange={(e) => onChangeAppId(e.target.value)}
                  placeholder={authStatus?.appIdPreview || 'e.g. XXXXXXXX-100'}
                  disabled={authStatus?.connected}
                  className="w-full rounded-md border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-mono text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:bg-white focus:outline-none disabled:opacity-60"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-slate-600">Secret ID</span>
                <input
                  type="password"
                  value={secretId}
                  onChange={(e) => onChangeSecretId(e.target.value)}
                  placeholder="Enter Fyers Secret ID"
                  disabled={authStatus?.connected}
                  className="w-full rounded-md border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-mono text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:bg-white focus:outline-none disabled:opacity-60"
                />
              </label>
            </div>
            <div className="flex items-center justify-between border border-slate-200 rounded-md px-3 py-2 bg-slate-50 text-xs">
              <span className="text-slate-700 font-medium">Session Status</span>
              <span
                className={
                  authStatus?.connected ? 'text-emerald-700 font-semibold' : 'text-slate-500'
                }
              >
                {authStatus?.connected
                  ? `Connected${authStatus.userName ? ` (${authStatus.userName})` : ''}`
                  : authStatus?.hasSessionCredentials
                    ? 'Credentials staged on server'
                    : 'Not authenticated'}
              </span>
            </div>
          </div>

          <div className="space-y-3">
            <h3 className="text-xs font-semibold text-slate-800">
              2. Return URL in Fyers MyAPI Dashboard
            </h3>
            <p className="text-xs text-slate-600">
              Ensure your Fyers API v3 app uses this exact Return URL:
            </p>
            <div className="flex items-center gap-2">
              <code className="flex-1 rounded-md border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-mono text-sky-700 overflow-x-auto whitespace-nowrap">
                {displayReturnUrl}
              </code>
              <button
                type="button"
                onClick={handleCopyReturnUrl}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
              >
                {copied ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>Copy</span>
                  </>
                )}
              </button>
            </div>
            <a
              href="https://myapi.fyers.in/dashboard"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-700 hover:text-sky-800"
            >
              <span>Open Fyers API Dashboard</span>
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
        </div>

        {!authStatus?.connected && (
          <form
            onSubmit={handleSubmitCode}
            className="border-t border-slate-200 pt-4 space-y-2.5"
          >
            <label className="block text-xs font-semibold text-slate-800">
              3. Paste Fyers Auth Code or Redirected URL after Login
            </label>
            <p className="text-xs text-slate-600">
              After signing into Fyers, copy the <code className="font-mono text-slate-800">auth_code</code> or
              the full redirected URL from <code className="font-mono text-slate-800">trade.fyers.in</code> and
              paste it below to complete authentication.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={authCodeInput}
                onChange={(e) => setAuthCodeInput(e.target.value)}
                placeholder="Paste auth_code or https://trade.fyers.in/api-login/redirect-uri/index.html?s=ok&code=200&auth_code=..."
                className="flex-1 min-w-[260px] rounded-md border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-mono text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:bg-white focus:outline-none"
              />
              <button
                type="submit"
                disabled={exchanging || !authCodeInput.trim() || !canConnect}
                className="px-4 py-2 text-xs font-semibold rounded-md bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
              >
                {exchanging ? 'Verifying...' : 'Verify & Connect'}
              </button>
            </div>
          </form>
        )}
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Nifty F&amp;O Permitted Derivatives List
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              Live NSE equity &amp; index underlyings with next forthcoming futures expiry from Fyers
              symbol master ({universe.length} symbols).
            </p>
          </div>
          <div className="flex items-center gap-3">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Filter symbol..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-8 pr-3 py-1.5 text-xs rounded-md border border-slate-300 bg-white text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={onRefreshUniverse}
              disabled={universeLoading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${universeLoading ? 'animate-spin' : ''}`} />
              <span>Refresh List</span>
            </button>
          </div>
        </div>

        {universeError && (
          <div className="border border-rose-300 bg-rose-50 rounded-md px-4 py-3 text-xs text-rose-800">
            {universeError}
          </div>
        )}

        <div className="border border-slate-200 rounded-lg bg-white overflow-hidden shadow-xs">
          <div className="max-h-[420px] overflow-y-auto">
            <table className="w-full border-collapse text-left text-[13px]">
              <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-700">
                <tr>
                  <th className="py-2.5 px-4">Symbol</th>
                  <th className="py-2.5 px-4">Fyers Quote Ticker</th>
                  <th className="py-2.5 px-4">Instrument</th>
                  <th className="py-2.5 px-4">Next Futures Expiry</th>
                  <th className="py-2.5 px-4 text-right">F&amp;O Lot Size</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {universeLoading && universe.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-6 px-4 text-center text-xs text-slate-500">
                      Loading Nifty F&amp;O symbol master from Fyers...
                    </td>
                  </tr>
                ) : filteredUniverse.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-6 px-4 text-center text-xs text-slate-500">
                      No matching F&amp;O symbols found.
                    </td>
                  </tr>
                ) : (
                  filteredUniverse.map((item) => (
                    <tr key={item.symbol} className="hover:bg-slate-50">
                      <td className="py-2 px-4 font-semibold text-slate-900">{item.symbol}</td>
                      <td className="py-2 px-4 font-mono text-xs text-slate-700">
                        {item.quoteSymbol}
                      </td>
                      <td className="py-2 px-4 text-xs text-slate-600">
                        {item.instrumentType === 'INDEX' ? 'Index' : 'Equity'}
                      </td>
                      <td className="py-2 px-4 font-mono text-xs text-sky-700 font-medium">
                        {item.nextFuturesExpiryDate}
                      </td>
                      <td className="py-2 px-4 text-right font-mono tabular-nums text-slate-800">
                        {item.lotSize.toLocaleString('en-IN')}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </div>
  );
}
