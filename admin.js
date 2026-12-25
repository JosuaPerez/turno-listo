import {
  $,
  $button,
  $canvas,
  $dialog,
  $form,
  $img,
  $input,
  $link,
  msg,
  api,
  values,
  element,
  button,
  rd,
  clockLabel,
  bookingOptions,
  saves,
} from './shared.js';

const adminPath = '/api/v1/agenda';
const tabs = ['fila', 'compartir', 'estadisticas', 'ajustes'];
const dayNames = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const localDay = new Intl.DateTimeFormat('es-DO', {
  timeZone: 'America/Santo_Domingo',
  dateStyle: 'short',
});
const gate = saves($('admin'), 'saving');
let wizardStep = 1,
  wizardBusy = false;
/**
 * qrcode-generator, que se carga bajo demanda desde /assets/qrcode.js.
 * @typedef {(type: number, level: string) => {
 *   addData(text: string): void,
 *   make(): void,
 *   getModuleCount(): number,
 *   isDark(row: number, col: number): boolean,
 * }} QrFactory
 */
/** Estado del panel. Se asigna al entrar, antes de que se use. */
let state = /** @type {import('./types.js').AdminView} */ (/** @type {unknown} */ (undefined)),
  selected = 'fila',
  /** @type {string | undefined} */
  settingsSnapshot,
  settingsDirty = false,
  /** @type {Promise<void> | null | undefined} */
  qrPromise,
  /** @type {string | undefined} */
  qrSlug;
let /** @type {AudioContext | undefined} */ audio,
  unread = 0,
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  noticeTimer;
const qrLibrary = () =>
  /** @type {{ qrcode?: QrFactory }} */ (/** @type {unknown} */ (globalThis)).qrcode;
const soundKey = 'turno-new-turn-sound';
function soundEnabled() {
  try {
    return localStorage.getItem(soundKey) !== 'off';
  } catch {
    return true;
  }
}
function unlockAudio() {
  if (!soundEnabled()) return;
  // Safari antiguo solo trae la versión con prefijo.
  const Context = /** @type {typeof AudioContext | undefined} */ (
    globalThis.AudioContext || /** @type {any} */ (globalThis).webkitAudioContext
  );
  if (!Context) return;
  try {
    audio ??= new Context();
    if (audio.state === 'suspended') void audio.resume().catch(() => {});
  } catch {}
}
function updateTitle() {
  if (selected === 'fila' && !document.hidden) unread = 0;
  document.title = unread ? '(' + unread + ') Turno Listo' : 'Turno Listo';
}
/** @param {{ name: string }[]} added */
function announceTurns(added) {
  if (!added.length) return;
  unread += added.length;
  updateTitle();
  msg(
    'newTurnNotice',
    added.length === 1 ? 'Se anotó ' + added[0].name : 'Se anotaron ' + added.length + ' clientes',
  );
  $('newTurnNotice').hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    $('newTurnNotice').hidden = true;
  }, 4500);
  try {
    navigator.vibrate?.(100);
  } catch {}
  if (!soundEnabled() || audio?.state !== 'running') return;
  const tone = audio.createOscillator(),
    volume = audio.createGain();
  tone.frequency.value = 740;
  volume.gain.value = 0.12;
  tone.connect(volume);
  volume.connect(audio.destination);
  tone.start();
  tone.stop(audio.currentTime + 0.15);
}
/** @param {number | null | undefined} value */
const currency = (value) => 'RD$ ' + rd.format(value ?? 0);
/** @param {string} url */
const shareUrl = (url) =>
  'https://wa.me/?text=' + encodeURIComponent('Anótate en la fila de la barbería: ' + url);
/** @param {string} slug */
const customerUrl = (slug) => new URL('/b/' + slug, location.origin).href;
/**
 * @param {import('./types.js').AdminView} s
 * @param {string} id
 */
const serviceName = (s, id) => s.services.find((service) => service.id === id)?.name || 'Servicio';
/** @param {import('./types.js').Chair} chair */
const paused = (chair) => Number(chair.pausedUntil) > Date.now();
/** @param {import('./types.js').AdminView} s */
const hasPrices = (s) => s.services.some((v) => v.price != null);
const dismissKey = () => 'turno-qr-dismissed:' + state.slug;

