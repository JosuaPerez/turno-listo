import test from 'node:test';
import { NotificationProvider, dispatchNotices } from '../notifications.mjs';
import { issueReset } from '../password-reset.mjs';
import { secureResponse } from '../security.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { route, newShop as createShop, maintain } from '../api.mjs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { localRepository } from '../local-db.mjs';
import { predict, range, serviceMinutes, record } from '../estimates.mjs';
import { validHours, reception, summarize } from '../stats.mjs';
import { resolveNoShow } from '../queue.mjs';
import { publicView } from '../views.mjs';
import { makePassword, verifyPassword, digest, secretMatches } from '../auth.mjs';

// Las pruebas arman turnos, historial y repositorios con solo los campos que usa cada caso.
/** @type {(slug: string, name: string) => any} */
const newShop = createShop;
/** @type {(value: object) => any} */
const fake = (value) => value;

test('calcula en paralelo, limita la espera a su fila y aprende tras tres cortes', () => {
  const now = Date.now(),
    s = newShop('prueba', 'Prueba');
  s.chairs.push({ id: 'dos', name: 'Sillón 2' });
  s.active.principal = { started: now - 10 * 60000, minutes: 30 };
  const a = fake({ serviceId: 'corte', minutes: 30, chairId: 'principal' }),
    b = fake({ serviceId: 'corte', minutes: 30, chairId: 'dos' });
  s.queue = [a, b];
  assert.deepEqual(range(predict(s, a, now)), [20, 25]);
  assert.deepEqual(range(predict(s, b, now)), [0, 0]);
  s.mode = 'individual';
  assert.equal(predict(s, a, now), 20);
  assert.equal(predict(s, b, now), 0);
  for (const minutes of [15, 20])
    s.history.push({ chairId: 'dos', serviceId: 'corte', outcome: 'served', minutes });
  assert.equal(serviceMinutes(s, 'corte', 'dos', 30), 30);
  s.history.push({ chairId: 'dos', serviceId: 'corte', outcome: 'served', minutes: 25 });
  assert.equal(serviceMinutes(s, 'corte', 'dos', 30), 20);
  assert.equal(serviceMinutes(s, 'corte', 'principal', 30), 30);
});

test('no aprende de cortes de pocos segundos: un toque de prueba no deja la espera en cero', () => {
  const s = newShop('prueba', 'Prueba');
  /** @param {number} minutes */
  const served = (minutes) =>
    s.history.push(fake({ chairId: 'principal', serviceId: 'corte', outcome: 'served', minutes }));
  // Lo que pasó en la demo: «Empezar corte» y «Terminar» seguidos, cuatro veces.
  for (const minutes of [0.58, 0.1, 0.1, 0.1]) served(minutes);
  assert.equal(serviceMinutes(s, 'corte', 'principal', 30), 30);
  s.queue = [1, 2, 3, 4].map(() => fake({ serviceId: 'corte', minutes: 30, chairId: null }));
  assert.deepEqual(range(predict(s)), [120, 125]);
  // Menos de un cuarto de lo configurado no cuenta; los cortes reales siguen enseñando.
  for (const minutes of [20, 25, 30, 7]) served(minutes);
  assert.equal(serviceMinutes(s, 'corte', 'principal', 30), 25);
});

test('cada cliente ve cuántos tiene delante sin contarse a sí mismo', () => {
  const s = newShop('prueba', 'Prueba');
  const turn = (/** @type {string} */ token, /** @type {string | null} */ chairId = null) =>
    fake({ token, serviceId: 'corte', minutes: 30, chairId });
  const ahead = (/** @type {string} */ token) => publicView(s, token).own?.ahead;
  s.queue = [turn('a'), turn('b')];
  assert.deepEqual([ahead('a'), ahead('b')], [0, 1]);
  // Quien está en el sillón también va delante; quien aún no se anota los cuenta a todos.
  s.active.principal = { ...turn('x'), started: Date.now() };
  assert.deepEqual([ahead('a'), ahead('b'), publicView(s, '').ahead], [1, 2, 3]);
  // Con barbero elegido no cuentan ni la fila ni el sillón de otro barbero.
  s.chairs.push({ id: 'dos', name: 'Sillón 2' });
  s.queue = [turn('a', 'principal'), turn('c', 'dos')];
  assert.deepEqual([ahead('a'), ahead('c')], [1, 0]);
});

test('hash de Cloudflare usa un secreto separado y mantiene compatibilidad local', async () => {
  const password = 'clave larga de prueba';
  const v2 = await makePassword(password, 'pepper-de-prueba');
  assert.match(v2, /^v2:/);
  assert.equal(await verifyPassword(password, v2, 'pepper-de-prueba'), true);
  assert.equal(await verifyPassword(password, v2, 'otro-pepper'), false);
  const local = await makePassword(password);
  assert.equal(await verifyPassword(password, local, 'otro-pepper'), true);
});

test('horario y resumen usan el día local de Santo Domingo', () => {
  const s = newShop('prueba', 'Prueba');
  s.hours = validHours({ enabled: true, days: [1], from: '09:00', to: '19:00' });
  const open = Date.parse('2026-11-09T13:00:00Z');
  assert.equal(reception(s, open - 1), false);
  assert.equal(reception(s, open), true);
  assert.equal(reception(s, Date.parse('2026-11-09T23:00:00Z')), false);
  s.open = false;
  assert.equal(reception(s, open), false);
  s.history.push(
    { outcome: 'served', at: open, started: open, minutes: 20, serviceId: 'corte' },
    { outcome: 'no-show', at: open + 1 },
    { outcome: 'left', at: open + 1 },
  );
  const stats = summarize(s, open + 2);
  assert.equal(stats.today, 1);
  assert.equal(stats.week, 1);
  assert.equal(stats.peakHour, 'lunes 09:00');
  assert.equal(stats.noShows, 1);
  assert.equal(stats.exits, 1);
});

