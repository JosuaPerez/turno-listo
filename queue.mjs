// Reglas de la fila compartidas por las acciones, las vistas y el mantenimiento.
import { reception } from './stats.mjs';
import {
  firstChair,
  chairAccepts,
  nextFor,
  estimatedMinutes,
  predict,
  record,
} from './estimates.mjs';
import { enqueueNotice } from './notifications.mjs';
import { clean } from './http.mjs';

const dayMs = 86400000;

/**
 * @param {unknown} value
 * @returns {string}
 */
export function phoneNumber(value) {
  const digits = clean(value, 24).replace(/\D/g, '');
  const number = digits.length === 10 ? '1' + digits : digits;
  return /^1(?:809|829|849)\d{7}$/.test(number) ? number : '';
}
/** @type {(value: unknown, limit: number) => string} */
export const noteText = (value, limit) =>
  typeof value === 'string'
    ? value
        // Reemplaza caracteres de control a propósito.
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
        .trim()
        .slice(0, limit)
    : '';
/** @type {(s: import('./types.js').Shop) => import('./types.js').Ticket[]} */
export const activeTickets = (s) => Object.values(s.active);
/** @type {(s: import('./types.js').Shop) => import('./types.js').Ticket[]} */
export const allTickets = (s) => [...s.queue, ...activeTickets(s)];
/**
 * @overload
 * @param {import('./types.js').Shop} s
 * @returns {import('./types.js').Shop}
 */
/**
 * @overload
 * @param {import('./types.js').Shop | null} s
 * @returns {import('./types.js').Shop | null}
 */
/**
 * Pasa el formato anterior a varios sillones (`current`) al formato actual (`active`).
 * @param {import('./types.js').Shop | null} s
 */
export function normalize(s) {
  if (!s) return null;
  if (s.current) {
    s.active[firstChair.id] ??= /** @type {import('./types.js').ActiveTicket} */ (s.current);
    s.current = null;
  }
  return s;
}
/** @param {import('./types.js').Shop} s */
export function refreshNotices(s) {
  if (!reception(s) || !activeTickets(s).length) return;
  for (const t of s.queue) {
    const eligible = s.chairs.filter((chair) => chairAccepts(s, t, chair));
    if (eligible.some((chair) => !s.active[chair.id] && nextFor(s, chair) === t)) continue;
    if (
      !eligible.some((chair) => s.active[chair.id]) ||
      t.soonNotified ||
      !t.phone ||
      predict(s, t) > 15
    )
      continue;
    enqueueNotice(
      s,
      t,
      'soon',
      Date.now(),
      s.chairs.find((c) => c.id === t.chairId)?.name || 'el primero disponible',
    );
    t.soonNotified = true;
  }
}
// Quita los avisos de turnos que ya no existen o que no tienen teléfono.
/** @param {import('./types.js').Shop} s */
export function pruneNotices(s) {
  s.notices = s.notices.filter((n) =>
    allTickets(s).some((t) => t.phone && n.id.startsWith(t.id + ':')),
  );
}
/**
 * @param {import('./types.js').Shop} s
 * @param {import('./types.js').QueueEvent['outcome']} outcome
 * @param {string | null | undefined} chairId
 */
export function queueEvent(s, outcome, chairId) {
  s.events = [...(s.events || []), { outcome, chairId, at: Date.now() }].slice(-300);
}
// Devuelve el sillón pedido, null para "el primero disponible" o undefined si no es válido.
/**
 * @param {import('./types.js').Shop} s
 * @param {unknown} id
 * @returns {string | null | undefined}
 */
export function choice(s, id) {
  if (id == null || id === '' || id === 'any')
    return s.chairs.length === 1 && s.mode === 'individual'
      ? s.chairs[0].id
      : s.mode === 'shared'
        ? null
        : undefined;
  return typeof id === 'string' && s.chairs.some((c) => c.id === id) ? id : undefined;
}
/**
 * @param {import('./types.js').Shop} s
 * @param {import('./types.js').Chair} chair
 * @param {import('./types.js').Ticket} t
 * @param {number} [now]
 */
export function callNext(s, chair, t, now = Date.now()) {
  s.queue = s.queue.filter((v) => v.id !== t.id);
  s.active[chair.id] = {
    ...t,
    minutes: estimatedMinutes(s, t, chair.id),
    calledAt: now,
    deadline: now + s.noShowMinutes * 60000,
  };
  s.notices = s.notices.filter((n) => n.id !== t.id + ':soon' || n.status === 'sent');
  enqueueNotice(s, t, 'called', now, chair.name);
}
/**
 * @param {import('./types.js').Shop} s
 * @param {string} chairId
 * @param {import('./types.js').Ticket} t
 * @param {'back' | 'remove'} action
 */
export function resolveNoShow(s, chairId, t, action) {
  const entry = record(s, t, chairId, 'no-show');
  delete s.active[chairId];
  s.notices = s.notices.filter((n) => n.id !== t.id + ':called');
  if (action === 'back') {
    // Se presentó tarde: el resumen no debe contarlo como «avisó y no llegó».
    entry.back = true;
    // Vuelve a la fila como un turno nuevo: su aviso de «voy en camino» ya no vale.
    const { calledAt, deadline, started, onWay, ...waiting } = t;
    s.queue.push(waiting);
  }
}
/** @param {import('./types.js').Ticket} t */
export function redact(t) {
  t.name = '';
  t.phone = '';
  t.token = '';
  delete t.note;
  delete t.firstVisit;
}
/**
 * @param {import('./types.js').Shop} s
 * @param {number} now
 * @returns {boolean}
 */
export function expirePersonal(s, now) {
  const old = s.queue.length;
  s.queue = s.queue.filter((t) => t.joined > now - dayMs);
  let changed = old !== s.queue.length;
  for (const [chairId, t] of Object.entries(s.active)) {
    if ((t.joined || 0) > now - dayMs) continue;
    if (!t.started) {
      delete s.active[chairId];
      changed = true;
      continue;
    }
    if (t.name || t.phone || t.token || t.note || t.firstVisit) {
      redact(t);
      changed = true;
    }
  }
  const count = s.notices.length;
  s.notices = s.notices.filter(
    (n) =>
      n.created > now - dayMs && allTickets(s).some((t) => t.phone && n.id.startsWith(t.id + ':')),
  );
  return changed || count !== s.notices.length;
}