function selectTab() {
  const key = location.hash.slice(1);
  const next = tabs.includes(key) ? key : 'fila';
  if (next !== key) history.replaceState(null, '', '#fila');
  if (selected !== next) window.scrollTo(0, 0);
  selected = next;
  updateTitle();
  for (const tab of tabs) {
    $('panel-' + tab).hidden = tab !== selected;
    $('tab-' + tab).setAttribute('aria-selected', String(tab === selected));
    $('tab-' + tab).tabIndex = tab === selected ? 0 : -1;
  }
  document.body.classList.toggle('with-dock', selected === 'fila' && !$('nextBar').hidden);
  syncSaveButton();
  if (selected === 'compartir' && state) void renderQr(state.slug);
}

function setupTabs() {
  $('panelTabs').onclick = (event) => {
    const tab = /** @type {HTMLElement} */ (event.target).closest('[role=tab]');
    if (tab) location.hash = tab.id.slice(4);
  };
  $('panelTabs').onkeydown = (event) => {
    const index = tabs.indexOf(selected);
    const move = /** @type {Record<string, number | undefined>} */ ({
      ArrowLeft: (index + 3) % 4,
      ArrowRight: (index + 1) % 4,
      Home: 0,
      End: 3,
    })[event.key];
    if (move === undefined) return;
    event.preventDefault();
    location.hash = tabs[move];
    $('tab-' + tabs[move]).focus();
  };
  window.addEventListener('hashchange', selectTab);
  selectTab();
}

function loadQr() {
  if (qrLibrary()) return Promise.resolve();
  if (!qrPromise)
    qrPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/assets/qrcode.js';
      script.onload = () => resolve(undefined);
      script.onerror = () => {
        script.remove();
        qrPromise = null;
        reject(Error('No pudimos cargar el QR.'));
      };
      document.head.append(script);
    });
  return qrPromise;
}

/** @param {string} slug */
async function renderQr(slug) {
  if (qrSlug === slug) return;
  try {
    await loadQr();
    if (qrSlug === slug) return;
    const qr = /** @type {QrFactory} */ (qrLibrary())(0, 'M');
    qr.addData(customerUrl(slug));
    qr.make();
    const canvas = $canvas('qr'),
      pixels = 10,
      margin = 4,
      size = qr.getModuleCount();
    canvas.width = canvas.height = (size + 2 * margin) * pixels;
    const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#000';
    for (let r = 0; r < size; r++)
      for (let c = 0; c < size; c++)
        if (qr.isDark(r, c))
          ctx.fillRect((c + margin) * pixels, (r + margin) * pixels, pixels, pixels);
    $link('download').href = canvas.toDataURL('image/png');
    $img('posterQr').src = $link('download').href;
    $img('wizardQr').src = $link('download').href;
    $link('download').download = slug + '-qr.png';
    qrSlug = slug;
  } catch (error) {
    msg('shareStatus', error.message);
  }
}

/**
 * @param {string} label
 * @param {string} url
 * @param {boolean} [primary]
 */