test('alta, duplicados, aislamiento, concurrencia, avisos, ausencias y privacidad', async () => {
  const dir = mkdtempSync(tmpdir() + '/turno-test-');
  const repo = localRepository(dir);
  const credentials = { email: 'uno@example.test', password: 'una clave larga y de prueba' };
  const env = { TURNO_RATE_SALT: 'salt-for-local-test' };
  let cookie = '';
  /** @param {string} path @param {{ body?: object, token?: string, session?: string, ip?: string, origin?: string }} [options] */
  async function req(path, { body, token, session = '', ip = '192.0.2.1', origin } = {}) {
    const headers = {};
    if (token) headers['X-Turno-Token'] = token;
    if (session) headers.Cookie = session;
    if (origin) headers.Origin = origin;
    const result = await route(
      new Request('https://example.test' + path, {
        method: body ? 'POST' : 'GET',
        headers,
        body: body ? JSON.stringify(body) : undefined,
      }),
      repo,
      env,
      ip,
    );
    return {
      status: result.status,
      data: await result.json(),
      cookie: result.headers.get('Set-Cookie'),
    };
  }
  /** @param {string} action @param {Record<string, unknown>} [extra] */
  async function action(action, extra = {}) {
    return req('/api/agenda', { session: cookie, body: { action, ...extra } });
  }
  const register = await req('/api/auth/register', {
    body: { ...credentials, slug: 'uno', name: 'Barbería Uno' },
  });
  assert.equal(register.status, 200);
  assert.match(register.cookie, /HttpOnly; SameSite=Strict.*Secure/);
  cookie = register.cookie.split(';')[0];
  const hash = await makePassword('otra clave larga de prueba');
  assert.equal(
    await repo.createAccount(
      { slug: 'dos', email: 'dos@example.test', hash },
      newShop('dos', 'Barbería Dos'),
    ),
    true,
  );
  assert.equal((await req('/api/agenda')).status, 401);
  assert.equal((await action('qr-shared')).data.qrShared, true);
  assert.equal((await req('/api/agenda', { session: cookie })).data.qrShared, true);
  assert.equal((await action('add', { name: ' A ', serviceId: 'corte' })).status, 400);
  assert.equal(
    (await req('/api/auth/login', { body: { ...credentials, password: 'no coincide' } })).status,
    401,
  );
  const conflict = await req('/api/auth/register', {
    body: { ...credentials, slug: 'libre', name: 'Otra barbería' },
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.data.error, 'No pudimos crear la cuenta con esos datos.');
  const occupied = await req('/api/auth/register', {
    body: { ...credentials, email: 'otra@example.test', slug: 'uno', name: 'Otra barbería' },
  });
  assert.equal(occupied.status, 409);
  assert.equal(occupied.data.error, 'Ese enlace ya está en uso.');
  const login = await req('/api/auth/login', { body: credentials });
  assert.equal(login.status, 200);
  assert.equal(
    (await req('/api/agenda', { session: login.cookie.split(';')[0] })).data.slug,
    'uno',
  );
  const join = (name, phone) =>
    req('/api/b/uno/fila', {
      body: { name, phone, action: 'join', serviceId: 'corte', consent: true },
    });
  assert.equal(
    (
      await req('/api/b/uno/fila', {
        body: { action: 'join', name: 'Ax', phone: '8095550101', serviceId: 'corte' },
      })
    ).status,
    409,
  );
  assert.equal((await join('A', '8095550101')).status, 400);
  const first = await join('Ana', '809 555 0101'),
    second = await join('Juan', '8295550102');
  assert.equal(first.status, 200);
  assert.equal(second.data.own.position, 2);
  assert.equal((await join('Duplicado', '+1 (809) 555-0101')).status, 409);
  assert.equal((await req('/api/b/dos/estado', { token: first.data.token })).data.own, null);
  assert.equal((await req('/api/b/dos/estado')).data.waiting, 0);
  const publicView = await req('/api/b/uno/estado');
  assert.doesNotMatch(JSON.stringify(publicView.data), /Ana|Juan|18095550101/);
  const a = await Promise.all([
    action('next', { chairId: 'principal' }),
    action('next', { chairId: 'principal' }),
  ]);
  assert.deepEqual(a.map((x) => x.status).sort(), [200, 409]);
  let current = a.find((x) => x.status === 200).data.active.principal;
  assert.equal(current.name, 'Ana');
  assert.match(
    a.find((x) => x.status === 200).data.notices.find((n) => n.kind === 'called').url,
    /wa\.me\/18095550101/,
  );
  assert.equal(
    (await req('/api/b/uno/estado', { token: first.data.token })).data.own.status,
    'called',
  );
  const back = await action('no-show', {
    chairId: 'principal',
    id: current.id,
    disposition: 'back',
  });
  assert.deepEqual(
    back.data.queue.map((t) => t.name),
    ['Juan', 'Ana'],
  );
  assert.equal(back.data.stats.noShows, 1);
  const called = await action('next', { chairId: 'principal' });
  current = called.data.active.principal;
  assert.equal((await action('start', { chairId: 'principal', id: current.id })).status, 200);
  assert.equal(
    (await action('finish', { chairId: 'principal', id: current.id })).data.stats.today,
    1,
  );
  const erase = await req('/api/b/uno/fila', {
    token: first.data.token,
    body: { action: 'erase' },
  });
  assert.equal(erase.data.own, null);
  assert.equal((await req('/api/agenda', { session: cookie })).data.queue.length, 0);
  assert.equal((await join('Persona expirada', '8495550103')).status, 200);
  const store = repo.shop('uno'),
    s = await store.read(),
    rev = s.revision++;
  s.queue[0].joined = Date.now() - 86400001;
  assert.equal(await store.write(s, rev), true);
  assert.equal((await req('/api/b/uno/estado')).data.waiting, 0);
  assert.doesNotMatch(JSON.stringify(await store.read()), /Persona expirada|18495550103/);
  const setup = await req('/api/agenda', { session: cookie });
  const settings = setup.data;
  assert.equal((await action('settings', { ...settings, autoSkip: true })).status, 200);
  assert.equal((await join('No llegó', '8495550104')).status, 200);
  assert.equal((await action('next', { chairId: 'principal' })).status, 200);
  const expired = await store.read(),
    old = expired.revision++;
  expired.active.principal.deadline = Date.now() - 1;
  assert.equal(await store.write(expired, old), true);
  assert.equal((await req('/api/agenda', { session: cookie })).data.stats.noShows, 2);
  assert.equal(
    (
      await req('/api/agenda', {
        session: cookie,
        origin: 'https://other.test',
        body: { action: 'toggle' },
      })
    ).status,
    403,
  );
  let limited;
  for (let i = 0; i < 21; i++)
    limited = await req('/api/b/uno/fila', { body: { action: 'invalid' }, ip: '192.0.2.9' });
  assert.equal(limited.status, 429);
  await req('/api/auth/logout', { session: cookie, body: {} });
  assert.equal((await req('/api/agenda', { session: cookie })).status, 401);
});

test('avisa una sola vez con sillón ocupado y espera corta', async () => {
  const repo = localRepository(mkdtempSync(tmpdir() + '/turno-notices-'));
  const s = newShop('avisos', 'Avisos');
  const now = Date.now();
  s.queue = [
    {
      id: 't',
      name: 'Cliente',
      phone: '18095550101',
      joined: now,
      minutes: 15,
      serviceId: 'corte',
    },
  ];
  await repo.createAccount(
    { slug: 'avisos', email: 'avisos@example.test', hash: await makePassword(crypto.randomUUID()) },
    s,
  );
  const get = () => route(new Request('http://localhost/api/b/avisos/estado'), repo);
  const store = repo.shop('avisos');
  await get();
  let shop = fake(await store.read());
  assert.equal(shop.notices.length, 0);
  shop.active.principal = { id: 'active', joined: now, started: now - 20 * 60000, minutes: 30 };
  assert.equal(await store.write({ ...shop, revision: shop.revision + 1 }, shop.revision), true);
  await get();
  await get();
  shop = await store.read();
  assert.deepEqual(
    shop.notices.map((n) => n.id),
    ['t:soon'],
  );
  shop.notices = [];
  assert.equal(await store.write({ ...shop, revision: shop.revision + 1 }, shop.revision), true);
  await get();
  assert.equal((await store.read()).notices.length, 0);
});
test('Worker sin invitación bloquea el registro', async () => {
  const response = await route(
    new Request('https://example.test/api/auth/register', { method: 'POST' }),
    fake({}),
    { TURNO_RUNTIME: 'worker' },
  );
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, 'El registro no está habilitado');
});

test('las cabeceras protegen HTML, assets y API sin quitar cookies', () => {
  for (const type of ['text/html', 'text/css', 'application/json']) {
    const response = secureResponse(
      new Response('ok', { headers: { 'Content-Type': type, 'Set-Cookie': 'example=1' } }),
      true,
    );
    assert.equal(response.headers.get('Content-Type'), type);
    assert.equal(response.headers.get('Set-Cookie'), 'example=1');
    assert.match(
      response.headers.get('Content-Security-Policy'),
      /script-src 'self';.*frame-ancestors 'none'/,
    );
    assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer');
    assert.equal(response.headers.get('X-Frame-Options'), 'DENY');
    assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.match(response.headers.get('Strict-Transport-Security'), /max-age=/);
  }
  assert.equal(secureResponse(new Response()).headers.has('Strict-Transport-Security'), false);
});

test('un enlace de recuperación cambia la contraseña e invalida las sesiones', async () => {
  const repo = localRepository(mkdtempSync(tmpdir() + '/turno-reset-'));
  const env = {
    TURNO_MAINTENANCE_KEY: crypto.randomUUID(),
    TURNO_PASSWORD_PEPPER: crypto.randomUUID(),
  };
  const password = crypto.randomUUID(),
    next = crypto.randomUUID(),
    email = 'reset@example.test';
  const req = (path, body, headers = {}) =>
    route(
      new Request('https://example.test' + path, {
        method: body ? 'POST' : 'GET',
        body: body ? JSON.stringify(body) : undefined,
        headers,
      }),
      repo,
      env,
    );
  const register = await req('/api/auth/register', {
    slug: 'reset',
    name: 'Reset',
    email,
    password,
  });
  assert.equal(register.status, 200);
  const session = register.headers.get('Set-Cookie').split(';')[0];
  assert.equal((await req('/api/admin/reset', { email })).status, 404);
  const issue = await req(
    '/api/admin/reset',
    { email },
    { Authorization: 'Bearer ' + env.TURNO_MAINTENANCE_KEY },
  );
  const { link, expires } = await issue.json();
  assert.ok(expires - Date.now() > 29 * 60000);
  const token = new URLSearchParams(new URL(link).hash.slice(1)).get('t');
  assert.equal((await req('/api/auth/reset', { token, password: next })).status, 200);
  assert.equal((await req('/api/agenda', null, { Cookie: session })).status, 401);
  assert.equal((await req('/api/auth/login', { email, password })).status, 401);
  assert.equal((await req('/api/auth/login', { email, password: next })).status, 200);
});
test('ingresos estimados usan el precio al atender y el historial no conserva datos personales', () => {
  const now = Date.parse('2026-11-10T15:00:00Z'),
    s = newShop('cortes', 'Cortes');
  const t = fake({
    id: crypto.randomUUID(),
    name: 'Cliente Privado',
    phone: '18095550101',
    token: crypto.randomUUID(),
    serviceId: 'corte',
    started: now - 30 * 60000,
    joined: now - 40 * 60000,
  });
  record(s, t, 'principal', 'served', now - 86400000);
  assert.equal(summarize(s, now).week_revenue, null);
  assert.doesNotMatch(summarize(s, now).message, /Ingresos/);
  s.services[0].price = 350.25;
  record(s, t, 'principal', 'served', now);
  s.services[0].price = 900;
  record(s, t, 'principal', 'no-show', now);
  const result = summarize(s, now);
  assert.equal(result.today_revenue, 350.25);
  assert.equal(result.week_revenue, 350.25);
  assert.match(result.message, /Ingresos estimados: RD\$ 350.25/);
  assert.equal(s.history[1].serviceName, 'Corte');
  for (const entry of s.history)
    for (const key of ['name', 'phone', 'token', 'id'])
      assert.equal(Object.hasOwn(entry, key), false);
});

