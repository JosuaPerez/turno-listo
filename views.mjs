// Lo que ve cada quien: el cliente (sin datos de otras personas) y el barbero.
import { reception, summarize } from './stats.mjs';
import { pauseRemaining, range, predict } from './estimates.mjs';
import { activeTickets } from './queue.mjs';

/**
 * @param {import('./types.js').Shop} s
 * @param {string} token
 */
export function publicView(s, token) {
  const t = token ? s.queue.find((t) => t.token === token) : null;
  const active = token ? activeTickets(s).find((t) => t.token === token) : null;
  const now = Date.now();
  /** @param {string | null} chairId */
  const estimate = (chairId) => {
    // Turno imaginario al final de la fila: cuánto esperaría quien se anote ahora.
    const virtual = /** @type {import('./types.js').Ticket} */ ({ chairId });
    return range(predict({ ...s, queue: [...s.queue, virtual] }, virtual, now));
  };
  const chairs = s.chairs.map((c) => ({
    id: c.id,
    name: c.name,
    specialty: c.specialty || '',
    state: pauseRemaining(c, now) ? 'pausa' : s.active[c.id] ? 'ocupado' : 'libre',
    range: estimate(c.id),
  }));
  const activeChair = active ? s.chairs.find((c) => s.active[c.id] === active) : null;
  const position = t
    ? s.queue.filter((v) => !t.chairId || !v.chairId || v.chairId === t.chairId).indexOf(t) + 1
    : 0;
  /** @type {import('./types.js').OwnTicketView | null} */
  const own = t
    ? {
        position,
        ahead: position - 1 + (t.chairId ? Number(!!s.active[t.chairId]) : activeTickets(s).length),
        range: range(predict(s, t)),
        status: 'waiting',
        chairId: t.chairId ?? null,
        barber: s.chairs.find((c) => c.id === t.chairId)?.name,
      }
    : active
      ? {
          status: active.started ? 'serving' : 'called',
          deadline: active.deadline,
          chairId: activeChair?.id,
          barber: activeChair?.name,
        }
      : null;
  const mine = t || active;
  if (own && mine)
    Object.assign(own, {
      firstVisit: mine.firstVisit === true,
      note: mine.note || '',
      firstVisitMessage: mine.firstVisit ? s.firstVisitMessage : '',
      onWay: mine.onWay != null,
    });
  return {
    revision: s.revision,
    name: s.name,
    slug: s.slug,
    services: s.services,
    chairs,
    anyRange: estimate(null),
    address: s.address,
    mapsUrl: s.mapsUrl,
    payments: s.payments,
    mode: s.mode,
    hours: s.hours,
    open: reception(s),
    busy: !!activeTickets(s).length,
    waiting: s.queue.length,
    ahead: s.queue.length + activeTickets(s).length,
    range: range(predict(s)),
    phone: s.phone,
    own,
  };
}
/**
 * @param {import('./types.js').Shop} s
 * @param {import('./notifications.mjs').NotificationProvider} provider
 */
export function adminView(s, provider) {
  /** @type {<V extends { token: string }>(t: V) => Omit<V, 'token'>} */
  const omitToken = ({ token, ...t }) => t;
  return {
    ...s,
    receiving: reception(s),
    stats: summarize(s),
    queue: s.queue.map(omitToken),
    active: Object.fromEntries(Object.entries(s.active).map(([id, t]) => [id, omitToken(t)])),
    notices: s.notices
      .filter(
        (n) =>
          n.status === 'manual' ||
          (n.status === 'pending' && !provider.automatic) ||
          (n.status === 'sending' && Date.now() - n.created > 60000),
      )
      .map((n) => provider.present(n)),
  };
}