function shareLink(label, url, primary = false) {
  const link = element('a', label, primary ? 'btn' : 'btn secondary');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

function markQr() {
  if (state && !state.qrShared) void change('qr-shared');
}

/**
 * @param {string} label
 * @param {string | number} value
 */
function tile(label, value) {
  const node = element('div', null, 'metric-tile');
  node.append(element('span', label), element('strong', value));
  return node;
}

/** @param {import('./types.js').AdminView} s */
function renderMetrics(s) {
  const stats = s.stats;
  const wait = stats.todayWait == null ? '—' : clockLabel(stats.todayWait);
  const revenue = hasPrices(s);
  $('todaySummary').replaceChildren(
    tile('Atendidos hoy', stats.today),
    tile('Espera promedio', wait),
    ...(revenue ? [tile('Ingresos', currency(stats.today_revenue))] : []),
  );
  const today = localDay.format(Date.now()),
    todays = s.history.filter((entry) => localDay.format(entry.at) === today);
  const todayNoShows = todays.filter((entry) => entry.outcome === 'no-show').length;
  const todayExits = todays.filter((entry) => entry.outcome === 'left').length;
  /**
   * @param {string} label
   * @param {number} served
   * @param {number | null} amount
   * @param {number} noShows
   * @param {number} exits
   */
  function period(label, served, amount, noShows, exits) {
    const card = element('section', null, 'card'),
      tiles = element('div', null, 'stats-tiles');
    tiles.append(
      tile('Atendidos', served),
      ...(revenue ? [tile('Ingresos', currency(amount))] : []),
      tile('Ausencias', noShows),
      tile('Salidas', exits),
    );
    card.append(element('h3', label), tiles);
    return card;
  }
  const serviceCard = element('section', null, 'card'),
    table = element('table', null, 'stats-table');
  const header = table.createTHead().insertRow();
  for (const label of ['Servicio', 'Atendidos', 'Min promedio'])
    header.append(element('th', label));
  const body = table.createTBody();
  for (const service of stats.services) {
    const row = body.insertRow();
    for (const value of [service.name, service.count, service.avg ?? '—'])
      row.append(element('td', value));
  }
  serviceCard.append(element('h3', 'Por servicio · esta semana'), table);
  const peak = element('section', null, 'card');
  peak.append(element('h3', 'Hora pico'), element('p', stats.peakHour || 'Por calcular'));
  $('stats').replaceChildren(
    period('Hoy', stats.today, stats.today_revenue, todayNoShows, todayExits),
    period('Esta semana', stats.week, stats.week_revenue, stats.noShows, stats.exits),
    peak,
    serviceCard,
  );
  if (s.chairs.length > 1) {
    const card = element('section', null, 'card'),
      table = element('table', null, 'stats-table');
    const head = table.createTHead().insertRow();
    for (const label of ['Barbero', 'Atendidos', ...(revenue ? ['Ingresos'] : []), 'Min promedio'])
      head.append(element('th', label));
    const rows = table.createTBody();
    for (const chair of stats.chairs) {
      const row = rows.insertRow();
      for (const value of [
        chair.name,
        chair.count,
        ...(revenue ? [currency(chair.revenue)] : []),
        chair.avg ?? '—',
      ])
        row.append(element('td', value));
    }
    card.append(element('h3', 'Por barbero · esta semana'), table);
    $('stats').append(card);
  }
  // Solo aparece cuando alguien avisó: sin uso, una tarjeta en ceros no dice nada.
  if (stats.onWayWeek > 0) {
    const card = element('section', null, 'card'),
      tiles = element('div', null, 'stats-tiles');
    tiles.append(
      tile('Avisaron', stats.onWayWeek),
      tile('Llegaron', stats.onWayArrived),
      tile('Ausencias sin aviso', stats.noShowsWithoutNotice),
    );
    card.append(element('h3', 'Voy en camino · esta semana'), tiles);
    $('stats').append(card);
  }
  $link('statsWa').href = 'https://wa.me/?text=' + encodeURIComponent(stats.message);
}

/**
 * Botón de icono: el nombre accesible y el globo de ayuda dicen la acción completa.
 * @param {string} symbol
 * @param {string} label
 * @param {() => unknown} action
 */
function iconButton(symbol, label, action) {
  const b = button(symbol, action, true);
  b.classList.add('icon');
  b.setAttribute('aria-label', label);
  b.title = label;
  return b;
}

const newBadge = () => element('span', 'NUEVO', 'queue-badge assigned');
/**
 * La promo puede tener hasta 100 letras: va como texto, no dentro de la etiqueta.
 * @param {import('./types.js').AdminView} s
 */
const promoNote = (s) =>
  s.firstVisitMessage ? [element('p', 'Promo: ' + s.firstVisitMessage, 'promo')] : [];
/** @param {import('./types.js').AdminView} s */
function renderChairs(s) {
  $('chairs').replaceChildren(
    ...s.chairs.map((chair) => {
      const t = s.active[chair.id],
        card = element('section', null, 'card chair-card'),
        top = element('div', null, 'chair-top');
      top.append(
        element('h2', chair.name),
        element(
          'span',
          !t
            ? paused(chair)
              ? 'En pausa'
              : 'Libre'
            : t.started
              ? 'En el sillón'
              : 'Esperando llegada',
          'chair-status',
        ),
      );
      card.append(top);
      if (!t) {
        const actions = element('div', null, 'actions pause-actions');
        if (paused(chair)) {
          const timer = element('p', null, 'chair-timer');
          timer.dataset.pausedUntil = String(chair.pausedUntil);
          card.append(timer);
          actions.append(button('Volver ya', () => change('resume', { chairId: chair.id }), true));
        } else {
          for (const minutes of [5, 10, 15])
            actions.append(
              button(
                'Pausa ' + minutes + ' min',
                () => change('pause', { chairId: chair.id, minutes }),
                true,
              ),
            );
        }
        card.append(actions);
        return card;
      }
      card.append(element('p', t.name || 'Cliente sin nombre', 'chair-client'));
      if (t.firstVisit) card.append(newBadge());
      if (!t.started && t.onWay) card.append(element('span', 'En camino', 'queue-badge on-way'));
      if (t.firstVisit) card.append(...promoNote(s));
      if (t.note) card.append(element('p', t.note, 'turn-note'));
      const timing = element('div', null, 'chair-meta');
      timing.append(element('span', serviceName(s, t.serviceId), 'quiet'));
      const timer = element('p', null, 'chair-timer');
      if (t.started) timer.dataset.started = String(t.started);
      else timer.dataset.deadline = String(t.deadline);
      const fields = { id: t.id, chairId: chair.id },
        actions = element('div', null, 'actions');
      if (t.started) {
        const eligible =
          !paused(chair) && s.queue.some((v) => !v.chairId || v.chairId === chair.id);
        if (eligible)
          actions.append(
            button('Terminar y llamar al siguiente', () => change('finish-next', fields)),
          );
        actions.append(button('Terminar corte', () => change('finish', fields), eligible));
      } else
        actions.append(
          button('Llegó · Empezar corte', () => change('start', fields)),
          button(
            'Mandar al final',
            () => change('no-show', { ...fields, disposition: 'back' }),
            true,
          ),
          button('Quitar', () => change('no-show', { ...fields, disposition: 'remove' }), true),
        );
      timing.append(timer);
      card.append(timing, actions);
      return card;
    }),
  );
  const eligible = s.chairs.filter(
    (chair) =>
      !paused(chair) &&
      !s.active[chair.id] &&
      s.queue.some((t) => !t.chairId || t.chairId === chair.id),
  );
  $('nextBar').replaceChildren(
    ...eligible.map((chair) =>
      button(s.chairs.length === 1 ? 'Llamar al siguiente' : 'Llamar · ' + chair.name, () =>
        change('next', { chairId: chair.id }),
      ),
    ),
  );
  $('nextBar').hidden = eligible.length === 0;
  refreshTimers();
}

/** @param {import('./types.js').AdminView} s */
function renderQueue(s) {
  msg('queueHeading', 'En espera (' + s.queue.length + ')');
  const rows = s.queue.map((t, i) => {
    const row = element('li', null, 'queue-entry'),
      info = element('div', null, 'queue-info');
    const heading = element('div', null, 'queue-heading');
    heading.append(element('strong', i + 1 + '. ' + t.name));
    if (s.chairs.length > 1)
      heading.append(
        element(
          'span',
          s.chairs.find((c) => c.id === t.chairId)?.name || 'Cualquiera',
          'queue-badge' + (t.chairId ? ' assigned' : ''),
        ),
      );
    if (t.firstVisit) heading.append(newBadge());
    if (t.onWay) heading.append(element('span', 'En camino', 'queue-badge on-way'));
    info.append(
      heading,
      element('small', serviceName(s, t.serviceId) + ' · ' + t.minutes + ' min'),
    );
    if (t.firstVisit) info.append(...promoNote(s));
    if (t.note) info.append(element('p', t.note, 'turn-note'));
    const remove = iconButton('✕', 'Quitar a ' + t.name, () => change('remove', { id: t.id }));
    const controls = element('div', null, 'queue-actions');
    /** @param {'up' | 'down' | 'first'} direction */
    const move = (direction) =>
      change('reorder', { id: t.id, direction, revision: state.revision });
    const up = iconButton('↑', 'Subir a ' + t.name, () => move('up')),
      down = iconButton('↓', 'Bajar a ' + t.name, () => move('down'));
    up.disabled = i === 0;
    down.disabled = i === s.queue.length - 1;
    controls.append(up, down);
    if (i > 0) controls.append(iconButton('⇈', 'Pasar primero a ' + t.name, () => move('first')));
    if (s.chairs.length > 1) {
      const edit = element('form', null, 'queue-edit');
      edit.hidden = true;
      const select = element('select');
      select.required = true;
      select.setAttribute('aria-label', 'Barbero para ' + t.name);
      select.replaceChildren(
        ...(s.mode === 'shared' ? [new Option('Cualquiera', 'any')] : []),
        ...s.chairs.map((c) => new Option(c.name, c.id)),
      );
      select.value = t.chairId || 'any';
      const apply = element('button', 'Cambiar');
      edit.append(select, apply);
      edit.onsubmit = (e) => {
        e.preventDefault();
        void change('reassign', { id: t.id, chairId: select.value, revision: state.revision });
      };
      const toggle = button(
        'Barbero',
        () => {
          edit.hidden = !edit.hidden;
          toggle.setAttribute('aria-expanded', String(!edit.hidden));
          if (!edit.hidden) select.focus();
        },
        true,
      );
      toggle.setAttribute('aria-expanded', 'false');
      toggle.setAttribute('aria-label', 'Cambiar barbero de ' + t.name);
      controls.append(toggle);
      row.append(info, controls, edit);
    } else row.append(info, controls);
    controls.append(remove);
    return row;
  });
  if (!rows.length) {
    const empty = element('li', 'Comparte tu QR para que tus clientes se anoten.', 'quiet');
    const actions = element('div', null, 'actions'),
      link = shareLink('Compartir por WhatsApp', shareUrl(customerUrl(s.slug)));
    link.onclick = markQr;
    actions.append(link);
    empty.append(actions);
    rows.push(empty);
  }
  $('queue').replaceChildren(...rows);
  bookingOptions($form('add'), s);
  $('notices').replaceChildren(
    ...s.notices.map((n) => {
      const row = element('li', null, 'notice-row'),
        actions = element('div', null, 'actions');
      actions.append(
        shareLink(n.kind === 'soon' ? 'Avisar que vaya saliendo' : 'Avisar turno', n.url, true),
        button('Marcar enviado', () => change('notice-done', { id: n.id }), true),
      );
      row.append(element('strong', n.name), actions);
      return row;
    }),
  );
  $('noticeCard').hidden = !s.notices.length;
}

/** @param {import('./types.js').AdminView} s */
function render(s) {
  state = s;
  for (const id of ['accessHeading', 'login', 'registerCard', 'forgot']) $(id).hidden = true;
  $('controls').hidden = false;
  msg('adminName', s.name);
  msg('posterShop', s.name);
  msg('posterUrl', customerUrl(s.slug));

  msg('shop', s.receiving ? 'Recibiendo' : s.open ? 'Fuera de horario' : 'Pausada');
  $('toggle').setAttribute('aria-pressed', String(s.open));
  $('toggle').classList.toggle('receiving', s.receiving);
  const url = customerUrl(s.slug);
  $link('nav').href = url;
  $link('customerLink').href = url;
  msg('customerLink', url);
  $link('shareWa').href = shareUrl(url);
  $('qrBanner').hidden = s.qrShared || sessionStorage.getItem(dismissKey()) === 'true';
  renderMetrics(s);
  renderChairs(s);
  renderQueue(s);
  selectTab();
}

function refreshTimers() {
  for (const el of /** @type {NodeListOf<HTMLElement>} */ (
    document.querySelectorAll('[data-paused-until]')
  )) {
    const left = Math.max(0, Math.ceil((Number(el.dataset.pausedUntil) - Date.now()) / 1000));
    el.textContent =
      'Vuelve en ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0');
    if (!left && state) {
      render(state);
      return;
    }
  }
  for (const el of /** @type {NodeListOf<HTMLElement>} */ (
    document.querySelectorAll('[data-deadline], [data-started]')
  )) {
    const now = Date.now(),
      started = Number(el.dataset.started);
    const delta = started
      ? Math.floor((now - started) / 1000)
      : Math.ceil((Number(el.dataset.deadline) - now) / 1000);
    const seconds = Math.max(0, delta);
    // Pasada una hora los segundos sobran: «5 h 17 min», no «317:04».
    const clock =
      seconds < 3600
        ? Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
        : clockLabel(Math.floor(seconds / 60));
    el.textContent = started
      ? 'En atención · ' + clock
      : seconds
        ? 'Llega en · ' + clock
        : 'Tiempo de llegada vencido';
  }
}