test('las estadísticas cuentan quién avisó que venía y quién llegó', (t) => {
  // Martes 10 de noviembre de 2026, 11:00 en Santo Domingo; la semana empieza el lunes 9.
  const now = Date.parse('2026-11-10T15:00:00Z'),
    s = newShop('camino-stats', 'Camino');
  t.mock.timers.enable({ apis: ['Date'], now });
  /** @param {boolean} onWay */
  const ticket = (onWay) =>
    fake({
      id: crypto.randomUUID(),
      serviceId: 'corte',
      joined: now - 40 * 60000,
      started: now - 30 * 60000,
      ...(onWay ? { onWay: now - 45 * 60000 } : {}),
    });
  record(s, ticket(true), 'principal', 'served', now);
  record(s, ticket(true), 'principal', 'no-show', now);
  record(s, ticket(false), 'principal', 'no-show', now);
  record(s, ticket(true), 'principal', 'left', now);
  record(s, ticket(true), 'principal', 'served', Date.parse('2026-11-08T15:00:00Z')); // domingo anterior
  // Entrada anterior a esta función: no tiene el campo. No se sabe si avisó, así que no cuenta
  // como «ausencia sin aviso» (si contara, la semana de la publicación saldría inflada).
  s.history.push({ ...s.history[2], onWay: undefined });
  delete s.history.at(-1).onWay;
  // Avisó, llegó tarde y el barbero lo mandó al final: sí llegó.
  const late = ticket(true);
  s.active.principal = late;
  resolveNoShow(s, 'principal', late, 'back');

  assert.equal(s.history[0].onWay, true);
  assert.equal(s.history[2].onWay, false);
  const stats = summarize(s, now);
  assert.equal(stats.onWayWeek, 3);
  assert.equal(stats.onWayArrived, 2);
  assert.equal(stats.noShowsWithoutNotice, 1);
  assert.equal(stats.noShows, 4, '«Ausencias» sigue contando cada ausencia marcada');
  assert.match(stats.message, /Avisaron que venían: 3; llegaron: 2\./);

  const empty = summarize(newShop('sin-avisos', 'Sin avisos'), now);
  assert.equal(empty.onWayWeek, 0);
  assert.equal(empty.onWayArrived, 0);
  assert.equal(empty.noShowsWithoutNotice, 0);
  assert.doesNotMatch(empty.message, /Avisaron/);
});

test('el resumen por barbero cuenta solo la semana y el mensaje usa el singular', () => {
  const now = Date.parse('2026-11-12T18:00:00Z'); // jueves
  const s = newShop('semana', 'Semana');
  s.chairs.push({ id: 'dos', name: 'Yefri' });
  const cut = { outcome: 'served', serviceId: 'corte', chairId: 'principal', price: 500 };
  s.history.push(
    { ...cut, at: Date.parse('2026-11-08T15:00:00Z'), minutes: 90 }, // domingo anterior
    { ...cut, at: now - 1000, minutes: 20 },
    { ...cut, at: now - 1000, outcome: 'no-show', minutes: 0, price: null },
  );
  const stats = summarize(s, now);
  assert.deepEqual(stats.chairs, [
    { name: s.chairs[0].name, count: 1, revenue: 500, avg: 20 },
    { name: 'Yefri', count: 0, revenue: null, avg: null },
  ]);
  assert.match(stats.message, /^Esta semana atendiste 1 cliente\. /);
  s.history.push({ ...cut, at: now - 500, minutes: 20 });
  assert.match(summarize(s, now).message, /^Esta semana atendiste 2 clientes\. /);
});

test('WhatsApp automático confirma éxito y ofrece modo manual ante rechazo o timeout', async () => {
  const env = {
    WA_ACCESS_TOKEN: crypto.randomUUID(),
    WA_PHONE_NUMBER_ID: '123',
    WA_API_VERSION: 'v1.0',
    WA_TEMPLATE_SOON: 'turno_pronto',
    WA_TEMPLATE_CALLED: 'turno_listo',
  };
  for (const [status, expected] of [
    [200, 'sent'],
    [403, 'manual'],
    ['timeout', 'manual'],
  ]) {
    let s = {
        revision: 0,
        notices: [{ id: 'turno:called', kind: 'called', status: 'pending', phone: '18095550101' }],
      },
      calls = 0;
    const store = fake({
      read: () => structuredClone(s),
      write: (next, revision) => {
        if (s.revision !== revision) return false;
        s = structuredClone(next);
        return true;
      },
    });
    const provider = new NotificationProvider(env, async (url, options) => {
      calls++;
      assert.match(url, /^https:\/\/graph\.facebook\.com\//);
      assert.equal(
        JSON.parse(/** @type {string} */ (options.body)).template.name,
        env.WA_TEMPLATE_CALLED,
      );
      assert.ok(options.signal instanceof AbortSignal);
      if (status === 'timeout') throw new DOMException('Tiempo agotado', 'TimeoutError');
      return new Response(null, { status: /** @type {number} */ (status) });
    });
    await Promise.all([dispatchNotices(store, provider), dispatchNotices(store, provider)]);
    assert.equal(s.notices[0].status, expected);
    assert.equal(calls, 1);
  }
});

test('rechaza ajustes inválidos y evita perder servicios con turnos activos', async () => {
  const repo = localRepository(mkdtempSync(tmpdir() + '/turno-settings-'));
  const env = { TURNO_PASSWORD_PEPPER: crypto.randomUUID() };
  const call = (path, body, cookie) =>
    route(
      new Request('https://example.test' + path, {
        method: body ? 'POST' : 'GET',
        body: body ? JSON.stringify(body) : undefined,
        headers: cookie ? { Cookie: cookie } : {},
      }),
      repo,
      env,
    );
  const registered = await call('/api/auth/register', {
    slug: 'ajustes',
    name: 'Ajustes',
    email: 'ajustes@example.test',
    password: crypto.randomUUID(),
  });
  const cookie = registered.headers.get('Set-Cookie').split(';')[0];
  const shop = await (await call('/api/agenda', null, cookie)).json();
  const settings = (fields) =>
    call('/api/agenda', { ...shop, action: 'settings', ...fields }, cookie);
  for (const fields of [
    { services: [] },
    { services: [{ name: 'Corte', minutes: 181 }] },
    { services: [{ name: 'Corte', minutes: 30, price: -1 }] },
    { services: Array.from({ length: 13 }, (_, i) => ({ name: 'Servicio ' + i, minutes: 30 })) },
    { chairs: [] },
    { chairs: Array.from({ length: 9 }, (_, i) => ({ name: 'Sillón ' + i })) },
    { mode: 'invalido' },
    { hours: { enabled: true, days: [1], from: '19:00', to: '09:00' } },
    { hours: { enabled: true, days: [7], from: '09:00', to: '19:00' } },
    { noShowMinutes: 31 },
    { phone: '123' },
  ])
    assert.equal((await settings(fields)).status, 400, JSON.stringify(fields));
  assert.equal(
    (await settings({ services: [{ ...shop.services[0], price: '350.25' }] })).status,
    200,
  );
  assert.equal(
    (
      await call(
        '/api/agenda',
        { action: 'add', name: 'Cliente', serviceId: shop.services[0].id },
        cookie,
      )
    ).status,
    200,
  );
  assert.equal(
    (await settings({ services: [{ name: 'Servicio nuevo', minutes: 30 }] })).status,
    409,
  );
});

test('caducan turnos y avisos sin exponer datos de otras personas', async () => {
  const repo = localRepository(mkdtempSync(tmpdir() + '/turno-privacy-'));
  const s = newShop('privado', 'Barbería privada'),
    now = Date.now(),
    old = now - 86400001;
  const privateToken = () =>
    crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '');
  const turn = (id, name, phone, joined) => ({
    id,
    name,
    phone,
    joined,
    minutes: 30,
    serviceId: 'corte',
    token: privateToken(),
    soonNotified: true,
  });
  const first = turn('first', 'Persona Uno', '18095550101', now);
  const second = turn('second', 'Persona Dos', '18295550102', now);
  const expired = turn('expired', 'Persona Vieja', '18495550103', old);
  const called = turn('called', 'Persona Ausente', '18495550104', old);
  s.queue = [first, second, expired];
  s.active.principal = { ...called, deadline: old + 300000 };
  s.notices = [
    {
      id: 'first:soon',
      kind: 'soon',
      status: 'manual',
      created: old,
      name: first.name,
      phone: first.phone,
    },
    {
      id: 'second:soon',
      kind: 'soon',
      status: 'manual',
      created: now,
      name: second.name,
      phone: second.phone,
    },
  ];
  await repo.createAccount(
    { slug: s.slug, email: 'privado@example.test', hash: await makePassword(crypto.randomUUID()) },
    s,
  );
  const view = async (token) =>
    route(
      new Request('http://localhost/api/b/privado/estado', {
        headers: token ? { 'X-Turno-Token': token } : {},
      }),
      repo,
    );
  for (const token of ['', first.token]) {
    const response = await view(token),
      body = await response.text();
    for (const t of [first, second, expired, called])
      for (const value of [t.name, t.phone, t.token]) assert.equal(body.includes(value), false);
    assert.equal(JSON.parse(body).own?.position, token ? 1 : undefined);
  }
  const remaining = await repo.shop(s.slug).read();
  assert.deepEqual(
    remaining.queue.map((t) => t.id),
    ['first', 'second'],
  );
  assert.deepEqual(Object.keys(remaining.active), []);
  assert.deepEqual(
    remaining.notices.map((n) => n.id),
    ['second:soon'],
  );
});

