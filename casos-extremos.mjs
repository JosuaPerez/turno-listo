// Herramienta local: abre la app llena de datos extremos, con un selector abajo para cambiar de caso.
//   node casos-extremos.mjs   →   http://localhost:8790
// Usa una base temporal que se borra al cerrar. No entra en el Worker ni toca .data.
// Cada valor extremo es creíble o es el máximo que acepta settings.mjs / actions.mjs.
import { createServer, request } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { localRepository } from './local-db.mjs';
import { newShop } from './shop.mjs';
import { digest } from './auth.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const now = Date.now(),
  minute = 60000;
const token = () => (randomUUID() + randomUUID()).replaceAll('-', '');
/** @param {Record<string, unknown>} fields @returns {any} */
const turn = (fields) => ({
  id: randomUUID(),
  token: token(),
  phone: '',
  minutes: 30,
  firstVisit: false,
  extra: 0,
  note: '',
  chairId: null,
  serviceId: 'corte',
  joined: now - 20 * minute,
  ...fields,
});
/** @param {Record<string, unknown>} fields @returns {any} */
const served = (fields) => ({
  chairId: 'principal',
  firstVisit: false,
  serviceId: 'corte',
  serviceName: 'Corte',
  price: null,
  outcome: 'served',
  at: now - minute,
  waitMinutes: 12,
  started: now - 31 * minute,
  minutes: 30,
  onWay: false,
  ...fields,
});

function demo() {
  const s = newShop('caso-demo', 'Barbería La Esquina');
  s.phone = '18095550199';
  s.address = 'Av. Duarte 45, Santo Domingo';
  s.payments = ['efectivo', 'tarjeta'];
  s.services.forEach((v, i) => (v.price = [500, 700, 200][i]));
  s.chairs.push({ id: 'dos', name: 'Yefri', specialty: 'Degradados' });
  s.active.principal = turn({ name: 'Juan Pérez', started: now - 8 * minute, deadline: now });
  s.queue = ['Luis Gómez', 'Carlos Díaz', 'Miguel Santos'].map((name) => turn({ name }));
  s.history = [0, 1, 2, 3].map(() => served({ price: 500 }));
  return s;
}

const names = [
  'María de los Ángeles Encarnación de la Cruz y Fernández-Báez',
  'Jo',
  'maximilianorodriguezdelossantos@barberclub.example.com',
  'Đặng Thị Ngọc Hân',
  '👨🏽‍🦱 El Flaco 🔥',
  'نور الهدى عبد الرحمن',
  'José',
  'José',
];
const longNote =
  'Degradado bajo a los lados, arriba no tocar mucho, la barba cuadrada y las cejas; vengo con mi hijo y él también quiere.';