/**
 * @param {string} label
 * @param {string | number | null | undefined} value
 * @param {string} [type]
 * @param {boolean} [required]
 */
function input(label, value, type = 'text', required = true) {
  const field = document.createElement('input');
  field.type = type;
  field.value = String(value ?? '');
  field.required = required;
  field.setAttribute('aria-label', label);
  return field;
}

/**
 * @param {string} className
 * @param {string | undefined} id
 * @param {string} label
 * @returns {[HTMLDivElement, HTMLButtonElement]}
 */
function removableRow(className, id, label) {
  const row = element('div', null, className);
  row.dataset.id = id || '';
  const remove = button(
    '×',
    () => {
      row.remove();
      updateDirty();
    },
    true,
  );
  remove.classList.add('icon');
  remove.setAttribute('aria-label', label);
  return [row, remove];
}

/** @param {Partial<import('./types.js').Chair>} [chair] */
function addChair(chair = {}) {
  const [row, remove] = removableRow('chair-editor', chair.id, 'Quitar barbero');
  const name = input('Nombre del barbero', chair.name),
    specialty = input('Especialidad', chair.specialty, 'text', false);
  name.maxLength = 35;
  specialty.maxLength = 60;
  specialty.placeholder = 'Especialidad';
  row.append(name, specialty, remove);
  $('chairSettings').append(row);
}

