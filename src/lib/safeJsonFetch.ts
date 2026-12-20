export interface SafeJsonResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
  errorMessage: string | null;
}

const TRANSIENT_STATUSES = new Set([502, 503, 504]);

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function formatNonJsonError(status: number, rawText: string): string {
  const trimmed = rawText.trim();
  if (status === 503 || /service unavailable/i.test(trimmed)) {
    return 'Service is temporarily unavailable (HTTP 503). Please try again in a moment.';
  }
  if (status === 502 || status === 504) {
    return `Upstream gateway timeout (HTTP ${status}). Please try again.`;
  }
  if (trimmed.startsWith('<')) {
    return `Unexpected server response (HTTP ${status}). Please refresh and try again.`;
  }
  if (trimmed) {
    return trimmed.slice(0, 180);
  }
  return `Request failed with HTTP ${status}`;
}

export async function safeJsonFetch<T>(
  url: string,
  init?: RequestInit,
  maxRetries = 3,
): Promise<SafeJsonResult<T>> {
  let lastStatus = 0;
  let lastError = 'Network request failed';

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const resp = await fetch(url, init);
      lastStatus = resp.status;
      const text = await resp.text();

      let parsed: unknown = null;
      let isValidJson = false;
      if (text.trim()) {
        try {
          parsed = JSON.parse(text);
          isValidJson = true;
        } catch {
          isValidJson = false;
        }
      }

      if (TRANSIENT_STATUSES.has(resp.status) && attempt < maxRetries) {
        lastError = isValidJson
          ? ((parsed as { error?: string; message?: string })?.error ||
            (parsed as { message?: string })?.message ||
            formatNonJsonError(resp.status, text))
          : formatNonJsonError(resp.status, text);
        await delay(350 * (attempt + 1));
        continue;
      }

      if (!isValidJson) {
        if (resp.ok && !text.trim()) {
          return { ok: true, status: resp.status, data: null, errorMessage: null };
        }
        return {
          ok: false,
          status: resp.status,
          data: null,
          errorMessage: formatNonJsonError(resp.status, text),
        };
      }

      const record = parsed as T & { error?: string; message?: string };
      if (!resp.ok) {
        return {
          ok: false,
          status: resp.status,
          data: record,
          errorMessage: record.error || record.message || `Request failed (HTTP ${resp.status})`,
        };
      }

      return {
        ok: true,
        status: resp.status,
        data: record,
        errorMessage: null,
      };
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Network error';
      if (attempt < maxRetries) {
        await delay(350 * (attempt + 1));
        continue;
      }
    }
  }

  return {
    ok: false,
    status: lastStatus || 503,
    data: null,
    errorMessage: lastError,
  };
}
