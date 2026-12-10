function normalizeApiBase(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim().replace(/\/+$/, '');
  if (!trimmed || trimmed === '/') return '';
  if (/^(MY_|YOUR_|https?:\/\/example\.com)/i.test(trimmed)) return '';

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (typeof window !== 'undefined') {
        // Same origin should always use relative /api/... paths
        if (parsed.origin === window.location.origin) {
          return '';
        }
        // AI Studio Cloud Run preview URLs require interactive browser auth and return HTML to external hosts
        if (parsed.hostname.endsWith('.run.app')) {
          return '';
        }
        // Any Vercel deployment hosts its own /api serverless functions on the same origin
        if (window.location.hostname.endsWith('.vercel.app') && parsed.hostname.endsWith('.vercel.app')) {
          return '';
        }
      }
      const cleanPath = parsed.pathname.replace(/\/+$/, '');
      if (cleanPath && cleanPath !== '') {
        // Ignore accidental UI subpaths like /index.html or /studio
        return parsed.origin;
      }
      return parsed.origin;
    } catch {
      return '';
    }
  }

  return '';
}

const API_BASE = normalizeApiBase(import.meta.env.VITE_API_BASE_URL);

export function apiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return API_BASE ? `${API_BASE}${normalizedPath}` : normalizedPath;
}

function isHtmlPayload(text: string, contentType: string): boolean {
  const trimmed = text.trimStart().toLowerCase();
  return (
    contentType.includes('text/html') ||
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<html')
  );
}

const HTML_ENDPOINT_HINT =
  'The backend API endpoint returned an HTML page instead of JSON. Ensure the Node/Express server or Vercel /api serverless functions are active and redeploy.';

export async function readApiErrorMessage(response: Response, fallback: string): Promise<string> {
  const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
  const rawText = await response.text().catch(() => '');

  if (rawText && (contentType.includes('application/json') || rawText.trimStart().startsWith('{'))) {
    try {
      const body = JSON.parse(rawText) as { error?: string; message?: string };
      if (body?.error) return body.error;
      if (body?.message) return body.message;
    } catch {
      // Fall through to status/HTML checks
    }
  }

  if (rawText && isHtmlPayload(rawText, contentType)) {
    if (response.status === 504 || response.status === 502) {
      return `Server timed out while processing the request (HTTP ${response.status}). Try fewer pages or click Try Again.`;
    }
    return `${HTML_ENDPOINT_HINT} (HTTP ${response.status})`;
  }

  if (response.status === 404) {
    return 'API endpoint returned 404 (Not Found). Please ensure the backend API is deployed and restart or redeploy the app.';
  }

  return `${fallback} (HTTP ${response.status}).`;
}

export async function readApiJson<T>(response: Response, fallback: string): Promise<T> {
  if (!response.ok) {
    throw new Error(await readApiErrorMessage(response, fallback));
  }

  const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
  const rawText = await response.text();

  if (isHtmlPayload(rawText, contentType)) {
    throw new Error(`${HTML_ENDPOINT_HINT} (${response.url || 'same-origin'})`);
  }

  try {
    return JSON.parse(rawText) as T;
  } catch {
    throw new Error(`${fallback}: Server returned an invalid non-JSON response.`);
  }
}

export async function apiFetchJson<T>(
  path: string,
  init: RequestInit,
  fallback: string
): Promise<T> {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const targetUrl = apiUrl(normalizedPath);

  let response: Response;
  try {
    response = await fetch(targetUrl, init);
  } catch (err) {
    if (API_BASE && !(err instanceof DOMException && err.name === 'AbortError')) {
      response = await fetch(normalizedPath, init);
      return readApiJson<T>(response, fallback);
    }
    throw err;
  }

  // If a configured external VITE_API_BASE_URL returned HTML or 404, seamlessly retry same-origin /api/*
  const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
  if (API_BASE && (response.status === 404 || contentType.includes('text/html'))) {
    const fallbackRes = await fetch(normalizedPath, init);
    return readApiJson<T>(fallbackRes, fallback);
  }

  return readApiJson<T>(response, fallback);
}
