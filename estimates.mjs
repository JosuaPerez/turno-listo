/** @type {import('./types.js').Chair} */
export const firstChair = { id: 'principal', name: 'Sillón 1' };
/**
 * @param {import('./types.js').Shop} s
 * @param {Pick<import('./types.js').Ticket, 'chairId'>} t
 * @param {import('./types.js').Chair} chair
 */
export function chairAccepts(s, t, chair) {
  return !t.chairId || t.chairId === chair.id;
}
/**
 * @param {import('./types.js').Chair} chair
 * @param {number} [now]
 */
export function pauseRemaining(chair, now = Date.now()) {
  return Math.max(0, (chair.pausedUntil || 0) - now);
}
/**
 * @param {import('./types.js').Shop} s
 * @param {import('./types.js').Chair} chair
 * @returns {import('./types.js').Ticket | undefined}
 */
export function nextFor(s, chair) {
  if (pauseRemaining(chair)) return undefined;
  return s.queue.find((t) => chairAccepts(s, t, chair));
}
/**
 * @param {import('./types.js').Shop} s
 * @param {string} serviceId
 * @param {string} chairId
 * @param {number} fallback
 */
export function serviceMinutes(s, serviceId, chairId, fallback) {
  const last = s.history
    .filter(
      (h) =>
        h.serviceId === serviceId &&
        h.chairId === chairId &&
        h.outcome === 'served' &&
        !h.firstVisit &&
        h.minutes > 0 &&
        // Menos de un cuarto de lo configurado es un toque por error o de prueba, no un corte:
        // tres así dejaban la espera en cero con gente en la fila.
        h.minutes >= fallback / 4,
    )
    .slice(-12);
  return last.length < 3
    ? fallback
    : Math.max(1, Math.round(last.reduce((sum, h) => sum + h.minutes, 0) / last.length));
}
/**
 * @param {import('./types.js').Shop} s
 * @param {import('./types.js').Ticket} t
 * @param {string} chairId
 */
export function estimatedMinutes(s, t, chairId) {
  const extra = t.extra || 0;
  return serviceMinutes(s, t.serviceId, chairId, t.minutes - extra) + extra;
}
/**
 * @param {number} minutes
 * @returns {[number, number]}
 */
export function range(minutes) {
  if (minutes <= 0) return [0, 0];
  const start = Math.floor(minutes / 5) * 5;
  return [start, Math.max(5, start + 5)];
}
/**
 * @param {import('./types.js').Shop} s
 * @param {import('./types.js').Ticket} [target] Turno cuya espera se calcula; sin él, la espera del próximo en anotarse.
 * @param {number} [now]
 */
export function predict(s, target, now = Date.now()) {
  const chairs = s.chairs.map((chair) => {
    const active = s.active[chair.id];
    return {
      chair,
      free: Math.max(
        Math.ceil(pauseRemaining(chair, now) / 60000),
        active
          ? Math.max(
              0,
              Math.ceil(
                ((active.started || Math.max(active.deadline || now, now)) +
                  active.minutes * 60000 -
                  now) /
                  60000,
              ),
            )
          : 0,
      ),
    };
  });
  const ordered = target ? s.queue.slice(0, s.queue.indexOf(target)) : s.queue;
  for (const t of ordered) {
    const seat = chairs
      .filter((c) => chairAccepts(s, t, c.chair))
      .sort((a, b) => a.free - b.free)[0];
    if (seat) seat.free += estimatedMinutes(s, t, seat.chair.id);
  }
  return Math.min(
    ...chairs.filter((c) => !target || chairAccepts(s, target, c.chair)).map((c) => c.free),
  );
}
/**
 * @param {import('./types.js').Shop} s
 * @param {import('./types.js').Ticket} t
 * @param {string | null | undefined} chairId
 * @param {import('./types.js').HistoryEntry['outcome']} outcome
 * @param {number} [now]
 * @returns {import('./types.js').HistoryEntry} La entrada agregada al historial.
 */
export function record(s, t, chairId, outcome, now = Date.now()) {
  const service = s.services.find((service) => service.id === t.serviceId);
  const price = service?.price;
  /** @type {import('./types.js').HistoryEntry} */
  const entry = {
    chairId,
    firstVisit: t.firstVisit === true,
    serviceId: t.serviceId,
    serviceName: service?.name ?? null,
    price:
      outcome === 'served' && typeof price === 'number' && Number.isFinite(price) ? price : null,
    outcome,
    at: now,
    waitMinutes:
      t.joined && t.started ? Math.max(0, ((t.calledAt || t.started) - t.joined) / 60000) : null,
    started: t.started || null,
    minutes: t.started ? Math.max(0.1, (now - t.started) / 60000) : 0,
    onWay: t.onWay != null,
  };
  s.history.push(entry);
  s.history = s.history.slice(-3000);
  return entry;
}