/** @param {Partial<import('./types.js').Service>} [service] */
function addService(service = {}) {
  const [row, remove] = removableRow('service-editor', service.id, 'Quitar servicio');
  const name = input('Nombre del servicio', service.name),
    time = input('Minutos del servicio', service.minutes ?? 30, 'number');
  const price = input('Precio RD$ del servicio', service.price, 'number', false);
  name.maxLength = 45;
  time.min = '5';
  time.max = '180';
  price.min = '0';
  price.max = '100000';
  price.step = '.01';
  /**
   * @param {string} title Visible solo cuando el nombre va en su propia línea.
   * @param {HTMLInputElement} field
   */
  const unit = (title, field) => {
    const label = element('label', null, 'unit');
    label.append(element('span', title), field);
    return label;
  };
  row.append(name, unit('Min', time), unit('Precio RD$', price), remove);
  $('serviceSettings').append(row);
}

function settingsPayload() {
  const form = $form('settings'),
    f = form.elements;
  const { name, phone, mode, noShowMinutes, firstVisitExtra, firstVisitMessage, address, mapsUrl } =
    values(form);
  const payments = [
    .../** @type {NodeListOf<HTMLInputElement>} */ (
      form.querySelectorAll('[name=payment]:checked')
    ),
  ].map((input) => input.value);
  const chairs = /** @type {HTMLElement[]} */ ([...$('chairSettings').children]).map((row) => ({
    id: row.dataset.id,
    name: /** @type {HTMLInputElement} */ (row.children[0]).value,
    specialty: /** @type {HTMLInputElement} */ (row.children[1]).value,
  }));
  const services = /** @type {HTMLElement[]} */ ([...$('serviceSettings').children]).map((row) => {
    const [name, minutes, price] = row.querySelectorAll('input');
    return { id: row.dataset.id, name: name.value, minutes: minutes.value, price: price.value };
  });
  const hours = {
    enabled: f.hoursEnabled.checked,
    from: f.hoursFrom.value,
    to: f.hoursTo.value,
    days: [
      .../** @type {NodeListOf<HTMLInputElement>} */ (
        form.querySelectorAll('input[name=day]:checked')
      ),
    ].map((v) => Number(v.value)),
  };
  return {
    name,
    phone,
    address,
    mapsUrl,
    payments,
    mode,
    noShowMinutes,
    firstVisitExtra,
    firstVisitMessage,
    chairs,
    services,
    hours,
    autoSkip: f.autoSkip.checked,
  };
}

