const API_BASE = import.meta.env.VITE_API_BASE_URL || '/api/v1';

export function getStoredToken(): string {
  return sessionStorage.getItem('pl_sync_token') || '';
}

export function setStoredToken(token: string): void {
  if (token) sessionStorage.setItem('pl_sync_token', token);
  else sessionStorage.removeItem('pl_sync_token');
}

export async function apiRequest<T = any>(
  path: string,
  options: { method?: string; body?: unknown } = {}
): Promise<T> {
  const token = getStoredToken();
  const res = await fetch(`${API_BASE}${path}`, {
    method: options.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (data as { error?: string }).error || `Request failed (${res.status})`;
    const err = new Error(msg) as Error & { data?: unknown; status?: number };
    err.data = data;
    err.status = res.status;
    throw err;
  }
  return data as T;
}
