const BASE = '/api/v1';

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error?.message || `Eroare ${status}`);
    this.status = status;
    this.code = body?.error?.code;
    this.details = body?.error?.details || [];
  }

  // transformă [{ path, message }] în { numeCamp: mesaj }
  fieldErrors() {
    const out = {};
    for (const d of Array.isArray(this.details) ? this.details : []) {
      const raw = Array.isArray(d.path) ? d.path.join('.') : String(d.path ?? '');
      const key = raw.replace(/^(body|query|params|headers)\./, '');
      if (key && !out[key]) out[key] = d.message;
    }
    return out;
  }
}

export async function api(path, { method = 'GET', body, headers } = {}) {
  let res;
  try {
    res = await fetch(BASE + path, {
      method,
      credentials: 'include', // trimite cookie-ul de sesiune
      headers: {
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, { error: { message: 'Nu se poate contacta serverul.' } });
  }

  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);

  if (!res.ok) {
    if (res.status === 401) window.dispatchEvent(new Event('auth:expired'));
    throw new ApiError(res.status, data);
  }
  return data;
}

export const formatPrice = cents =>
  new Intl.NumberFormat('ro-RO', { style: 'currency', currency: 'RON' }).format(cents / 100);