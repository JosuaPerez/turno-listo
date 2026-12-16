// Crea la barbería de muestra en el Worker desplegado (si no existe) y la llena con clientes
// de ejemplo. Después, el mantenimiento del Worker rellena la fila solo (TURNO_DEMO_SLUG en wrangler.toml).
// Necesita .data/cloudflare-secretos.json, creado por cloudflare-secrets.mjs.
// Uso: node --use-system-ca cloudflare-demo.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

const file = '.data/cloudflare-secretos.json';
/** @type {Record<string, string>} */
const secrets = JSON.parse(readFileSync(file, 'utf8'));
const base = secrets.TURNO_PUBLIC_ORIGIN;
secrets.DEMO_SLUG ??= 'barberia-demo';
secrets.DEMO_EMAIL ??= 'demo@turno-listo.test';
secrets.DEMO_PASSWORD ??= 'Demo-' + randomBytes(9).toString('base64url');
writeFileSync(file, JSON.stringify(secrets, null, 2));

/**
 * @param {string} path
 * @param {object} body
 * @returns {Promise<{ token?: string, error?: string }>}
 */
async function post(path, body) {
  const res = await fetch(base + '/api/v1' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  console.log(path, res.status, data.error || 'ok');
  return data;
}

const account = { email: secrets.DEMO_EMAIL, password: secrets.DEMO_PASSWORD, token: true };
const registered = await post('/auth/register', {
  ...account,
  slug: secrets.DEMO_SLUG,
  name: 'Barbería La Esquina',
  invite: secrets.TURNO_INVITE,
});
if (!registered.token && !(await post('/auth/login', account)).token)
  throw Error('No se pudo entrar a la cuenta de muestra.');

const clients = [
  ['Juan Pérez', '8095550101', 'Degradado bajo'],
  ['Luis Gómez', '8095550102', ''],
  ['Carlos Díaz', '8095550103', 'Solo arreglar la barba'],
  ['Miguel Santos', '8095550104', ''],
];
for (const [name, phone, note] of clients)
  await post(`/b/${secrets.DEMO_SLUG}/fila`, {
    action: 'join',
    name,
    phone,
    note,
    serviceId: 'corte',
    consent: true,
  });
console.log('Clientes: ' + base + '/b/' + secrets.DEMO_SLUG);
console.log('Barbero:  ' + base + '/barbero (correo y contraseña en ' + file + ')');