test('restablecimiento caduca, es atómico al reusar y limita intentos', async () => {
  const repo = localRepository(mkdtempSync(tmpdir() + '/turno-reset-limits-'));
  const env = { TURNO_PASSWORD_PEPPER: crypto.randomUUID() };
  const s = newShop('recuperar', 'Recuperar'),
    email = 'recuperar@example.test';
  await repo.createAccount(
    {
      slug: s.slug,
      email,
      hash: await makePassword(crypto.randomUUID(), env.TURNO_PASSWORD_PEPPER),
    },
    s,
  );
  const origin = 'https://example.test';
  const code = async (now) =>
    new URLSearchParams(
      new URL((await issueReset(repo, email, origin, now)).link).hash.slice(1),
    ).get('t');
  const reset = (token, ip) =>
    route(
      new Request(origin + '/api/auth/reset', {
        method: 'POST',
        body: JSON.stringify({ token, password: crypto.randomUUID() }),
      }),
      repo,
      env,
      ip,
    );
  const expired = await code(Date.now() - 30 * 60000 - 1);
  assert.equal((await reset(expired, '192.0.2.1')).status, 410);
  const active = await code(Date.now());
  const statuses = (await Promise.all([reset(active, '192.0.2.1'), reset(active, '192.0.2.1')]))
    .map((r) => r.status)
    .sort();
  assert.deepEqual(statuses, [200, 410]);
  for (let i = 0; i < 8; i++) assert.equal((await reset(expired, '192.0.2.2')).status, 410);
  assert.equal((await reset(expired, '192.0.2.2')).status, 429);
});

test('consultar una fila estable no escribe y devuelve la revisión', async () => {
  const s = { ...newShop('poll', 'Poll'), revision: 7 };
  let reads = 0,
    writes = 0,
    rateWrites = 0;
  const repo = fake({
    rate: () => {
      rateWrites++;
      return 1;
    },
    shop: () => ({
      read: () => {
        reads++;
        return structuredClone(s);
      },
      write: () => {
        writes++;
        return true;
      },
    }),
  });
  const get = () =>
    route(new Request('https://example.test/api/b/poll/estado'), repo, {}, '192.0.2.22');
  assert.equal((await (await get()).json()).revision, 7);
  assert.equal((await (await get()).json()).revision, 7);
  assert.equal(reads, 2);
  assert.equal(writes, 0);
  assert.equal(rateWrites, 0);
});

test('v1 y el alias ejecutan la misma acción con cabeceras de transición', async () => {
  const repo = localRepository(mkdtempSync(tmpdir() + '/turno-version-'));
  const env = { TURNO_PASSWORD_PEPPER: crypto.randomUUID() };
  const call = (path, body, session) =>
    route(
      new Request('https://example.test' + path, {
        method: body ? 'POST' : 'GET',
        body: body ? JSON.stringify(body) : undefined,
        headers: session ? { Cookie: session } : {},
      }),
      repo,
      env,
    );
  const registration = await call('/api/v1/auth/register', {
    slug: 'version',
    name: 'Versión',
    email: 'version@example.test',
    password: crypto.randomUUID(),
  });
  assert.equal(registration.status, 200);
  const cookie = registration.headers.get('Set-Cookie').split(';')[0];
  for (const [path, deprecated, open] of [
    ['/api/v1/agenda', null, false],
    ['/api/agenda', 'true', true],
  ]) {
    const result = await call(path, { action: 'toggle' }, cookie);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('X-Turno-API'), '1');
    assert.equal(result.headers.get('Deprecation'), deprecated);
    assert.equal((await result.json()).open, open);
  }
  const old = await call('/api/agenda');
  assert.equal(old.status, 401);
  assert.equal(old.headers.get('X-Turno-API'), '1');
  assert.equal(old.headers.get('Deprecation'), 'true');
  const future = await call('/api/v2/agenda');
  assert.equal(future.status, 404);
  assert.equal(future.headers.get('X-Turno-API'), '1');
  assert.equal(future.headers.get('Deprecation'), null);
  const closed = await route(
    new Request('https://example.test/api/v1/auth/register', { method: 'POST' }),
    fake({}),
    { TURNO_RUNTIME: 'worker' },
  );
  assert.equal(closed.status, 503);
  assert.equal(closed.headers.get('X-Turno-API'), '1');
});