function worst() {
  const s = newShop(
    'barberia-y-peluqueria-hermanos-rodriguez-encarna',
    'Barbería & Peluquería Hermanos Rodríguez-Encarnación del Sur',
  );
  s.phone = '18095550198';
  s.address =
    'Autopista San Isidro km 9½, Plaza Comercial Coral Mall, 2do nivel, local 214-B, frente a la farmacia, Sto. Dgo. Este';
  s.mapsUrl = 'https://maps.app.goo.gl/ejemplo';
  s.payments = ['efectivo', 'tarjeta', 'transferencia'];
  s.firstVisitMessage =
    '15% de descuento en tu primer corte más una cerveza fría o un café por la casa, válido de lunes a jueves';
  s.noShowMinutes = 30;
  s.hours.enabled = true;
  s.hours.days = [0, 1, 2, 3, 4, 5, 6];
  s.hours.from = '00:00';
  s.hours.to = '23:59';
  s.services = [
    ['corte', 'Corte', 5, 0],
    ['s1', 'Corte, barba, cejas, tinte y mascarilla negra', 180, 100000],
    ['s2', 'Alisado permanente con keratina brasileña XXL', 175, 12500.5],
    ['s3', 'Tinte', 45, null],
    ['s4', 'Corte de niño (menores de 12 años)', 25, 350],
    ['s5', 'Perfilado', 10, 150],
    ['s6', 'Afeitado clásico con toalla caliente', 40, 899.99],
    ['s7', 'Trenzas pegadas (cabeza completa)', 180, 3500],
    ['s8', 'Limpieza facial', 30, 1200],
    ['s9', 'Diseño', 15, 200],
    ['s10', 'Paquete de novio con dos acompañantes', 180, 15000],
    ['s11', 'Cejas', 10, 150],
  ].map(([id, name, minutes, price]) => /** @type {any} */ ({ id, name, minutes, price }));
  s.chairs = [
    [
      'principal',
      'Maximiliano Encarnación de los Sant',
      'Degradados, diseños con navaja, trenzas y color para eventos',
    ],
    ['c2', 'Jo', ''],
    ['c3', 'Yefri «El Internacional» Rodríguez', 'Barbas'],
    ['c4', 'Christopher Montgomery III', ''],
    ['c5', 'Wilkin', 'Niños'],
    ['c6', 'Rafelito', ''],
    ['c7', 'Ángel', ''],
    ['c8', 'Silla de la esquina del fondo', ''],
  ].map(([id, name, specialty]) => ({ id, name, specialty }));
  s.chairs[4].pausedUntil = now + 15 * minute;
  s.active = {
    // Olvidaron cerrar el corte: lleva más de 5 horas.
    principal: turn({
      name: names[0],
      note: longNote,
      firstVisit: true,
      serviceId: 's1',
      minutes: 195,
      started: now - 317 * minute,
      deadline: now,
      phone: '18095550111',
    }),
    c2: turn({
      name: names[2],
      note: longNote,
      firstVisit: true,
      onWay: now,
      serviceId: 's2',
      minutes: 190,
      deadline: now + 29 * minute,
      phone: '18095550112',
    }),
    c3: turn({ name: '', started: now - 3 * minute, deadline: now }),
    c4: turn({ name: 'Ana', deadline: now - 10 * minute }),
  };
  s.queue = Array.from({ length: 30 }, (_, i) =>
    turn({
      name: names[i % names.length],
      note: i % 3 === 0 ? longNote : i === 1 ? 'Rapidito' : '',
      firstVisit: i % 4 === 0,
      onWay: i % 5 === 0 ? now : undefined,
      chairId: [null, 'principal', 'c3', 'c8'][i % 4],
      serviceId: ['s1', 'corte', 's2'][i % 3],
      minutes: [195, 5, 175][i % 3],
      phone: '1809555' + String(1000 + i),
    }),
  );
  s.notices = [names[0], names[2], 'Jo'].map(
    (name, i) =>
      /** @type {any} */ ({
        id: randomUUID(),
        ticketId: randomUUID(),
        kind: i ? 'soon' : 'called',
        name,
        phone: '1809555' + (2000 + i),
        barber: s.chairs[0].name,
        status: 'manual',
        created: now,
        attempts: 0,
      }),
  );
  // Un mes fuerte pero creíble: 8 barberos con 12 clientes al día, precios normales.
  const usual = [350, 500, 700, 900, 1200, 899.99, 3500];
  s.history = Array.from({ length: 2880 }, (_, i) =>
    served({
      chairId: s.chairs[i % 8].id,
      serviceId: s.services[i % 12].id,
      price: usual[i % 7],
      minutes: s.services[i % 12].minutes,
      waitMinutes: 96,
      outcome: i % 9 === 0 ? 'no-show' : i % 11 === 0 ? 'left' : 'served',
      onWay: i % 2 === 0,
      firstVisit: i % 5 === 0,
      at: now - minute - Math.floor(i / 96) * 86400000,
      started: now - 31 * minute - Math.floor(i / 96) * 86400000,
    }),
  ).reverse();
  return s;
}

function empty() {
  const s = newShop('caso-vacio', 'J');
  s.mode = 'individual';
  return s;
}

function one() {
  const s = newShop('caso-uno', 'Barbería Uno');
  s.services = [{ id: 'corte', name: 'Corte', minutes: 60, price: 1 }];
  s.queue = [turn({ name: 'Ana', minutes: 60, onWay: now })];
  s.history = [served({ price: 1, minutes: 1, waitMinutes: 1, onWay: true, firstVisit: true })];
  return s;
}

const shops = { demo: demo(), peor: worst(), vacio: empty(), uno: one() };
const labels = { demo: 'Demo', peor: 'Peor caso', vacio: 'Vacío', uno: 'Uno' };
const views = { panel: 'Panel', cliente: 'Cliente', turno: 'Mi turno', toca: 'Le toca' };