function syncSaveButton() {
  const save = $button('saveSettings');
  save.hidden = selected !== 'ajustes' || !settingsDirty;
  document.body.classList.toggle('has-floating-save', !save.hidden);
}

function updateDirty() {
  settingsDirty = JSON.stringify(settingsPayload()) !== settingsSnapshot;
  $button('saveSettings').disabled = !settingsDirty;
  syncSaveButton();
  msg('settingsStatus');
}

/** @param {import('./types.js').AdminView} s */
function fillSettings(s) {
  const form = $form('settings'),
    f = form.elements;
  f.name.value = s.name;
  f.phone.value = s.phone;
  f.address.value = s.address;
  f.mapsUrl.value = s.mapsUrl;
  for (const input of /** @type {NodeListOf<HTMLInputElement>} */ (
    form.querySelectorAll('[name=payment]')
  ))
    input.checked = s.payments.includes(input.value);
  f.firstVisitExtra.value = s.firstVisitExtra;
  f.firstVisitMessage.value = s.firstVisitMessage;
  f.mode.value = s.mode;
  f.noShowMinutes.value = s.noShowMinutes;
  f.autoSkip.checked = s.autoSkip;
  $('chairSettings').replaceChildren();
  s.chairs.forEach(addChair);
  $('serviceSettings').replaceChildren();
  s.services.forEach(addService);
  f.hoursEnabled.checked = s.hours.enabled;
  f.hoursFrom.value = s.hours.from;
  f.hoursTo.value = s.hours.to;
  $('dayChips').replaceChildren(
    ...dayNames.map((name, i) => {
      const label = element('label', null, 'day-chip'),
        field = input(name, '', 'checkbox', false);
      field.name = 'day';
      field.value = String(i);
      field.checked = s.hours.days.includes(i);
      label.append(field, element('span', name[0]));
      return label;
    }),
  );
  settingsSnapshot = JSON.stringify(settingsPayload());
  updateDirty();
}

