/**
 * Formulario con acceso a sus campos por nombre (`form.elements.phone`).
 * @typedef {HTMLFormElement & { elements: HTMLFormControlsCollection & Record<string, any> }} Form
 */
/**
 * Elemento por id. Los ids vienen de index.html, así que se da por hecho que existen.
 * Si importa la etiqueta (enlace, campo, formulario…), usa un ayudante de abajo.
 * @param {string} id
 */
const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
const $input = (/** @type {string} */ id) => /** @type {HTMLInputElement} */ ($(id));
const $form = (/** @type {string} */ id) => /** @type {Form} */ ($(id));
const $link = (/** @type {string} */ id) => /** @type {HTMLAnchorElement} */ ($(id));
const $img = (/** @type {string} */ id) => /** @type {HTMLImageElement} */ ($(id));
const $button = (/** @type {string} */ id) => /** @type {HTMLButtonElement} */ ($(id));
const $dialog = (/** @type {string} */ id) => /** @type {HTMLDialogElement} */ ($(id));
const $canvas = (/** @type {string} */ id) => /** @type {HTMLCanvasElement} */ ($(id));
/** @param {HTMLFormElement} form */
const values = (form) => Object.fromEntries(new FormData(form));
/**
 * @param {string} id
 * @param {string} [text]
 */
const msg = (id, text = '') => {
  $(id).textContent = text;
};
/**
 * @param {string} label
 * @param {(event: MouseEvent) => unknown} action
 * @param {boolean} [secondary]
 */
function button(label, action, secondary = false) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  b.onclick = action;
  if (secondary) b.className = 'secondary';
  return b;
}
/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {string | number | null} [value]
 * @param {string} [cls]
 */
function element(tag, value, cls) {
  const el = document.createElement(tag);
  if (value != null) el.textContent = String(value);
  if (cls) el.className = cls;
  return el;
}
/**
 * Llama a la API. Lanza un Error con `status` si la respuesta no es 2xx.
 * @param {string} path
 * @param {object | null} [body] Si viene, la petición es POST con JSON.
 * @param {AbortSignal | null} [signal]
 * @param {string | null} [token] Token del turno del cliente.
 * @returns {Promise<any>}
 */
async function api(path, body, signal, token) {
  /** @type {Record<string, string>} */
  const headers = {};
  if (token) headers['X-Turno-Token'] = token;
  if (body) headers['Content-Type'] = 'application/json';
  const r = await fetch(path, {
    headers,
    signal,
    cache: 'no-store',
    method: body ? 'POST' : 'GET',
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({ error: 'No pudimos conectar. Intenta de nuevo.' }));
  if (!r.ok) {
    /** El estado HTTP permite distinguir, por ejemplo, una sesión vencida (401). */
    const e = /** @type {Error & { status?: number }} */ (new Error(data.error));
    e.status = r.status;
    throw e;
  }
  return data;
}
/**
 * @param {HTMLSelectElement} select
 * @param {[id: string, label: string][]} options
 */
function setOptions(select, options) {
  const selected = select.value;
  select.replaceChildren(...options.map(([id, label]) => new Option(label, id)));
  if (options.some(([id]) => id === selected)) select.value = selected;
}
/** @param {number} m */
const clockLabel = (m) =>
  m < 60 ? m + ' min' : Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + (m % 60) + ' min' : '');
/** @param {[min: number, max: number]} range */
const waitLabel = ([min, max]) =>
  max === 0 ? 'Sin espera' : clockLabel(min) + ' a ' + clockLabel(max);
const money = new Intl.NumberFormat('es-DO', {
  style: 'currency',
  currency: 'DOP',
  maximumFractionDigits: 2,
});
const rd = new Intl.NumberFormat('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/**
 * @param {Form} form
 * @param {{
 *   services: import('./types.js').Service[],
 *   chairs: { id: string, name: string }[],
 *   mode: import('./types.js').Shop['mode'],
 * }} s Estado público o del panel: solo usa servicios, sillones y modo.
 */
function bookingOptions(form, s) {
  setOptions(
    form.elements.serviceId,
    s.services.map((v) => [
      v.id,
      v.name + ' · ' + v.minutes + ' min' + (v.price == null ? '' : ' · ' + money.format(v.price)),
    ]),
  );
  const chair = /** @type {HTMLSelectElement | null} */ (
    form.querySelector('select[name=chairId]')
  );
  if (chair) {
    setOptions(chair, [
      ...(s.mode === 'shared' ? [/** @type {[string, string]} */ (['', 'Cualquiera'])] : []),
      ...s.chairs.map((v) => /** @type {[string, string]} */ ([v.id, v.name])),
    ]);
    /** @type {HTMLElement} */ (form.querySelector('.chairField')).hidden = s.chairs.length < 2;
  }
}

export {
  $,
  $input,
  $form,
  $link,
  $img,
  $button,
  $dialog,
  $canvas,
  values,
  msg,
  button,
  element,
  api,
  clockLabel,
  waitLabel,
  money,
  rd,
  bookingOptions,
};
/**
 * Evita que un guardado y una consulta periódica se pisen: mientras se guarda, no se consulta.
 * @param {HTMLElement} root
 * @param {string} status Id del elemento que muestra «Guardando…».
 */
export function saves(root, status) {
  let saving = false,
    /** @type {AbortController | null | undefined} */
    polling;
  return {
    beginSave() {
      if (saving) return null;
      saving = true;
      polling?.abort();
      msg(status, 'Guardando…');
      const buttons = [...root.querySelectorAll('button:not(:disabled)')].map(
        (b) => /** @type {HTMLButtonElement} */ (b),
      );
      buttons.forEach((b) => (b.disabled = true));
      return () => {
        saving = false;
        buttons.forEach((b) => (b.disabled = false));
        msg(status);
      };
    },
    beginPoll() {
      if (saving || polling) return null;
      return (polling = new AbortController());
    },
    /** @param {AbortController} task */
    endPoll(task) {
      if (polling === task) polling = null;
    },
  };
}
