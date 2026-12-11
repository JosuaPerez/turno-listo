// Enrutamiento de la API: autenticación, límites, lectura del estado y escritura con revisión.
// Las reglas de la fila viven en queue.mjs, las acciones en actions.mjs y las vistas en views.mjs.
import {
  getAccount,
  authRoute,
  parseBody,
  allowed,
  readBearer,
  operatorAuthorized,
} from './auth.mjs';
import { NotificationProvider, dispatchNotices } from './notifications.mjs';
import { resetRoute } from './password-reset.mjs';
import { initial, newShop } from './shop.mjs';
import { json, fail, apiPath, withApiHeaders } from './http.mjs';
import { logEvent } from './log.mjs';
import { phoneNumber, normalize, expirePersonal, refreshNotices, pruneNotices } from './queue.mjs';
import { publicView, adminView } from './views.mjs';
import { runAction } from './actions.mjs';
import { maintain, tick } from './maintenance.mjs';
export { initial, newShop, phoneNumber, maintain, tick };

/** @type {Map<string, { hits: number, until: number }>} */
const readWindows = new Map();
// Public reads are limited per isolate. Writes and authentication keep shared limits.
/**
 * @param {string} slug
 * @param {string} ip
 * @param {number} [now]
 */
function allowPublicRead(slug, ip, now = Date.now()) {
  const key = slug + '\n' + ip,
    entry = readWindows.get(key);
  if (entry && entry.until > now) return ++entry.hits <= 300;
  if (readWindows.size >= 4096)
    readWindows.delete(/** @type {string} */ (readWindows.keys().next().value));
  readWindows.set(key, { hits: 1, until: now + 60000 });
  return true;
}
/**
 * @param {Request} request
 * @param {import('./types.js').Repository} repo
 * @param {import('./types.js').Env} [env]
 * @param {string} [ip]
 * @param {(task: Promise<unknown>) => void} [defer] En el Worker, ctx.waitUntil: envía avisos después de responder.
 */
export async function route(request, repo, env = {}, ip = 'unknown', defer) {
  const url = new URL(request.url),
    pathname = apiPath(url.pathname);
  let response;
  try {
    response = await handleRoute(request, repo, env, ip, defer, url, pathname);
  } catch (error) {
    logEvent('error', 'request_failed', { method: request.method, path: url.pathname }, error);
    response = fail('No pudimos completar la solicitud.', 500);
  }
  return withApiHeaders(url.pathname, response);
}
/**
 * @param {Request} request
 * @param {import('./types.js').Repository} repo
 * @param {import('./types.js').Env} env
 * @param {string} ip
 * @param {((task: Promise<unknown>) => void) | undefined} defer
 * @param {URL} url
 * @param {string} pathname
 */
async function handleRoute(request, repo, env, ip, defer, url, pathname) {
  if (env.TURNO_RUNTIME === 'worker') {
    if (pathname === '/api/auth/register' && !env.TURNO_INVITE)
      return fail('El registro no está habilitado', 503);
    if (
      pathname.startsWith('/api/auth/') &&
      pathname !== '/api/auth/logout' &&
      !env.TURNO_PASSWORD_PEPPER
    )
      return fail('El inicio de sesión no está configurado.', 503);
  }
  const provider = new NotificationProvider(env);
  const operatorPath = pathname === '/api/maintenance' || pathname === '/api/admin/reset';
  // Límite antes de revisar la clave: así no sirve para adivinarla, acierte o no el intento.
  // El cron llama como mucho una vez por minuto, muy por debajo del límite.
  if (
    operatorPath &&
    request.method === 'POST' &&
    !(await allowed(repo, env, request, 'operator', 30, 15 * 60000, ip))
  )
    return fail('Demasiados intentos. Intenta más tarde.', 429);
  const operatorBearer = operatorPath && (await operatorAuthorized(request, env));
  const sessionBearer =
    (pathname === '/api/agenda' || pathname === '/api/auth/logout') && readBearer(request);
  if (
    request.method === 'POST' &&
    !operatorBearer &&
    !sessionBearer &&
    request.headers.get('Origin') &&
    request.headers.get('Origin') !== url.origin
  )
    return fail('Origen no permitido.', 403);
  if (pathname === '/api/maintenance') {
    if (request.method !== 'POST' || !operatorBearer) return fail('Ruta no encontrada.', 404);
    await maintain(repo, env);
    return json({ ok: true });
  }
  if (pathname === '/api/admin/reset' || pathname === '/api/auth/reset')
    return resetRoute(request, repo, env, ip, pathname === '/api/admin/reset');
  const auth = pathname.match(/^\/api\/auth\/(login|register|logout)$/);
  if (auth) return authRoute(request, repo, env, ip, auth[1]);
  const match = pathname.match(/^\/api\/b\/([a-z0-9-]{1,48})\/(estado|fila)$/);
  const admin = pathname === '/api/agenda';
  if (!match && !admin) return fail('Ruta no encontrada.', 404);
  if (match && request.headers.has('Authorization'))
    return fail('Usa el token de turno para esta ruta.', 401);
  const account = admin ? await getAccount(request, repo) : null;
  if (admin && !account) return fail('Entra a tu agenda primero.', 401);
  if (match) {
    const permitted =
      request.method === 'GET'
        ? allowPublicRead(match[1], ip)
        : await allowed(
            repo,
            env,
            request,
            'public:' + match[1] + ':' + request.method,
            20,
            60000,
            ip,
          );
    if (!permitted) return fail('Demasiadas solicitudes. Intenta en un minuto.', 429);
  }
  // Sin cuenta es una ruta pública, así que `match` existe.
  const store = repo.shop(account?.slug || /** @type {RegExpMatchArray} */ (match)[1]);
  const raw = request.headers.get('X-Turno-Token') || '';
  const token = /^[a-f0-9]{64}$/.test(raw) ? raw : '';
  if (request.method === 'GET') {
    const s = await tick(store, provider);
    if (!s) return fail('Barbería no encontrada.', 404);
    return json(admin ? adminView(s, provider) : publicView(s, token));
  }
  if (request.method !== 'POST' || (match && match[2] !== 'fila'))
    return fail('Método inválido.', 405);
  const input = await parseBody(request);
  if (!input) return fail('Solicitud inválida o demasiado larga.');
  // Lee, aplica la acción sobre una copia y escribe solo si nadie cambió la fila mientras tanto.
  for (let attempt = 0; attempt < 5; attempt++) {
    const previous = await store.read();
    if (!previous) return fail('Barbería no encontrada.', 404);
    const s = normalize(structuredClone(previous));
    expirePersonal(s, Date.now());
    const ctx = { admin, token, revision: previous.revision, resultToken: token };
    const error = runAction(s, input, ctx);
    if (error) return error;
    refreshNotices(s);
    pruneNotices(s);
    s.revision = previous.revision + 1;
    if (await store.write(s, previous.revision)) {
      if (defer && provider.automatic) defer(dispatchNotices(store, provider));
      else await dispatchNotices(store, provider);
      return json(
        admin
          ? adminView(/** @type {import('./types.js').Shop} */ (await store.read()), provider)
          : { ...publicView(s, ctx.resultToken), token: ctx.resultToken },
      );
    }
  }
  return fail('La fila cambió. Intenta de nuevo.', 409);
}
