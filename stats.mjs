const weekdays = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
// Santo Domingo uses UTC−4 all year.
/** @type {(now: number) => Date} */
const localDate = (now) => new Date(now - 4 * 3600000);
const timeFormat = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
/**
 * @param {any} [v] Horario recibido del formulario.
 * @returns {import('./types.js').Hours | null}
 */
export function validHours(v) {
  if (!v || v.enabled !== true)
    return { enabled: false, from: '09:00', to: '19:00', days: [1, 2, 3, 4, 5, 6] };
  if (
    !timeFormat.test(v.from) ||
    !timeFormat.test(v.to) ||
    v.from >= v.to ||
    !Array.isArray(v.days) ||
    !v.days.length ||
    v.days.some(
      (/** @type {unknown} */ d) => !Number.isInteger(d) || Number(d) < 0 || Number(d) > 6,
    )
  )
    return null;
  return { enabled: true, from: v.from, to: v.to, days: [...new Set(v.days)].sort() };
}
/**
 * @param {import('./types.js').Shop} s
 * @param {number} [now]
 */
export function reception(s, now = Date.now()) {
  if (!s.open) return false;
  if (!s.hours.enabled) return true;
  const d = localDate(now),
    time =
      String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
  return s.hours.days.includes(d.getUTCDay()) && time >= s.hours.from && time < s.hours.to;
}
/** @param {import('./types.js').HistoryEntry[]} entries */
function estimatedRevenue(entries) {
  const priced = entries.filter((e) => Number.isFinite(e.price));
  return priced.length
    ? priced.reduce((sum, e) => sum + Math.round(/** @type {number} */ (e.price) * 100), 0) / 100
    : null;
}
/** @param {import('./types.js').HistoryEntry[]} entries */
const averageMinutes = (entries) =>
  entries.length
    ? Math.round(entries.reduce((sum, e) => sum + e.minutes, 0) / entries.length)
    : null;
const rd = new Intl.NumberFormat('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/**
 * @param {import('./types.js').Shop} s
 * @param {number} [now]
 */
export function summarize(s, now = Date.now()) {
  const today = localDate(now),
    start =
      today.getTime() -
      (today.getUTCHours() * 3600000 +
        today.getUTCMinutes() * 60000 +
        today.getUTCSeconds() * 1000 +
        today.getUTCMilliseconds()) +
      4 * 3600000;
  const week = start - ((today.getUTCDay() + 6) % 7) * 86400000;
  const logs = s.history.filter((e) => e.at >= week && e.at <= now),
    served = logs.filter((e) => e.outcome === 'served');
  const todayEntries = served.filter((e) => e.at >= start);
  const todayServed = todayEntries.length;
  const newToday = todayEntries.filter((e) => e.firstVisit).length,
    newWeek = served.filter((e) => e.firstVisit).length;
  const today_revenue = estimatedRevenue(todayEntries),
    week_revenue = estimatedRevenue(served);
  const waits = todayEntries.filter((e) => Number.isFinite(e.waitMinutes));
  const todayWait = waits.length
    ? Math.round(
        waits.reduce((sum, e) => sum + /** @type {number} */ (e.waitMinutes), 0) / waits.length,
      )
    : null;
  const services = s.services.map((service) => {
    const entries = served.filter((e) => e.serviceId === service.id);
    return {
      name: service.name,
      count: entries.length,
      avg: averageMinutes(entries),
    };
  });
  const chairs = s.chairs.map((chair) => {
    const entries = served.filter((e) => e.chairId === chair.id);
    return {
      name: chair.name,
      count: entries.length,
      revenue: estimatedRevenue(entries),
      avg: averageMinutes(entries),
    };
  });
  /** @type {Map<string, number>} */
  const peak = new Map();
  for (const e of served) {
    const at = localDate(e.started || e.at),
      hour = at.getUTCHours(),
      day = at.getUTCDay();
    const label = weekdays[day] + ' ' + String(hour).padStart(2, '0') + ':00';
    peak.set(label, (peak.get(label) || 0) + 1);
  }
  const peakHour = [...peak.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  const noShows = logs.filter((e) => e.outcome === 'no-show').length,
    exits = logs.filter((e) => e.outcome === 'left').length;
  // «Voy en camino»: solo cuentan quienes llegaron o faltaron. Salir de la fila ya es un aviso.
  // Quien llegó tarde y volvió al final sí llegó; al atenderlo ya no lleva el aviso, así que
  // no se cuenta dos veces.
  const notified = logs.filter((e) => e.onWay && e.outcome !== 'left'),
    onWayWeek = notified.length,
    onWayArrived = notified.filter((e) => e.outcome === 'served' || e.back).length,
    // Las entradas anteriores al botón no tienen el campo: no se sabe si avisaron.
    noShowsWithoutNotice = logs.filter((e) => e.outcome === 'no-show' && e.onWay === false).length;
  const message =
    'Esta semana atendiste ' +
    served.length +
    (served.length === 1 ? ' cliente. ' : ' clientes. ') +
    (peakHour ? 'Tu hora pico fue ' + peakHour + '. ' : '') +
    (week_revenue === null ? '' : 'Ingresos estimados: RD$ ' + rd.format(week_revenue) + '. ') +
    'Clientes nuevos hoy: ' +
    newToday +
    '; esta semana: ' +
    newWeek +
    '. Ausencias: ' +
    noShows +
    '. Salidas de la fila: ' +
    exits +
    '.' +
    (onWayWeek ? ' Avisaron que venían: ' + onWayWeek + '; llegaron: ' + onWayArrived + '.' : '');
  return {
    today: todayServed,
    todayWait,
    newToday,
    newWeek,
    today_revenue,
    week_revenue,
    week: served.length,
    services,
    chairs,
    peakHour,
    noShows,
    exits,
    onWayWeek,
    onWayArrived,
    noShowsWithoutNotice,
    message,
  };
}
