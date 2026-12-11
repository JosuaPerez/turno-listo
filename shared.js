/**
 * Formulario con acceso a sus campos por nombre (`form.elements.phone`).
 * @typedef {HTMLFormElement & { elements: HTMLFormControlsCollection & Record<string, any> }} Form
 */
/** Elemento por id. Si importa la etiqueta (enlace, campo, formulario…), usa un ayudante de abajo. */
const $ = (id) => document.getElementById(id);
const $input = (id) => /** @type {HTMLInputElement} */ ($(id));
const $form = (id) => /** @type {Form} */ ($(id));
const $link = (id) => /** @type {HTMLAnchorElement} */ ($(id));
const $img = (id) => /** @type {HTMLImageElement} */ ($(id));
const $button = (id) => /** @type {HTMLButtonElement} */ ($(id));
const $dialog = (id) => /** @type {HTMLDialogElement} */ ($(id));
const $canvas = (id) => /** @type {HTMLCanvasElement} */ ($(id));
const values = (form) => Object.fromEntries(new FormData(form));
const msg = (id, text = '') => {
  $(id).textContent = text;
};
function button(label, action, secondary = false) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  b.onclick = action;
  if (secondary) b.className = 'secondary';
  return b;
}
function element(tag, value, cls) {
  const el = document.createElement(tag);
  if (value != null) el.textContent = value;
  if (cls) el.className = cls;
  return el;
}
async function api(path, body, signal, token) {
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
function setOptions(select, options) {
  const selected = select.value;
  select.replaceChildren(...options.map(([id, label]) => new Option(label, id)));
  if (options.some(([id]) => id === selected)) select.value = selected;
}
const clockLabel = (m) =>
  m < 60 ? m + ' min' : Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + (m % 60) + ' min' : '');
const waitLabel = ([min, max]) =>
  max === 0 ? 'Sin espera' : clockLabel(min) + ' a ' + clockLabel(max);
const money = new Intl.NumberFormat('es-DO', {
  style: 'currency',
  currency: 'DOP',
  maximumFractionDigits: 2,
});
const rd = new Intl.NumberFormat('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function bookingOptions(form, s) {
  setOptions(
    form.elements.serviceId,
    s.services.map((v) => [
      v.id,
      v.name + ' · ' + v.minutes + ' min' + (v.price == null ? '' : ' · ' + money.format(v.price)),
    ]),
  );
  const chair = form.querySelector('select[name=chairId]');
  if (chair) {
    setOptions(chair, [
      ...(s.mode === 'shared' ? [['', 'Cualquiera']] : []),
      ...s.chairs.map((v) => [v.id, v.name]),
    ]);
    form.querySelector('.chairField').hidden = s.chairs.length < 2;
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
  waitLabel,
  money,
  rd,
  bookingOptions,
};
export function saves(root, status) {
  let saving = false,
    polling;
  return {
    beginSave() {
      if (saving) return null;
      saving = true;
      polling?.abort();
      msg(status, 'Guardando…');
      const buttons = [...root.querySelectorAll('button:not(:disabled)')];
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
    endPoll(task) {
      if (polling === task) polling = null;
    },
  };
}