// Un nombre fijo por puerto: si se cerró a la fuerza, el próximo arranque borra lo anterior.
const port = Number(process.env.PORT ?? 8790),
  dir = process.env.TURNO_CASOS_DIR || join(tmpdir(), 'turno-casos-' + port);
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir);
const repo = localRepository(dir);
/** @type {Record<string, string>} */
const sessions = {};
for (const [id, shop] of Object.entries(shops)) {
  sessions[id] = token();
  await repo.createAccount(
    { slug: shop.slug, email: id + '@example.test', hash: 'sin-clave' },
    shop,
  );
  await repo.createSession(await digest(sessions[id]), shop.slug, now + 86400000, 'sin-clave');
}
const app = spawn(process.execPath, ['server.mjs'], {
  cwd: root,
  env: { ...process.env, PORT: '0', TURNO_HOST: '127.0.0.1', TURNO_DATA: dir, WA_ACCESS_TOKEN: '' },
  stdio: ['ignore', 'pipe', 'inherit'],
});
const [line] = await once(app.stdout, 'data');
const appPort = Number(line.toString().match(/localhost:(\d+)/)?.[1]);

/** @param {string} id @param {string} view */
function target(id, view) {
  const shop = shops[/** @type {keyof typeof shops} */ (id)];
  if (view === 'panel') return '/barbero';
  const own =
    view === 'turno'
      ? shop.queue.at(-1)
      : view === 'toca'
        ? Object.values(shop.active).find((t) => !t.started)
        : null;
  return '/b/' + shop.slug + (own ? '?t=' + own.token : '');
}
const css = `#casos{position:fixed;z-index:99;left:50%;bottom:150px;transform:translateX(-50%);display:grid;gap:4px;padding:4px;border-radius:12px;background:#d5d8de;font:12px/1 system-ui;opacity:.92}
#casos div{display:flex;gap:2px}#casos a{padding:7px 9px;border-radius:8px;color:#222;text-decoration:none;white-space:nowrap}#casos a[aria-current]{background:#fff;font-weight:600}
@media print{#casos{display:none!important}}`;
const js = `const at=(document.cookie.match(/casos=([a-z]+)\\.([a-z]+)/)||[]).slice(1);
const nav=document.createElement('nav');nav.id='casos';nav.setAttribute('aria-label','Datos de prueba');
for(const [k,all] of [[0,${JSON.stringify(labels)}],[1,${JSON.stringify(views)}]]){const row=document.createElement('div');
for(const [id,label] of Object.entries(all)){const a=document.createElement('a');a.textContent=label;a.href='/__casos/'+(k?at[0]+'/'+id:id+'/'+at[1]);
if(at[k]===id)a.setAttribute('aria-current','true');a.onclick=()=>{localStorage.clear();sessionStorage.clear();};row.append(a);}nav.append(row);}
document.body.append(nav);`;

const server = createServer((req, res) => {
  const path = new URL(/** @type {string} */ (req.url), 'http://localhost').pathname;
  const pick = path.match(/^\/__casos\/([a-z]+)\/([a-z]+)$/);
  if (path === '/' || (pick && Object.hasOwn(shops, pick[1]) && Object.hasOwn(views, pick[2]))) {
    const [id, view] = pick ? pick.slice(1) : ['demo', 'panel'];
    res.writeHead(302, {
      Location: target(id, view),
      'Set-Cookie': [
        'turno_session=' + sessions[id] + '; HttpOnly; SameSite=Strict; Path=/',
        'casos=' + id + '.' + view + '; Path=/',
      ],
    });
    return res.end();
  }
  if (path === '/__casos.css' || path === '/__casos.js') {
    res.writeHead(200, { 'Content-Type': path.endsWith('css') ? 'text/css' : 'text/javascript' });
    return res.end(path.endsWith('css') ? css : js);
  }
  // Sin service worker: guardaría una copia vieja entre un caso y otro.
  if (path === '/sw.js') return res.writeHead(404).end();
  const up = request(
    { host: '127.0.0.1', port: appPort, path: req.url, method: req.method, headers: req.headers },
    async (reply) => {
      const chunks = [];
      for await (const chunk of reply) chunks.push(chunk);
      let body = Buffer.concat(chunks);
      const headers = { ...reply.headers };
      delete headers['transfer-encoding'];
      if (String(headers['content-type']).startsWith('text/html'))
        body = Buffer.from(
          body
            .toString()
            .replace(
              '</head>',
              '<link rel="stylesheet" href="/__casos.css"><script type="module" src="/__casos.js"></script></head>',
            ),
        );
      headers['content-length'] = String(body.length);
      res.writeHead(reply.statusCode ?? 502, headers).end(body);
    },
  );
  up.on('error', () => res.writeHead(502).end());
  req.pipe(up);
}).listen(port, '127.0.0.1', () =>
  console.log(
    'Casos extremos en http://localhost:' +
      /** @type {import('node:net').AddressInfo} */ (server.address()).port,
  ),
);
function close() {
  app.kill();
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {}
  process.exit();
}
process.on('SIGINT', close);
process.on('SIGTERM', close);
