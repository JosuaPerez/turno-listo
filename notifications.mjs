import { logEvent } from './log.mjs';
/**
 * @param {string} phone
 * @param {string} message
 */
export function notificationUrl(phone, message) {
  return 'https://wa.me/' + phone + '?text=' + encodeURIComponent(message);
}
const messages = {
  soon: 'Te toca en ~15 min, ve saliendo hacia la barbería',
  called: 'Es tu turno, pasa por favor',
};
/** @param {Pick<import('./types.js').Notice, 'kind' | 'barber'>} item */
function noticeMessage(item) {
  const base = messages[item.kind];
  return item.barber ? base + '. Barbero: ' + item.barber + '.' : base;
}
export class NotificationProvider {
  /**
   * @param {Record<string, string | undefined>} [env]
   * @param {(url: string, init: RequestInit) => Promise<{ ok: boolean, status: number }>} [fetcher]
   *   Solo se usan `ok` y `status` de la respuesta; las pruebas pasan un fetch falso.
   */
  constructor(env = {}, fetcher = fetch) {
    this.env = env;
    this.fetcher = fetcher;
  }
  get automatic() {
    const e = this.env;
    return Boolean(
      e.WA_ACCESS_TOKEN &&
      e.WA_PHONE_NUMBER_ID &&
      /^v\d+\.\d+$/.test(e.WA_API_VERSION || '') &&
      e.WA_TEMPLATE_SOON &&
      e.WA_TEMPLATE_CALLED,
    );
  }
  /** @param {import('./types.js').Notice} item */
  present(item) {
    return {
      id: item.id,
      kind: item.kind,
      name: item.name,
      url: notificationUrl(item.phone, noticeMessage(item)),
      status: item.status,
    };
  }
  /** @param {import('./types.js').Notice} item */
  async send(item) {
    if (!this.automatic) return false;
    const e = this.env;
    const result = await this.fetcher(
      'https://graph.facebook.com/' +
        e.WA_API_VERSION +
        '/' +
        encodeURIComponent(/** @type {string} */ (e.WA_PHONE_NUMBER_ID)) +
        '/messages',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + e.WA_ACCESS_TOKEN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: item.phone,
          type: 'template',
          template: {
            name: item.kind === 'soon' ? e.WA_TEMPLATE_SOON : e.WA_TEMPLATE_CALLED,
            language: { code: e.WA_LANGUAGE || 'es' },
          },
        }),
        signal: AbortSignal.timeout(3500),
      },
    );
    // Sin teléfono ni nombre: solo el tipo de aviso y el estado HTTP de Meta.
    if (!result.ok)
      logEvent('warn', 'whatsapp_rejected', { kind: item.kind, status: result.status });
    return result.ok;
  }
}
/**
 * @param {import('./types.js').Shop} s
 * @param {import('./types.js').Ticket} t
 * @param {import('./types.js').Notice['kind']} kind
 * @param {number} [now]
 * @param {string} [barber]
 */
export function enqueueNotice(s, t, kind, now = Date.now(), barber) {
  if (!t.phone) return;
  s.notices ??= [];
  if (s.notices.some((n) => n.id === t.id + ':' + kind)) return;
  s.notices.push({
    id: t.id + ':' + kind,
    kind,
    barber,
    phone: t.phone,
    name: t.name,
    created: now,
    status: 'pending',
  });
}
/**
 * @param {import('./types.js').ShopStore} store
 * @param {NotificationProvider} provider
 */
export async function dispatchNotices(store, provider) {
  if (!provider.automatic) return;
  for (let i = 0; i < 3; i++) {
    const s = await store.read();
    if (!s) return;
    const n = s.notices?.find((n) => n.status === 'pending');
    if (!n) return;
    n.status = 'sending';
    const revision = s.revision++;
    if (!(await store.write(s, revision))) continue;
    let sent = false;
    try {
      sent = await provider.send(n);
    } catch (error) {
      logEvent('error', 'whatsapp_send_failed', { kind: n.kind }, error);
    }
    for (let attempt = 0; attempt < 5; attempt++) {
      const latest = await store.read(),
        current = latest?.notices?.find((v) => v.id === n.id);
      if (!latest || !current || current.status !== 'sending') break;
      current.status = sent ? 'sent' : 'manual';
      const revision = latest.revision++;
      if (await store.write(latest, revision)) break;
    }
  }
}