test('Bearer comparte expiración, revocación y aislamiento con la sesión de la barbería', async () => {
  const repo = localRepository(mkdtempSync(tmpdir() + '/turno-bearer-'));
  const env = { TURNO_PASSWORD_PEPPER: crypto.randomUUID() };
  const origin = 'https://example.test',
    outsider = 'https://otro.example.test';
  const email = 'bearer@example.test',
    password = crypto.randomUUID();
  const prefix = '/api/v1';
  /** @param {string} path @param {{ body?: object, cookie?: string, bearer?: string, from?: string, turn?: string, ip?: string }} [options] */
  const call = (path, { body, cookie, bearer, from, turn, ip = '192.0.2.11' } = {}) => {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    if (bearer !== undefined) headers.Authorization = 'Bearer ' + bearer;
    if (from) headers.Origin = from;
    if (turn) headers['X-Turno-Token'] = turn;
    return route(
      new Request(origin + prefix + path, {
        method: body ? 'POST' : 'GET',
        body: body ? JSON.stringify(body) : undefined,
        headers,
      }),
      repo,
      env,
      ip,
    );
  };
  const registered = await call('/auth/register', {
    body: { slug: 'bearer', name: 'Barbería Bearer', email, password, token: true },
  });
  assert.equal(registered.status, 200);
  const initial = await registered.json();
  assert.match(initial.token, /^[a-f0-9]{64}$/);
  assert.equal(typeof initial.expires, 'number');
  assert.ok(initial.expires > Date.now());
  const web = await call('/auth/login', { body: { email, password } });
  assert.equal(web.status, 200);
  assert.deepEqual(await web.json(), { ok: true, slug: 'bearer' });
  const cookie = web.headers.get('Set-Cookie').split(';')[0];
  assert.equal((await call('/agenda', { cookie })).status, 200);
  const native = await call('/auth/login', { body: { email, password, token: true } });
  assert.equal(native.status, 200);
  const credentials = await native.json(),
    bearer = credentials.token;
  const agenda = await call('/agenda', { bearer });
  assert.equal(agenda.status, 200);
  assert.equal((await agenda.json()).slug, 'bearer');
  assert.equal(
    (await call('/agenda', { cookie, body: { action: 'toggle' }, from: outsider })).status,
    403,
  );
  assert.equal(
    (await call('/agenda', { bearer, cookie, body: { action: 'toggle' }, from: outsider })).status,
    200,
  );
  assert.equal(
    (await call('/agenda', { bearer, cookie, body: { action: 'toggle' }, from: outsider })).status,
    200,
  );
  assert.equal(
    (await call('/auth/login', { bearer, body: { email, password, token: true }, from: outsider }))
      .status,
    403,
  );
  const fake = crypto.randomUUID().replaceAll('-', '').repeat(2);
  assert.equal((await call('/agenda', { bearer: 'inválido', cookie })).status, 401);
  assert.equal((await call('/agenda', { bearer: fake, cookie })).status, 401);
  const account = await repo.account(email);
  assert.equal(
    await repo.createSession(
      await digest(fake),
      account.slug,
      Date.now() - 1,
      account.password_hash,
    ),
    true,
  );
  assert.equal((await call('/agenda', { bearer: fake })).status, 401);
  const joined = await call('/b/bearer/fila', {
    body: {
      action: 'join',
      name: 'Cliente Prueba',
      phone: '8095550101',
      serviceId: 'corte',
      consent: true,
    },
  });
  assert.equal(joined.status, 200);
  const { token: turn } = await joined.json();
  assert.equal((await call('/agenda', { bearer: turn })).status, 401);
  assert.equal((await call('/b/bearer/estado', { bearer })).status, 401);
  assert.equal((await (await call('/b/bearer/estado', { turn: bearer })).json()).own, null);
  assert.equal((await (await call('/b/bearer/estado', { turn })).json()).own.position, 1);
  assert.equal(
    (await call('/auth/logout', { bearer, cookie, body: {}, from: outsider })).status,
    200,
  );
  assert.equal((await call('/agenda', { bearer })).status, 401);
  assert.equal((await call('/agenda', { cookie })).status, 200);
  const issued = await issueReset(repo, email, origin);
  const reset = new URLSearchParams(new URL(issued.link).hash.slice(1)).get('t');
  assert.equal(
    (await call('/auth/reset', { body: { token: reset, password: crypto.randomUUID() } })).status,
    200,
  );
  assert.equal((await call('/agenda', { bearer: initial.token })).status, 401);
  assert.equal((await call('/agenda', { cookie })).status, 401);
  for (let i = 0; i < 10; i++) {
    const attempt = await call('/auth/login', {
      body: { email, password, token: i % 2 === 0 },
      ip: '192.0.2.12',
    });
    assert.equal(attempt.status, 401);
  }
  assert.equal(
    (await call('/auth/login', { body: { email, password, token: true }, ip: '192.0.2.12' }))
      .status,
    429,
  );
});

test('finish-next termina y llama con una sola revisión en cada modo', async () => {
  for (const mode of ['shared', 'individual', 'empty']) {
    const repo = localRepository(mkdtempSync(tmpdir() + '/turno-finish-'));
    const shop = newShop('prueba', 'Prueba'),
      now = Date.now();
    const hash = await makePassword(crypto.randomUUID(), crypto.randomUUID());
    const credential = crypto.randomUUID().replaceAll('-', '').repeat(2);
    shop.mode = mode === 'individual' ? 'individual' : 'shared';
    shop.chairs.push({ id: 'otro', name: 'Otro' });
    shop.active.principal = {
      id: 'actual',
      name: 'Actual',
      serviceId: 'corte',
      started: now - 12 * 60000,
      joined: now - 14 * 60000,
    };
    if (mode !== 'empty')
      shop.queue = [
        {
          id: 'primero',
          name: 'Primero',
          chairId: mode === 'individual' ? 'otro' : null,
          serviceId: 'corte',
          minutes: 30,
          joined: now,
        },
        {
          id: 'segundo',
          name: 'Segundo',
          chairId: 'principal',
          serviceId: 'corte',
          minutes: 30,
          joined: now,
        },
      ];
    await repo.createAccount({ slug: shop.slug, email: 'prueba@example.test', hash }, shop);
    await repo.createSession(await digest(credential), shop.slug, now + 60000, hash);
    const finish = () =>
      route(
        new Request('https://example.test/api/v1/agenda', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + credential },
          body: JSON.stringify({ action: 'finish-next', chairId: 'principal', id: 'actual' }),
        }),
        repo,
      );
    const responses = await Promise.all([finish(), finish()]);
    assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
    const after = await repo.shop(shop.slug).read();
    assert.equal(after.revision, 1);
    assert.equal(
      after.active.principal?.id,
      mode === 'empty' ? undefined : mode === 'shared' ? 'primero' : 'segundo',
    );
    assert.equal(after.queue.length, mode === 'empty' ? 0 : 1);
    assert.equal(after.history.length, 1);
    assert.equal(after.history[0].outcome, 'served');
    assert.ok(after.history[0].minutes >= 12 && after.history[0].minutes < 13);
  }
});

test('una barbería existente se considera configurada y el registro nuevo empieza pendiente', async () => {
  const repo = localRepository(mkdtempSync(tmpdir() + '/turno-onboarding-'));
  const old = newShop('vieja', 'Vieja');
  delete old.onboarded;
  const pepper = crypto.randomUUID();
  await repo.createAccount(
    {
      slug: old.slug,
      email: 'vieja@example.test',
      hash: await makePassword(crypto.randomUUID(), pepper),
    },
    old,
  );
  assert.equal((await repo.shop(old.slug).read()).onboarded, true);
  const register = await route(
    new Request('http://localhost/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        slug: 'nueva',
        name: 'Nueva',
        email: 'nueva@example.test',
        password: crypto.randomUUID(),
      }),
    }),
    repo,
    { TURNO_PASSWORD_PEPPER: pepper },
  );
  assert.equal(register.status, 200);
  assert.equal((await repo.shop('nueva').read()).onboarded, false);
});

test('pausas y reorden mantienen los límites del sillón, la revisión y el historial', async () => {
  const repo = localRepository(mkdtempSync(tmpdir() + '/turno-pause-'));
  const shop = newShop('prueba', 'Prueba'),
    now = Date.now();
  const hash = await makePassword(crypto.randomUUID(), crypto.randomUUID());
  const credential = crypto.randomUUID().replaceAll('-', '').repeat(2);
  shop.mode = 'individual';
  shop.chairs.push({ id: 'otro', name: 'Otro' });
  const ticket = (id, chairId) => ({
    id,
    name: id,
    chairId,
    serviceId: 'corte',
    minutes: 30,
    joined: now,
  });
  shop.queue = [ticket('uno', 'principal'), ticket('otro', 'otro'), ticket('dos', 'principal')];
  shop.queue[2].soonNotified = true;
  await repo.createAccount({ slug: shop.slug, email: 'pausa@example.test', hash }, shop);
  await repo.createSession(await digest(credential), shop.slug, now + 120000, hash);
  const call = (body) =>
    route(
      new Request('https://example.test/api/v1/agenda', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + credential },
        body: JSON.stringify(body),
      }),
      repo,
    );
  assert.equal(
    (await call({ action: 'reorder', id: 'uno', direction: 'up', revision: 0 })).status,
    400,
  );
  const moves = await Promise.all([
    call({ action: 'reorder', id: 'dos', direction: 'first', revision: 0 }),
    call({ action: 'reorder', id: 'otro', direction: 'down', revision: 0 }),
  ]);
  assert.deepEqual(moves.map((r) => r.status).sort(), [200, 409]);
  const store = repo.shop(shop.slug);
  let current = await store.read();
  assert.deepEqual(
    current.queue.map((t) => t.id),
    moves[0].status === 200 ? ['dos', 'uno', 'otro'] : ['uno', 'dos', 'otro'],
  );
  assert.equal(current.queue.find((t) => t.id === 'dos').soonNotified, true);
  assert.equal((await call({ action: 'pause', chairId: 'principal', minutes: 10 })).status, 200);
  current = await store.read();
  assert.deepEqual(
    range(
      predict(
        current,
        current.queue.find((t) => t.chairId === 'principal'),
        current.chairs[0].pausedUntil - 10 * 60000,
      ),
    ),
    [10, 15],
  );
  assert.equal(
    predict(
      current,
      current.queue.find((t) => t.id === 'otro'),
    ),
    0,
  );
  assert.equal((await call({ action: 'next', chairId: 'principal' })).status, 409);
  assert.equal((await call({ action: 'next', chairId: 'otro' })).status, 200);
  current = await store.read();
  assert.deepEqual(current.history, []);
  assert.deepEqual(
    current.events.map((h) => h.outcome),
    ['reorder', 'pause'],
  );
  assert.equal(summarize(current).today, 0);
  assert.equal(serviceMinutes(current, 'corte', 'principal', 30), 30);
  for (const h of current.events) assert.equal('name' in h || 'phone' in h || 'token' in h, false);
  const revision = current.revision;
  current.chairs[0].pausedUntil = Date.now() - 1;
  current.revision++;
  assert.equal(await store.write(current, revision), true);
  assert.equal((await call({ action: 'next', chairId: 'principal' })).status, 200);
  assert.equal((await store.read()).active.principal.id, moves[0].status === 200 ? 'dos' : 'uno');
});

