// Vencimientos, ausencias automáticas y avisos, con o sin alguien conectado.
import { NotificationProvider, dispatchNotices } from './notifications.mjs';
import { logEvent } from './log.mjs';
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
