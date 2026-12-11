// Validación y guardado de Ajustes. Devuelve una respuesta de error o undefined si aplicó los cambios.
import { validHours } from './stats.mjs';
import { clean, fail } from './http.mjs';
import { phoneNumber, noteText, activeTickets } from './queue.mjs';

const paymentTypes = ['efectivo', 'tarjeta', 'transferencia'];
const mapHosts = ['maps.google.com', 'maps.app.goo.gl', 'waze.com', 'www.waze.com', 'ul.waze.com'];

/**
 * @param {unknown} value
 * @returns {string | null}
 */
export function validatedMap(value) {
  if (value === '') return '';
  if (typeof value !== 'string' || value.length > 2048 || !/^https:\/\//i.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.port) return null;
    if (mapHosts.includes(url.hostname)) return url.href;
    if (
      ['google.com', 'www.google.com', 'goo.gl'].includes(url.hostname) &&
      /^\/maps(?:\/|$)/.test(url.pathname)
    )
      return url.href;
  } catch {}
  return null;
}

// Los servicios y sillones conservan su id si ya existían, para no romper turnos ni historial.
/**
 * @param {import('./types.js').Shop} s
 * @param {unknown} input
 * @returns {import('./types.js').Service[]}
 */
function readServices(s, input) {
  if (!Array.isArray(input)) return [];
  return input.map((v) => ({
    id: s.services.some((a) => a.id === v?.id) ? v.id : crypto.randomUUID(),
    name: clean(v?.name, 45),
    minutes: Number(v?.minutes),
    price: v?.price === '' || v?.price == null ? null : Number(v.price),
  }));
}
/**
 * @param {import('./types.js').Shop} s
 * @param {unknown} input
 * @returns {import('./types.js').Chair[]}
 */
function readChairs(s, input) {
  if (!Array.isArray(input)) return [];
  return input.map((v) => {
    const existing = s.chairs.find((c) => c.id === v?.id);
    return {
      id: existing ? v.id : crypto.randomUUID(),
      name: clean(v?.name, 35),
      specialty: v?.specialty === undefined ? existing?.specialty : clean(v.specialty, 60),
      pausedUntil: existing?.pausedUntil,
    };
  });
}
/** @type {(price: number | null | undefined) => boolean} */
const validPrice = (price) =>
  price === null ||
  (typeof price === 'number' && Number.isFinite(price) && price >= 0 && price <= 100000);
/** @type {(services: import('./types.js').Service[]) => boolean} */
const validServices = (services) =>
  services.length >= 1 &&
  services.length <= 12 &&
  new Set(services.map((v) => v.id)).size === services.length &&
  services.every(
    (v) =>
      v.name &&
      v.name.length <= 45 &&
      Number.isInteger(v.minutes) &&
      v.minutes >= 5 &&
      v.minutes <= 180 &&
      validPrice(v.price),
  );
/** @type {(chairs: import('./types.js').Chair[]) => boolean} */
const validChairs = (chairs) =>
  chairs.length >= 1 &&
  chairs.length <= 8 &&
  new Set(chairs.map((v) => v.id)).size === chairs.length &&
  chairs.every((c) => c.name && c.name.length <= 35 && (c.specialty?.length || 0) <= 60);

/**
 * @param {import('./types.js').Shop} s
 * @param {import('./types.js').ActionInput} input
 * @returns {Response | void}
 */
export function updateSettings(s, input) {
  const phone = phoneNumber(input.phone);
  if (input.phone && !phone) return fail('Escribe un WhatsApp dominicano válido.');
  const services = readServices(s, input.services);
  const chairs = readChairs(s, input.chairs);
  if (!validServices(services)) return fail('Revisa el catálogo.');
  if (!validChairs(chairs) || !['shared', 'individual'].includes(input.mode))
    return fail('Revisa los sillones y el tipo de fila.');
  const removesSomething =
    input.mode !== s.mode ||
    s.chairs.some((v) => !chairs.some((c) => c.id === v.id)) ||
    s.services.some((v) => !services.some((c) => c.id === v.id));
  if ((s.queue.length || activeTickets(s).length) && removesSomething)
    return fail(
      'Vacía la fila antes de quitar servicios, sillones o cambiar el tipo de fila.',
      409,
    );
  const noShowMinutes = Number(input.noShowMinutes);
  if (!Number.isInteger(noShowMinutes) || noShowMinutes < 1 || noShowMinutes > 30)
    return fail('La espera para presentarse debe ser de 1 a 30 minutos.');
  const hours = validHours(input.hours),
    name = clean(input.name, 60);
  if (!hours || !name || name.length > 60)
    return fail('Revisa el nombre y el horario de la barbería.');
  const extra =
    input.firstVisitExtra === undefined ? s.firstVisitExtra : Number(input.firstVisitExtra);
  if (!Number.isInteger(extra) || extra < 0 || extra > 15)
    return fail('El tiempo extra debe ser de 0 a 15 minutos.');
  s.firstVisitExtra = extra;
  if (input.firstVisitMessage !== undefined)
    s.firstVisitMessage = noteText(input.firstVisitMessage, 100);
  if (input.mapsUrl !== undefined) {
    const map = validatedMap(
      typeof input.mapsUrl === 'string' ? input.mapsUrl.trim() : input.mapsUrl,
    );
    if (map === null) return fail('Usa un enlace HTTPS de Google Maps o Waze.');
    s.mapsUrl = map;
  }
  if (input.address !== undefined) s.address = noteText(input.address, 120);
  if (input.payments !== undefined) {
    if (!Array.isArray(input.payments) || input.payments.some((p) => !paymentTypes.includes(p)))
      return fail('Revisa los medios de pago.');
    s.payments = paymentTypes.filter((p) => input.payments.includes(p));
  }
  s.name = name;
  s.phone = phone;
  s.services = services;
  s.chairs = chairs;
  s.mode = input.mode;
  s.hours = hours;
  s.noShowMinutes = noShowMinutes;
  s.autoSkip = input.autoSkip === true;
  if (input.onboarded === true) s.onboarded = true;
}