test('la fila compartida conserva el barbero pedido y permite reasignar con revisión', async () => {
  const repo = localRepository(mkdtempSync(tmpdir() + '/turno-choice-'));
  const s = newShop('choice', 'Choice'),
    now = Date.now(),
    hash = await makePassword(crypto.randomUUID(), crypto.randomUUID());
  const auth = crypto.randomUUID().replaceAll('-', '').repeat(2);
  s.chairs.push({ id: 'dos', name: 'Yefri', specialty: 'Barba', pausedUntil: now + 60000 });
  s.active.principal = { id: 'active', name: 'Privado', started: now, joined: now, minutes: 30 };
  await repo.createAccount({ slug: s.slug, email: 'choice@example.test', hash }, s);
  await repo.createSession(await digest(auth), s.slug, now + 60000, hash);
  const call = (path, body, headers = {}) =>
    route(
      new Request('https://example.test/api/v1/' + path, {
        method: body ? 'POST' : 'GET',
        body: body ? JSON.stringify(body) : undefined,
        headers,
      }),
      repo,
    );
  const add = (name, phone, chairId) =>
    call('b/choice/fila', {
      action: 'join',
      name,
      phone,
      chairId,
      serviceId: 'corte',
      consent: true,
    });
  const a = await (await add('Primero', '8095550101', 'principal')).json();
  const b = await (await add('Segundo', '8095550102', 'any')).json();
  assert.equal(b.own.position, 2);
  const publicView = await (await call('b/choice/estado')).json();
  assert.equal(publicView.chairs[1].state, 'pausa');
  assert.ok(publicView.anyRange[1] < publicView.chairs[0].range[1]);
  assert.doesNotMatch(JSON.stringify(publicView), /pausedUntil|Privado|Primero|8095550101/);
  const next = (body) => call('agenda', body, { Authorization: 'Bearer ' + auth });
  assert.equal((await next({ action: 'next', chairId: 'dos' })).status, 409);
  const moved = await (
    await call(
      'b/choice/fila',
      { action: 'reassign', chairId: 'dos', revision: b.revision },
      { 'X-Turno-Token': a.token },
    )
  ).json();
  assert.equal(moved.own.position, 1);
  assert.equal(moved.own.barber, 'Yefri');
  assert.equal(
    (
      await call(
        'b/choice/fila',
        { action: 'reassign', chairId: 'principal', revision: b.revision },
        { 'X-Turno-Token': a.token },
      )
    ).status,
    409,
  );
  const saved = await repo.shop(s.slug).read();
  assert.equal(
    (
      await next({
        action: 'reassign',
        id: saved.queue[0].id,
        chairId: 'principal',
        revision: saved.revision,
      })
    ).status,
    200,
  );
  await next({ action: 'resume', chairId: 'dos' });
  const called = await (await next({ action: 'next', chairId: 'dos' })).json();
  assert.equal(called.active.dos.name, 'Segundo');
  assert.equal(called.queue[0].name, 'Primero');
  const store = repo.shop(s.slug),
    current = await store.read(),
    rev = current.revision++;
  current.mode = 'individual';
  await store.write(current, rev);
  assert.equal((await add('Tercero', '8095550103', 'any')).status, 400);
  assert.equal((await add('Tercero', '8095550103', 'no-existe')).status, 400);
});

test('primera visita suma minutos y protege la nota hasta su caducidad', async () => {
  const repo = localRepository(mkdtempSync(tmpdir() + '/turno-first-'));
  const s = newShop('first', 'Primera visita');
  s.firstVisitMessage = 'Bienvenido';
  await repo.createAccount(
    {
      slug: s.slug,
      email: 'first@example.test',
      hash: await makePassword(crypto.randomUUID(), crypto.randomUUID()),
    },
    s,
  );
  const get = (path, opts = {}) =>
    route(new Request('https://example.test/api/v1/b/first/' + path, opts), repo);
  const joined = await (
    await get('fila', {
      method: 'POST',
      body: JSON.stringify({
        action: 'join',
        name: 'Cliente',
        phone: '8095550101',
        serviceId: 'corte',
        consent: true,
        firstVisit: true,
        note: '  Solo\u0000 las puntas  ',
      }),
    })
  ).json();
  assert.equal(joined.own.firstVisit, true);
  assert.equal(joined.own.note, 'Solo  las puntas');
  assert.equal(joined.own.firstVisitMessage, 'Bienvenido');
  assert.doesNotMatch(await (await get('estado')).text(), /las puntas|Bienvenido/);
  const store = repo.shop(s.slug),
    state = fake(await store.read()),
    rev = state.revision++;
  assert.equal(state.queue[0].minutes, 35);
  for (const minutes of [15, 20, 25])
    state.history.push({ outcome: 'served', chairId: 'principal', serviceId: 'corte', minutes });
  state.history.push({
    outcome: 'served',
    chairId: 'principal',
    serviceId: 'corte',
    minutes: 90,
    firstVisit: true,
  });
  assert.equal(serviceMinutes(state, 'corte', 'principal', 30), 20);
  state.queue[0].joined = Date.now() - 86400001;
  await store.write(state, rev);
  assert.equal(
    (await (await get('estado', { headers: { 'X-Turno-Token': joined.token } })).json()).own,
    null,
  );
  assert.deepEqual((await store.read()).queue, []);
});

test('Cómo llegar acepta solo enlaces de mapa HTTPS permitidos', async () => {
  const repo = localRepository(mkdtempSync(tmpdir() + '/turno-maps-'));
  const s = newShop('mapa', 'Mapa'),
    hash = await makePassword(crypto.randomUUID(), crypto.randomUUID()),
    key = crypto.randomUUID().replaceAll('-', '').repeat(2);
  await repo.createAccount({ slug: s.slug, email: 'maps@example.test', hash }, s);
  await repo.createSession(await digest(key), s.slug, Date.now() + 60000, hash);
  const change = (mapsUrl) =>
    route(
      new Request('https://example.test/api/v1/agenda', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + key },
        body: JSON.stringify({
          ...s,
          action: 'settings',
          address: 'Av. Duarte 10',
          mapsUrl,
          payments: ['efectivo'],
        }),
      }),
      repo,
    );
  for (const url of [
    'javascript:alert(1)',
    'data:text/plain,mapa',
    'http://waze.com/live-map',
    'https://waze.com.example.test/',
    'https://google.com/search',
    'https://maps.google.com@evil.test/maps',
  ])
    assert.equal((await change(url)).status, 400, url);
  for (const url of [
    'https://www.google.com/maps/search/?api=1&query=Duarte',
    'https://maps.app.goo.gl/example',
    'https://goo.gl/maps/example',
    'https://ul.waze.com/ul?ll=18.4,-69.9',
  ])
    assert.equal((await change(url)).status, 200, url);
  const data = await (
    await route(new Request('https://example.test/api/v1/b/mapa/estado'), repo)
  ).json();
  assert.equal(data.address, 'Av. Duarte 10');
  assert.deepEqual(data.payments, ['efectivo']);
  assert.match(data.mapsUrl, /^https:\/\/ul\.waze\.com\//);
});

const loggedEntries = (mock) => mock.mock.calls.map((call) => JSON.parse(call.arguments[0]));

test('un error inesperado se registra con contexto y el cliente solo recibe un 500 genérico', async (t) => {
  const error = t.mock.method(console, 'error', () => {});
  const repo = fake({
    shop: () => ({
      read: async () => {
        throw Error('disco lleno');
      },
    }),
  });
  const response = await route(
    new Request('http://localhost/api/v1/b/rota/estado'),
    repo,
    {},
    '127.0.0.1',
  );
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: 'No pudimos completar la solicitud.' });
  const [entry] = loggedEntries(error);
  assert.equal(entry.level, 'error');
  assert.equal(entry.event, 'request_failed');
  assert.equal(entry.method, 'GET');
  assert.equal(entry.path, '/api/v1/b/rota/estado');
  assert.equal(entry.error.message, 'disco lleno');
  assert.match(entry.error.stack, /disco lleno/);
});

