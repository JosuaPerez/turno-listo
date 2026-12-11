/** @type {(v: unknown, n: number) => string} */
export const clean = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n + 1) : '');
/** @type {(value: unknown, status?: number, headers?: Record<string, string>) => Response} */
export const json = (value, status = 200, headers = {}) =>
  Response.json(value, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
/** @type {(error: string, status?: number) => Response} */
export const fail = (error, status = 400) => json({ error }, status);
export const ticket = () =>
  crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '');

/** @type {(pathname: string) => string} */
export const apiPath = (pathname) => pathname.replace(/^\/api\/v1(?=\/|$)/, '/api');
/**
 * @param {string} pathname
 * @param {Response} response
 */
export function withApiHeaders(pathname, response) {
  if (!/^\/api(?:\/|$)/.test(pathname)) return response;
  const headers = new Headers(response.headers);
  headers.set('X-Turno-API', '1');
  if (!/^\/api\/v\d+(?:\/|$)/.test(pathname)) headers.set('Deprecation', 'true');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