/** @param {boolean} intoWizard */
function moveWizardEditors(intoWizard) {
  const container = $('wizardServices');
  // Los títulos de las columnas viajan con la lista: en el asistente también hacen falta.
  const head = $('serviceHead'),
    list = $('serviceSettings'),
    add = $('addService');
  if (intoWizard) container.append(head, list, add);
  else $('serviceSection').append(head, list, add);
}

function showWizard() {
  const dialog = $dialog('onboarding');
  if (!dialog.open) {
    $input('wizardName').value = state.name;
    $input('wizardPhone').value = state.phone;
    dialog.showModal();
  }
  moveWizardEditors(wizardStep === 2);
  const chairs = $('chairSettings'),
    add = $('addChair');
  (wizardStep === 1 ? $('wizardChairs') : $('chairSection')).append(chairs, add);
  msg('wizardProgress', 'Paso ' + wizardStep + ' de 3');
  msg('wizardTitle', ['Tu barbería', 'Tus servicios', 'Tu QR está listo'][wizardStep - 1]);
  $('wizardGeneral').hidden = wizardStep !== 1;
  $('wizardServices').hidden = wizardStep !== 2;
  $('wizardShare').hidden = wizardStep !== 3;
  $input('wizardName').disabled = wizardStep !== 1;
  msg('wizardNext', wizardStep === 3 ? 'Empezar' : 'Continuar');
  if (wizardStep === 3) {
    const link = customerUrl(state.slug);
    $link('wizardLink').href = link;
    msg('wizardLink', link);
    void renderQr(state.slug);
  }
}

/** @param {boolean} skip */
async function advanceWizard(skip) {
  if (wizardBusy) return;
  wizardBusy = true;
  msg('wizardError');
  try {
    if (wizardStep === 2) moveWizardEditors(false);
    /** @type {ReturnType<typeof settingsPayload> & { onboarded?: boolean }} */
    const payload = settingsPayload();
    if (wizardStep === 1 && !skip) {
      payload.name = $input('wizardName').value;
      payload.phone = $input('wizardPhone').value;
    }
    if (wizardStep === 3) payload.onboarded = true;
    if (!skip || wizardStep === 3) {
      if (!(await change('settings', payload))) {
        if (wizardStep === 2) moveWizardEditors(true);
        msg('wizardError', $('error').textContent);
        return;
      }
    }
    fillSettings(state);
    if (wizardStep === 3) {
      $dialog('onboarding').close();
      return;
    }
    wizardStep++;
    showWizard();
  } finally {
    wizardBusy = false;
  }
}

async function refreshAdmin() {
  if (!state) return;
  const task = gate.beginPoll();
  if (!task) return;
  try {
    /** @type {import('./types.js').AdminView} */
    const s = await api(adminPath, undefined, task.signal);
    if (
      !task.signal.aborted &&
      (s.revision !== state.revision ||
        s.receiving !== state.receiving ||
        s.stats.message !== state.stats.message)
    ) {
      const known = new Set([...state.queue, ...Object.values(state.active)].map((t) => t.id));
      const added = s.queue.filter((t) => !known.has(t.id));
      render(s);
      announceTurns(added);
    }
  } catch {
  } finally {
    gate.endPoll(task);
  }
}

async function enter() {
  try {
    const s = await api(adminPath);
    render(s);
    fillSettings(s);
    $form('login').reset();
    msg('error');
    if (!s.onboarded) showWizard();
  } catch (e) {
    if (e.status !== 401) msg('error', e.message);
  }
}

/**
 * Envía una acción del panel y vuelve a pintar con el estado que responde el servidor.
 * @param {string} action
 * @param {Record<string, unknown>} [fields]
 * @returns {Promise<boolean>} Si se guardó.
 */