test('el mantenimiento sigue con las demás barberías si una falla', async (t) => {
  const error = t.mock.method(console, 'error', () => {});
  const visited = [];
  const repo = fake({
    sweep: async () => {},
    shops: async () => ['mala', 'buena'],
    shop: (slug) => ({
      read: async () => {
        visited.push(slug);
        if (slug === 'mala') throw Error('JSON dañado');
        return null;
      },
    }),
  });
  await maintain(repo, {});
  assert.deepEqual(visited, ['mala', 'buena']);
  const [entry] = loggedEntries(error);
  assert.equal(entry.event, 'maintenance_shop_failed');
  assert.equal(entry.slug, 'mala');
  assert.equal(entry.error.message, 'JSON dañado');
});

test('la demo vuelve a tener 4 clientes de ejemplo y las barberías reales no se tocan', async () => {
  const repo = localRepository(mkdtempSync(tmpdir() + '/turno-demo-'));
  for (const slug of ['barberia-demo', 'real'])
    await repo.createAccount(
      { slug, email: slug + '@example.test', hash: 'x' },
      newShop(slug, slug),
    );
  const env = { TURNO_DEMO_SLUG: 'barberia-demo' };
  await maintain(repo, env);
  const demo = await repo.shop('barberia-demo').read();
  assert.deepEqual(
    demo.queue.map((/** @type {any} */ t) => t.name),
    ['Juan Pérez', 'Luis Gómez', 'Carlos Díaz', 'Miguel Santos'],
  );
  // Sin WhatsApp: los avisos de la demo nunca salen hacia números de verdad.
  assert.ok(demo.queue.every((/** @type {any} */ t) => !t.phone && t.serviceId === 'corte'));
  assert.equal((await repo.shop('real').read()).queue.length, 0);
  // Llena solo lo que falta, sin repetir a quien sigue esperando, y no escribe si ya está llena.
  demo.queue = demo.queue.slice(2);
  demo.revision++;
  assert.ok(await repo.shop('barberia-demo').write(demo, demo.revision - 1));
  await maintain(repo, env);
  const refilled = await repo.shop('barberia-demo').read();
  assert.deepEqual(
    refilled.queue.map((/** @type {any} */ t) => t.name),
    ['Carlos Díaz', 'Miguel Santos', 'Juan Pérez', 'Luis Gómez'],
  );
  await maintain(repo, env);
  assert.equal((await repo.shop('barberia-demo').read()).revision, refilled.revision);
  // Sin la variable (la producción privada) no se rellena nada.
  await maintain(repo, {});
  refilled.queue = [];
  refilled.revision++;
  await repo.shop('barberia-demo').write(refilled, refilled.revision - 1);
  await maintain(repo, {});
  assert.equal((await repo.shop('barberia-demo').read()).queue.length, 0);
});

test('un rechazo de WhatsApp se registra sin teléfono ni nombre', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const env = {
    WA_ACCESS_TOKEN: 'x',
    WA_PHONE_NUMBER_ID: '1',
    WA_API_VERSION: 'v20.0',
    WA_TEMPLATE_SOON: 'a',
    WA_TEMPLATE_CALLED: 'b',
  };
  const provider = new NotificationProvider(env, async () => ({ ok: false, status: 400 }));
  assert.equal(
    await provider.send(
      fake({ id: 't:soon', kind: 'soon', phone: '18095550123', name: 'Cliente Privado' }),
    ),
    false,
  );
  const [entry] = loggedEntries(warn);
  assert.deepEqual(
    { level: entry.level, event: entry.event, kind: entry.kind, status: entry.status },
    { level: 'warn', event: 'whatsapp_rejected', kind: 'soon', status: 400 },
  );
  const raw = warn.mock.calls[0].arguments[0];
  assert.doesNotMatch(raw, /18095550123|Cliente Privado/);
});

test('el Worker compilado registra los fallos del mantenimiento programado', async (t) => {
  await import('../build.mjs?' + Date.now());
  const worker = (
    await import(pathToFileURL(join(process.cwd(), 'dist/server/index.js')).href + '?' + Date.now())
  ).default;
  const error = t.mock.method(console, 'error', () => {});
  const pending = [];
  worker.scheduled(
    {},
    {
      DB: {
        prepare() {
          throw Error('D1 no disponible');
        },
      },
    },
    { waitUntil: (promise) => pending.push(promise) },
  );
  await Promise.all(pending);
  const [entry] = loggedEntries(error);
  assert.equal(entry.event, 'maintenance_failed');
  assert.equal(entry.error.message, 'D1 no disponible');
});

test('el Worker compilado sirve la portada en / y la app en las demás rutas', async () => {
  await import('../build.mjs?' + Date.now());
  const worker = (
    await import(pathToFileURL(join(process.cwd(), 'dist/server/index.js')).href + '?' + Date.now())
  ).default;
  /** @param {string} path */
  const get = (path) => worker.fetch(new Request('https://example.test' + path), {}, {});
  const home = await get('/');
  assert.equal(home.status, 200);
  assert.match(home.headers.get('Content-Type') || '', /^text\/html/);
  const page = await home.text();
  assert.match(page, /<h1[^>]*>[^<]*llegan cuando les toca/);
  assert.match(page, /href="\/b\/barberia-demo"/);
  assert.match(page, /href="\/barbero"/);
  // La portada no carga la app: sin scripts no puede consultar una barbería inexistente.
  assert.doesNotMatch(page, /<script/);
  for (const path of ['/barbero', '/b/barberia-demo']) {
    const app = await (await get(path)).text();
    assert.match(app, /src="\/assets\/app\.js"/, path);
  }
});

test('cada lado solo usa sus acciones; salir de la fila y marcar avisos enviados', async () => {
  const repo = localRepository(mkdtempSync(tmpdir() + '/turno-test-'));
  const env = { TURNO_RATE_SALT: 'salt-acciones' };
  /** @param {string} path @param {{ body?: object, token?: string, session?: string }} [options] */
  async function req(path, { body, token, session } = {}) {
    const headers = {};
    if (token) headers['X-Turno-Token'] = token;
    if (session) headers.Cookie = session;
    const result = await route(
      new Request('https://example.test' + path, {
        method: body ? 'POST' : 'GET',
        headers,
        body: body ? JSON.stringify(body) : undefined,
      }),
      repo,
      env,
      '192.0.2.50',
    );
    return {
      status: result.status,
      data: await result.json(),
      cookie: result.headers.get('Set-Cookie'),
    };
  }
  const register = await req('/api/auth/register', {
    body: {
      email: 'acciones@example.test',
      password: 'una clave larga y de prueba',
      slug: 'acciones',
      name: 'Acciones',
    },
  });
  const session = register.cookie.split(';')[0];
  /** @param {string} action @param {Record<string, unknown>} [extra] */
  const admin = (action, extra = {}) => req('/api/agenda', { session, body: { action, ...extra } });
  const join = (name, phone) =>
    req('/api/b/acciones/fila', {
      body: { action: 'join', name, phone, serviceId: 'corte', consent: true },
    });

  for (const action of ['add', 'settings', 'toggle', '__proto__', 'toString', ['join']]) {
    const result = await req('/api/b/acciones/fila', { body: { action } });
    assert.equal(result.data.error, 'Acción desconocida.', String(action));
  }
  for (const action of ['join', 'leave', 'erase', 'constructor']) {
    assert.equal((await admin(action)).data.error, 'Acción desconocida.', action);
  }

  const ana = await join('Ana', '8095550111');
  const pedro = await join('Pedro', '8095550112');
  const left = await req('/api/b/acciones/fila', {
    token: pedro.data.token,
    body: { action: 'leave' },
  });
  assert.equal(left.status, 200);
  assert.equal(left.data.token, '');
  assert.equal(left.data.own, null);
  assert.equal(left.data.waiting, 1);
  const again = await req('/api/b/acciones/fila', {
    token: pedro.data.token,
    body: { action: 'leave' },
  });
  assert.equal(again.status, 409);
  assert.equal((await req('/api/b/acciones/fila', { body: { action: 'leave' } })).status, 409);

  const called = await admin('next', { chairId: 'principal' });
  assert.equal(called.data.active.principal.name, 'Ana');
  const notice = called.data.notices.find((n) => n.kind === 'called');
  assert.ok(notice);
  const done = await admin('notice-done', { id: notice.id });
  assert.equal(done.status, 200);
  assert.equal(
    done.data.notices.some((n) => n.id === notice.id),
    false,
  );
  assert.equal(
    (await req('/api/b/acciones/estado', { token: ana.data.token })).data.own.status,
    'called',
  );
});

