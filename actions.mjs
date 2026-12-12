// Cada acción recibe una copia del estado (s), el cuerpo de la solicitud y el contexto:
//   { admin, token, revision, resultToken }
// Si algo no es válido devuelve una respuesta de error y el estado se descarta. Si todo va bien
// modifica s (y ctx.resultToken cuando cambia el token del cliente) y no devuelve nada.
import { reception } from './stats.mjs';
import { nextFor, record } from './estimates.mjs';
import { clean, fail, ticket } from './http.mjs';
import {
  phoneNumber,
  noteText,
  activeTickets,
  allTickets,
  queueEvent,
  choice,
  callNext,
  resolveNoShow,
  redact,
} from './queue.mjs';
import { updateSettings } from './settings.mjs';

/** @typedef {(s: import('./types.js').Shop, input: import('./types.js').ActionInput, ctx: import('./types.js').ActionContext) => Response | void} Action */
const changedQueue = () => fail('La fila cambió. Intenta de nuevo.', 409);
const notWaiting = () => fail('Ese turno ya no está en espera.', 409);

/**
 * @param {import('./types.js').Shop} s
 * @param {import('./types.js').ActionInput} input
 * @param {import('./types.js').ActionContext} ctx
 * @returns {Response | void}
 */
function join(s, input, ctx) {
  const name = clean(input.name, 60),
    phone = phoneNumber(input.phone);
  const service = s.services.find((v) => v.id === input.serviceId);
  const minutes = service?.minutes;
  const chairId = choice(s, input.chairId);
  if (chairId === undefined) return fail('Selecciona un barbero.');
  // El barbero puede anotar sin WhatsApp; el cliente siempre lo necesita.
  if (
    [...name].length < 2 ||
    name.length > 60 ||
    !minutes ||
    ((!ctx.admin || input.phone) && !phone)
  )
    return fail('Revisa el nombre, el WhatsApp y el servicio.');
  if (!ctx.admin && (!reception(s) || input.consent !== true))
    return fail('La fila está cerrada o falta aceptar el aviso.', 409);
  if (s.queue.length >= 30) return fail('La fila está llena por ahora.', 409);
  if (phone && allTickets(s).some((t) => t.phone === phone))
    return fail('Ese WhatsApp ya tiene un turno activo.', 409);
  ctx.resultToken = ticket();
  const firstVisit = input.firstVisit === true,
    extra = firstVisit ? s.firstVisitExtra : 0;
  s.queue.push({
    id: crypto.randomUUID(),
    token: ctx.resultToken,
    name,
    phone,
    minutes: minutes + extra,
    firstVisit,
    extra,
    note: noteText(input.note, 120),
    chairId,
    serviceId: service.id,
    joined: Date.now(),
  });
}

/**
 * @param {import('./types.js').Shop} s
 * @param {import('./types.js').ActionInput} input
 * @param {import('./types.js').ActionContext} ctx
 * @returns {Response | void}
 */
function reassign(s, input, ctx) {
  if (input.revision !== ctx.revision) return changedQueue();
  const t = s.queue.find((t) =>
    ctx.admin ? t.id === input.id : ctx.token && t.token === ctx.token,
  );
  if (!t) return notWaiting();
  const chairId = choice(s, input.chairId);
  if (chairId === undefined) return fail('Selecciona un barbero.');
  t.chairId = chairId;
  queueEvent(s, 'reassign', chairId);
}

/**
 * @param {import('./types.js').Shop} s
 * @param {import('./types.js').ActionInput} input
 * @param {import('./types.js').ActionContext} ctx
 * @returns {Response | void}
 */
function leave(s, input, ctx) {
  const t = ctx.token && s.queue.find((v) => v.token === ctx.token);
  if (!t) return notWaiting();
  record(s, t, t.chairId, 'left');
  s.queue = s.queue.filter((v) => v.token !== ctx.token);
  ctx.resultToken = '';
}

// El cliente avisa que va en camino. No cambia su lugar; el barbero solo lo ve.
/**
 * @param {import('./types.js').Shop} s
 * @param {import('./types.js').ActionInput} input
 * @param {import('./types.js').ActionContext} ctx
 * @returns {Response | void}
 */
function onWay(s, input, ctx) {
  const t =
    ctx.token &&
    (s.queue.find((v) => v.token === ctx.token) ||
      activeTickets(s).find((v) => v.token === ctx.token));
  if (!t) return notWaiting();
  // Si el corte empezó mientras tocaba el botón, ya llegó: no hay nada que avisar ni error que
  // mostrar. La respuesta trae su turno «en el sillón» y el botón desaparece.
  if (t.started) return;
  t.onWay ??= Date.now();
}

// Borra los datos del cliente aunque ya lo estén atendiendo.
/**
 * @param {import('./types.js').Shop} s
 * @param {import('./types.js').ActionInput} input
 * @param {import('./types.js').ActionContext} ctx
 * @returns {Response | void}
 */
function erase(s, input, ctx) {
  if (!ctx.token) return fail('Abre el turno desde el equipo donde te anotaste.', 403);
  const t = activeTickets(s).find((v) => v.token === ctx.token);
  if (t) redact(t);
  const waiting = s.queue.find((v) => v.token === ctx.token);
  if (waiting) record(s, waiting, waiting.chairId, 'left');
  s.queue = s.queue.filter((v) => v.token !== ctx.token);
  ctx.resultToken = '';
}

