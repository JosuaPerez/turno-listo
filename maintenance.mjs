// Vencimientos, ausencias automáticas y avisos, con o sin alguien conectado.
import { NotificationProvider, dispatchNotices } from './notifications.mjs';
import { logEvent } from './log.mjs';
import { runAction } from './actions.mjs';
import { normalize, expirePersonal, resolveNoShow, refreshNotices } from './queue.mjs';

/**
 * @param {import('./types.js').Repository} repo
 * @param {import('./types.js').Env} env
 */
export async function maintain(repo, env) {
  const provider = new NotificationProvider(env);
  await repo.sweep();
  // Una barbería con datos dañados no debe frenar el mantenimiento de las demás.
  for (const slug of await repo.shops()) {
    try {
      await tick(repo.shop(slug), provider);
    } catch (error) {
      logEvent('error', 'maintenance_shop_failed', { slug }, error);
    }
  }
  // Solo en la demo pública: la fila de ejemplo se vacía a las 24 horas o la vacían los visitantes.
  if (env.TURNO_DEMO_SLUG) await refillDemo(repo.shop(env.TURNO_DEMO_SLUG));
}

// Sin WhatsApp a propósito: los avisos de la demo nunca deben salir hacia un número real.
const samples = [
  ['Juan Pérez', 'Degradado bajo'],
  ['Luis Gómez', ''],
  ['Carlos Díaz', 'Solo arreglar la barba'],
  ['Miguel Santos', ''],
];
/**
 * Completa la fila de la demo hasta tener tantos clientes como ejemplos. Solo escribe si faltan.
 * @param {{ read(): Promise<import('./types.js').Shop | null>, write(next: import('./types.js').Shop, revision: number): Promise<boolean> }} store
 */
export async function refillDemo(store) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const previous = await store.read();
    if (!previous || previous.queue.length >= samples.length) return;
    const s = normalize(structuredClone(previous));
    for (const [name, note] of samples) {
      if (s.queue.length >= samples.length) break;
      if (s.queue.some((t) => t.name === name)) continue;
      runAction(
        s,
        { action: 'add', name, note, serviceId: 'corte' },
        { admin: true, token: '', revision: s.revision, resultToken: '' },
      );
    }
    // Si el servicio «corte» ya no existe, no hay nada que escribir.
    if (s.queue.length === previous.queue.length) return;
    s.revision = previous.revision + 1;
    if (await store.write(s, previous.revision)) return;
  }
}
// Aplica lo que venció en una barbería y devuelve su estado actual. Solo escribe si algo cambió.
/**
 * @param {{ read(): Promise<import('./types.js').Shop | null>, write(next: import('./types.js').Shop, revision: number): Promise<boolean> }} store
 * @param {import('./notifications.mjs').NotificationProvider} provider
 * @returns {Promise<import('./types.js').Shop | null>}
 */
export async function tick(store, provider) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const previous = await store.read();
    if (!previous) return null;
    const s = normalize(structuredClone(previous));
    const now = Date.now();
    let changed = expirePersonal(s, now);
    if (s.autoSkip)
      for (const [id, t] of Object.entries(s.active)) {
        if (!t.started && t.deadline <= now) {
          resolveNoShow(s, id, t, 'remove');
          changed = true;
        }
      }
    const count = s.notices.length;
    refreshNotices(s);
    if (!changed && s.notices.length === count) {
      if (!provider.automatic || !s.notices.some((n) => n.status === 'pending')) return s;
      await dispatchNotices(store, provider);
      return normalize(await store.read());
    }
    s.revision = previous.revision + 1;
    if (await store.write(s, previous.revision)) {
      await dispatchNotices(store, provider);
      return normalize(await store.read());
    }
  }
  return normalize(await store.read());
}