test('el cliente avisa que va en camino sin perder ni ganar nada', async () => {
  const repo = localRepository(mkdtempSync(tmpdir() + '/turno-test-'));
  const env = { TURNO_RATE_SALT: 'salt-camino' };
  /** @param {string} path @param {{ body?: object, token?: string, session?: string }} [options] */
  async function req(path, { body, token, session } = {}) {
    /** @type {Record<string, string>} */
    const headers = {};
    if (token) headers['X-Turno-Token'] = token;
    if (session) headers.Cookie = session;
    const result = await route(
      new Request('https://example.test' + path, {
        method: body ? 'POST' : 'GET',
        headers,
        body: body ? JSON.stringify(body) : undefined,
      }),
      repo,
      env,
      '192.0.2.60',
    );
    return { status: result.status, data: await result.json(), headers: result.headers };
  }
  const register = await req('/api/auth/register', {
    body: {
      email: 'camino@example.test',
      password: 'una clave larga y de prueba',
      slug: 'camino',
      name: 'Camino',
    },
  });
  const session = /** @type {string} */ (register.headers.get('Set-Cookie')).split(';')[0];
  /** @param {string} action @param {Record<string, unknown>} [extra] */
  const admin = (action, extra = {}) => req('/api/agenda', { session, body: { action, ...extra } });
  const panel = async () => (await req('/api/agenda', { session })).data;
  /** @param {string} name @param {string} phone */
  const join = (name, phone) =>
    req('/api/b/camino/fila', {
      body: { action: 'join', name, phone, serviceId: 'corte', consent: true },
    });
  /** @param {string} [token] */
  const onWay = (token) => req('/api/b/camino/fila', { token, body: { action: 'on-way' } });
  /** @param {string} token */
  const own = async (token) => (await req('/api/b/camino/estado', { token })).data.own;

  const ana = await join('Ana', '8095550121');
  const beto = await join('Beto', '8095550122');
  assert.equal((await onWay()).status, 409);

  const marked = await onWay(ana.data.token);
  assert.equal(marked.status, 200);
  assert.equal(marked.data.own.onWay, true);
  assert.equal((await own(beto.data.token)).onWay, false);
  const stamp = (await panel()).queue[0].onWay;
  assert.equal(typeof stamp, 'number');
  assert.equal((await onWay(ana.data.token)).status, 200);
  assert.equal((await panel()).queue[0].onWay, stamp, 'repetir no cambia la hora');

  // Llamado: el aviso sigue y se puede volver a avisar.
  const called = (await admin('next', { chairId: 'principal' })).data;
  assert.equal(called.active.principal.onWay, stamp);
  assert.equal((await onWay(ana.data.token)).status, 200);

  // Ausente mandado al final: el aviso ya no vale.
  const back = await admin('no-show', {
    id: called.active.principal.id,
    chairId: 'principal',
    disposition: 'back',
  });
  assert.equal(back.status, 200);
  assert.equal(back.data.queue.at(-1).name, 'Ana');
  assert.equal(back.data.queue.at(-1).onWay, undefined);
  assert.equal((await own(ana.data.token)).onWay, false);

  // Llamado sin haber avisado: el primer aviso llega ya llamado y se guarda.
  const betoCalled = (await admin('next', { chairId: 'principal' })).data.active.principal;
  assert.equal(betoCalled.name, 'Beto');
  assert.equal(betoCalled.onWay, undefined);
  assert.equal((await onWay(beto.data.token)).status, 200);
  const betoStamp = (await panel()).active.principal.onWay;
  assert.equal(typeof betoStamp, 'number');

  // El corte empieza justo cuando toca el botón: no hay error, solo ve que lo atienden.
  await admin('start', { id: betoCalled.id, chairId: 'principal' });
  const late = await onWay(beto.data.token);
  assert.equal(late.status, 200);
  assert.equal(late.data.own.status, 'serving');
  assert.equal((await panel()).active.principal.onWay, betoStamp, 'en el sillón no cambia nada');

  // Después de salir, el token ya no sirve.
  assert.equal(
    (await req('/api/b/camino/fila', { token: ana.data.token, body: { action: 'leave' } })).status,
    200,
  );
  assert.equal((await onWay(ana.data.token)).status, 409);

  // Después de borrar sus datos, tampoco.
  const caro = await join('Caro', '8095550123');
  assert.equal(
    (await req('/api/b/camino/fila', { token: caro.data.token, body: { action: 'erase' } })).status,
    200,
  );
  assert.equal((await onWay(caro.data.token)).status, 409);
  assert.equal(
    (await panel()).queue.some((/** @type {{ onWay?: number }} */ t) => t.onWay),
    false,
  );
});

test('las claves se comparan completas, sin aceptar prefijos ni tipos raros', async () => {
  assert.equal(await secretMatches('clave-correcta', 'clave-correcta'), true);
  for (const wrong of [
    'clave-correct',
    'clave-correctaX',
    '',
    null,
    undefined,
    123,
    ['clave-correcta'],
  ])
    assert.equal(await secretMatches(wrong, 'clave-correcta'), false, String(wrong));
  assert.equal(await secretMatches('', ''), false);
  assert.equal(await secretMatches('algo', undefined), false);
});

test('la clave de operador protege mantenimiento y recuperación, con límite por IP', async () => {
  const repo = localRepository(mkdtempSync(tmpdir() + '/turno-test-'));
  const env = { TURNO_RATE_SALT: 'salt-operador', TURNO_MAINTENANCE_KEY: 'k'.repeat(40) };
  /** @param {string} path @param {{ key?: string, ip?: string, method?: string, body?: object }} [options] */
  const call = async (path, { key, ip = '192.0.2.70', method = 'POST', body } = {}) => {
    /** @type {Record<string, string>} */
    const headers = {};
    if (key !== undefined) headers.Authorization = 'Bearer ' + key;
    const result = await route(
      new Request('https://example.test' + path, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
      }),
      repo,
      env,
      ip,
    );
    return result.status;
  };
  assert.equal(await call('/api/v1/maintenance'), 404);
  assert.equal(await call('/api/v1/maintenance', { key: 'k'.repeat(39) }), 404);
  assert.equal(await call('/api/v1/maintenance', { key: 'k'.repeat(40) + 'x' }), 404);
  assert.equal(
    await call('/api/v1/maintenance', { key: env.TURNO_MAINTENANCE_KEY, method: 'GET' }),
    404,
  );
  assert.equal(await call('/api/v1/maintenance', { key: env.TURNO_MAINTENANCE_KEY }), 200);
  assert.equal(
    await call('/api/v1/admin/reset', { key: 'mala', body: { email: 'nadie@example.test' } }),
    404,
  );
  assert.equal(
    await call('/api/v1/admin/reset', {
      key: env.TURNO_MAINTENANCE_KEY,
      body: { email: 'nadie@example.test' },
    }),
    404,
  );
  // Seis intentos ya usados desde esta IP; el límite es 30 cada 15 minutos.
  for (let i = 0; i < 24; i++) await call('/api/v1/maintenance', { key: 'adivinanza-' + i });
  assert.equal(await call('/api/v1/maintenance', { key: env.TURNO_MAINTENANCE_KEY }), 429);
  assert.equal(
    await call('/api/v1/maintenance', { key: env.TURNO_MAINTENANCE_KEY, ip: '192.0.2.71' }),
    200,
  );
  // Sin clave configurada, la ruta no existe aunque se envíe un Bearer vacío.
  const sinClave = await route(
    new Request('https://example.test/api/v1/maintenance', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' },
    }),
    repo,
    { TURNO_RATE_SALT: 'otro' },
    '192.0.2.72',
  );
  assert.equal(sinClave.status, 404);
});

test('el código de invitación debe coincidir completo', async () => {
  const repo = localRepository(mkdtempSync(tmpdir() + '/turno-test-'));
  const env = { TURNO_RATE_SALT: 'salt-invitacion', TURNO_INVITE: 'invitacion-secreta' };
  /** @param {unknown} invite @param {string} ip */
  const register = async (invite, ip) => {
    const result = await route(
      new Request('https://example.test/api/v1/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          email: 'invitado@example.test',
          password: 'una clave larga y de prueba',
          slug: 'invitado',
          name: 'Invitado',
          invite,
        }),
      }),
      repo,
      env,
      ip,
    );
    return result.status;
  };
  assert.equal(await register('invitacion-secret', '192.0.2.80'), 403);
  assert.equal(await register(['invitacion-secreta'], '192.0.2.81'), 403);
  assert.equal(await register(undefined, '192.0.2.82'), 403);
  assert.equal(await register('invitacion-secreta', '192.0.2.83'), 200);
});