async function change(action, fields = {}) {
  const done = gate.beginSave();
  if (!done) return false;
  try {
    msg('error');
    render(await api(adminPath, { action, ...fields }));
    return true;
  } catch (e) {
    msg('error', e.message);
    return false;
  } finally {
    done();
  }
}

/**
 * @param {string} value
 * @param {string} status Id del elemento que muestra el resultado.
 * @param {() => void} [onCopy]
 */
async function copy(value, status, onCopy) {
  try {
    await navigator.clipboard.writeText(value);
    msg(status, 'Copiado.');
    onCopy?.();
  } catch {
    msg(status, value);
  }
}

function setupInstall() {
  /** Evento de Chrome que permite mostrar el diálogo de instalación cuando el usuario quiera. */
  /** @type {(Event & { prompt(): Promise<unknown> }) | null | undefined} */
  let installPrompt;
  const button = $('installApp');
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    installPrompt = /** @type {Event & { prompt(): Promise<unknown> }} */ (event);
    button.hidden = false;
  });
  window.addEventListener('appinstalled', () => {
    installPrompt = null;
    button.hidden = true;
  });
  button.onclick = async () => {
    if (!installPrompt) return;
    const prompt = installPrompt;
    installPrompt = null;
    button.hidden = true;
    try {
      await prompt.prompt();
    } catch {}
  };
  const ios =
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  $('iosInstall').hidden =
    !ios || /** @type {Navigator & { standalone?: boolean }} */ (navigator).standalone === true;
  if ('serviceWorker' in navigator)
    void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
}

export function startAdmin() {
  setupInstall();
  $('admin').hidden = false;
  $link('nav').hidden = false;
  $('barberFooter').hidden = true;
  document.body.classList.add('admin-page');
  setupTabs();
  for (const id of ['login', 'register']) {
    const form = $form(id);
    form.onsubmit = async (e) => {
      e.preventDefault();
      const done = gate.beginSave();
      if (!done) return;
      try {
        msg('error');
        await api('/api/v1/auth/' + id, values(form));
        form.reset();
        await enter();
      } catch (error) {
        msg('error', error.message);
      } finally {
        done();
      }
    };
  }
  $('toggle').onclick = () => change('toggle');
  $('showQr').onclick = () => {
    location.hash = 'compartir';
  };
  $('dismissQr').onclick = () => {
    sessionStorage.setItem(dismissKey(), 'true');
    $('qrBanner').hidden = true;
  };
  $form('add').onsubmit = async (e) => {
    e.preventDefault();
    if (await change('add', values($form('add')))) $form('add').reset();
  };
  $('addChair').onclick = () => {
    addChair();
    updateDirty();
  };
  $('addService').onclick = () => {
    addService();
    updateDirty();
  };
  $form('settings').oninput = updateDirty;
  $form('settings').onchange = updateDirty;
  $form('settings').onsubmit = async (e) => {
    e.preventDefault();
    if ($button('saveSettings').disabled) return;
    if (await change('settings', settingsPayload())) {
      fillSettings(state);
      msg('settingsStatus', 'Guardado.');
    } else msg('settingsStatus', $('error').textContent);
  };
  $('logout').onclick = async () => {
    try {
      await api('/api/v1/auth/logout', {});
      location.reload();
    } catch (e) {
      msg('error', e.message);
    }
  };
  $('copyStats').onclick = () => copy(state.stats.message, 'statsStatus');
  const print = async () => {
    await renderQr(state.slug);
    if (qrSlug === state.slug) window.print();
  };
  $('printPoster').onclick = print;
  $('wizardPrint').onclick = print;
  $dialog('onboarding').oncancel = (e) => e.preventDefault();
  $('wizardForm').onsubmit = (e) => {
    e.preventDefault();
    void advanceWizard(false);
  };
  $('wizardSkip').onclick = () => advanceWizard(true);
  $link('download').onclick = markQr;
  $link('shareWa').onclick = markQr;
  $('copyLink').onclick = () => copy($link('customerLink').href, 'shareStatus', markQr);
  $input('turnSound').checked = soundEnabled();
  $input('turnSound').onchange = () => {
    try {
      localStorage.setItem(soundKey, $input('turnSound').checked ? 'on' : 'off');
    } catch {}
    if ($input('turnSound').checked) unlockAudio();
  };
  document.addEventListener('click', unlockAudio);
  document.addEventListener('visibilitychange', updateTitle);
  enter();
  setInterval(refreshTimers, 1000);
  setInterval(refreshAdmin, 5000);
}