/**
 * @param {import('./types.js').Shop} s
 * @param {import('./types.js').ActionInput} input
 * @returns {Response | void}
 */
function pauseOrResume(s, input) {
  const chair = s.chairs.find((c) => c.id === input.chairId);
  if (!chair || s.active[chair.id]) return fail('El sillón no está libre.', 409);
  const kind = input.action === 'pause' ? 'pause' : 'resume';
  if (kind === 'pause') {
    if (![5, 10, 15].includes(input.minutes)) return fail('Elige una pausa de 5, 10 o 15 minutos.');
    chair.pausedUntil = Date.now() + input.minutes * 60000;
  } else delete chair.pausedUntil;
  queueEvent(s, kind, chair.id);
}

/**
 * @param {import('./types.js').Shop} s
 * @param {import('./types.js').ActionInput} input
 * @param {import('./types.js').ActionContext} ctx
 * @returns {Response | void}
 */
function reorder(s, input, ctx) {
  if (input.revision !== ctx.revision) return changedQueue();
  const from = s.queue.findIndex((t) => t.id === input.id);
  if (from < 0) return notWaiting();
  const destination = /** @type {Record<string, number | undefined>} */ ({
    up: from - 1,
    down: from + 1,
    first: 0,
  })[input.direction];
  if (
    destination === undefined ||
    !Number.isInteger(destination) ||
    destination === from ||
    destination < 0 ||
    destination >= s.queue.length
  )
    return fail('No se puede mover el turno en esa dirección.');
  const [moved] = s.queue.splice(from, 1);
  s.queue.splice(destination, 0, moved);
  queueEvent(s, 'reorder', moved.chairId);
}

/**
 * @param {import('./types.js').Shop} s
 * @param {import('./types.js').ActionInput} input
 * @returns {Response | void}
 */
function next(s, input) {
  const chair = s.chairs.find((c) => c.id === input.chairId);
  const t = chair && nextFor(s, chair);
  if (!t || s.active[chair.id]) return fail('El sillón está ocupado o no hay turnos.', 409);
  callNext(s, chair, t);
}

/**
 * @param {import('./types.js').Shop} s
 * @param {import('./types.js').ActionInput} input
 * @returns {Response | void}
 */
function start(s, input) {
  const t = s.active[input.chairId];
  if (!t || t.id !== input.id || t.started) return fail('El turno cambió.', 409);
  if (s.autoSkip && t.deadline <= Date.now())
    return fail('Ya venció el tiempo para este turno.', 409);
  t.started = Date.now();
}

/**
 * @param {import('./types.js').Shop} s
 * @param {import('./types.js').ActionInput} input
 * @returns {Response | void}
 */
function noShow(s, input) {
  const t = s.active[input.chairId];
  if (!t || t.id !== input.id || t.started || !['back', 'remove'].includes(input.disposition))
    return fail('El turno cambió.', 409);
  resolveNoShow(s, input.chairId, t, input.disposition);
}

// finish-next termina el corte y llama al siguiente del mismo sillón en una sola revisión.
/**
 * @param {import('./types.js').Shop} s
 * @param {import('./types.js').ActionInput} input
 * @returns {Response | void}
 */
function finish(s, input) {
  const t = s.active[input.chairId];
  if (!t || t.id !== input.id || !t.started)
    return fail('El turno cambió. Actualiza la agenda.', 409);
  const now = Date.now();
  record(s, t, input.chairId, 'served', now);
  delete s.active[input.chairId];
  const chair = s.chairs.find((c) => c.id === input.chairId);
  const following = input.action === 'finish-next' && chair && nextFor(s, chair);
  if (following) callNext(s, chair, following, now);
}

/**
 * @param {import('./types.js').Shop} s
 * @param {import('./types.js').ActionInput} input
 * @returns {Response | void}
 */
function remove(s, input) {
  if (!s.queue.some((t) => t.id === input.id)) return notWaiting();
  s.queue = s.queue.filter((t) => t.id !== input.id);
}

/**
 * @param {import('./types.js').Shop} s
 * @param {import('./types.js').ActionInput} input
 * @returns {Response | void}
 */
function noticeDone(s, input) {
  const n = s.notices.find((n) => n.id === input.id);
  if (n) n.status = 'sent';
}

/** @type {Record<string, Action>} */
const publicActions = { join, reassign, leave, erase, 'on-way': onWay };
/** @type {Record<string, Action>} */
const adminActions = {
  add: join,
  reassign,
  'qr-shared': (s) => {
    s.qrShared = true;
  },
  toggle: (s) => {
    s.open = !s.open;
  },
  pause: pauseOrResume,
  resume: pauseOrResume,
  reorder,
  next,
  start,
  'no-show': noShow,
  finish,
  'finish-next': finish,
  remove,
  'notice-done': noticeDone,
  settings: (s, input) => updateSettings(s, input),
};

/**
 * @param {import('./types.js').Shop} s
 * @param {import('./types.js').ActionInput} input
 * @param {import('./types.js').ActionContext} ctx
 * @returns {Response | void}
 */
export function runAction(s, input, ctx) {
  const actions = ctx.admin ? adminActions : publicActions;
  const action =
    typeof input.action === 'string' && Object.hasOwn(actions, input.action)
      ? actions[input.action]
      : null;
  if (!action) return fail('Acción desconocida.');
  return action(s, input, ctx);
}
