export const firstChair = { id: 'principal', name: 'Sillón 1' };
export function chairAccepts(s, t, chair) {
  return !t.chairId || t.chairId === chair.id;
}
export function pauseRemaining(chair, now = Date.now()) {
  return Math.max(0, (chair.pausedUntil || 0) - now);
}
export function nextFor(s, chair) {
  if (pauseRemaining(chair)) return undefined;
  return s.queue.find((t) => chairAccepts(s, t, chair));
}
export function serviceMinutes(s, serviceId, chairId, fallback) {
  const last = s.history
    .filter(
      (h) =>
        h.serviceId === serviceId &&
        h.chairId === chairId &&
        h.outcome === 'served' &&
        !h.firstVisit &&
        h.minutes > 0,
    )
    .slice(-12);
  return last.length < 3
    ? fallback
    : Math.round(last.reduce((sum, h) => sum + h.minutes, 0) / last.length);
}
export function estimatedMinutes(s, t, chairId) {
  const extra = t.extra || 0;
  return serviceMinutes(s, t.serviceId, chairId, t.minutes - extra) + extra;
}
export function range(minutes) {
  if (minutes <= 0) return [0, 0];
  const start = Math.floor(minutes / 5) * 5;
  return [start, Math.max(5, start + 5)];
}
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
export function record(s, t, chairId, outcome, now = Date.now()) {
  const service = s.services.find((service) => service.id === t.serviceId);
  s.history.push({
    chairId,
    firstVisit: t.firstVisit === true,
    serviceId: t.serviceId,
    serviceName: service?.name ?? null,
    price: outcome === 'served' && Number.isFinite(service?.price) ? service.price : null,
    outcome,
    at: now,
    waitMinutes:
      t.joined && t.started ? Math.max(0, ((t.calledAt || t.started) - t.joined) / 60000) : null,
    started: t.started || null,
    minutes: t.started ? Math.max(0.1, (now - t.started) / 60000) : 0,
  });
  s.history = s.history.slice(-3000);
}
