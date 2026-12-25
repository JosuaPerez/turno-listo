import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const browserHelp = 'Ejecuta npm ci y npx playwright install chromium';
const bundledEdge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
// En CI la prueba debe fallar si falta el navegador, en vez de omitirse.
function unavailable(t) {
  if (process.env.TURNO_REQUIRE_BROWSER === '1')
    throw Error('No hay navegador disponible. ' + browserHelp);
  t.skip(browserHelp);
}

async function startBrowser(t) {
  let chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
    unavailable(t);
    return;
  }
  const paths = [
    process.env.TURNO_BROWSER_EXECUTABLE,
    process.platform === 'win32' && bundledEdge,
    chromium.executablePath(),
  ];
  for (const executablePath of new Set(paths.filter((path) => path && existsSync(path)))) {
    try {
      const browser = await chromium.launch({ executablePath });
      t.after(() => browser.close());
      return browser;
    } catch {}
  }
  unavailable(t);
}

async function startServer(t, script = 'server.mjs') {
  const dir = await mkdtemp(join(tmpdir(), 'turno-browser-'));
  /** @type {Record<string, string | undefined>} */
  const env = {
    ...process.env,
    PORT: '0',
    TURNO_HOST: '127.0.0.1',
    TURNO_DATA: dir,
    TURNO_CASOS_DIR: join(dir, 'casos'),
    TURNO_INVITE: '',
  };
  delete env.WA_ACCESS_TOKEN;
  const child = spawn(process.execPath, [script], {
    cwd: new URL('..', import.meta.url),
    env,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  });
  const [line] = await Promise.race([
    once(child.stdout, 'data'),
    once(child, 'exit').then(([code]) => {
      throw Error('El servidor se cerró con código ' + code);
    }),
  ]);
  const port = line.toString().match(/localhost:(\d+)/)?.[1];
  assert.ok(Number(port), 'El servidor debe anunciar el puerto asignado');
  return 'http://127.0.0.1:' + port;
}

async function text(page, selector, fragment) {
  await page.waitForFunction(
    ({ selector, fragment }) => document.querySelector(selector)?.textContent.includes(fragment),
    { selector, fragment },
  );
}

async function enabled(page, selector) {
  await page.waitForFunction(
    (selector) => {
      const button = document.querySelector(selector);
      return button && !button.disabled;
    },
    selector,
    { timeout: 3000 },
  );
}

async function observe(page, errors) {
  page.setDefaultTimeout(12000);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    window.cspViolations = [];
    document.addEventListener('securitypolicyviolation', (event) =>
      window.cspViolations.push(event.violatedDirective + ': ' + event.blockedURI),
    );
  });
}

async function tab(page, name) {
  const control = page.getByRole('tab', { name, exact: true });
  await control.click();
  await page.waitForFunction(
    (id) => document.getElementById(id)?.getAttribute('aria-selected') === 'true',
    await control.getAttribute('id'),
  );
}

async function capturePanels(barber, browser, base) {
  const output = process.env.TURNO_SCREENSHOTS_DIR;
  if (!output) return;
  await mkdir(output, { recursive: true });
  await barber.getByRole('button', { name: 'Llegó · Empezar corte' }).click();
  await text(barber, '#chairs', 'En el sillón');
  for (const name of ['Joel Ramírez', 'Daniel Ortiz']) {
    const r = await barber.request.post(base + '/api/v1/agenda', {
      data: { action: 'add', name, serviceId: 'corte-barba' },
    });
    assert.equal(r.status(), 200);
  }
  await text(barber, '#queueHeading', 'En espera (3)');
  await barber.getByRole('button', { name: 'Subir a Joel Ramírez' }).click();
  await text(barber, '#queue', '1. Joel Ramírez');
  await barber.screenshot({ path: join(output, '6-reorden.png') });
  await barber
    .getByRole('button', { name: 'Terminar y llamar al siguiente', exact: true })
    .waitFor();
  const visitor = await browser.newPage({ viewport: { width: 360, height: 740 } });
  await visitor.goto(base + '/b/barberia-prueba');
  await text(visitor, '#headline', 'espera aprox.');
  for (const [width, height] of [
    [360, 740],
    [390, 844],
  ]) {
    const size = width + 'x' + height;
    await barber.setViewportSize({ width, height });
    await visitor.setViewportSize({ width, height });
    for (const [name, slug] of [
      ['Fila', 'fila'],
      ['Compartir', 'compartir'],
      ['Resumen', 'estadisticas'],
      ['Ajustes', 'ajustes'],
    ]) {
      await tab(barber, name);
      if (slug === 'compartir')
        await barber.waitForFunction(() =>
          document.getElementById('download').getAttribute('href')?.startsWith('data:image/png'),
        );
      if (slug === 'ajustes')
        await barber.locator('#panel-ajustes').evaluate((panel) => {
          panel.querySelector('details').open = false;
          panel.querySelector('#serviceSection').open = true;
          panel.querySelector('#hoursSection').open = true;
        });
      await barber.evaluate(() => window.scrollTo(0, 0));
      await barber.screenshot({
        path: join(output, size + '-' + slug + '.png'),
        animations: 'disabled',
      });
    }
    await visitor.screenshot({ path: join(output, size + '-cliente.png'), animations: 'disabled' });
  }
}

test(
  'barbero y cliente completan el flujo sin recargar y el polling se reanuda',
  { timeout: 65000 },
  async (t) => {
    const browser = await startBrowser(t);
    if (!browser) return;
    const base = await startServer(t);

    const barber = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const client = await browser.newPage({ viewport: { width: 360, height: 740 } });
    const clientAssets = [];
    client.on('request', (request) => clientAssets.push(new URL(request.url()).pathname));
    const errors = [];
    await barber.addInitScript(() => {
      window.turnBeeps = 0;
      const original = OscillatorNode.prototype.start;
      OscillatorNode.prototype.start = function (...args) {
        window.turnBeeps++;
        return original.apply(this, args);
      };
    });
    await observe(barber, errors);
    await observe(client, errors);
    const response = await barber.goto(base + '/barbero');
    const login = barber.locator('#login');
    const initialDocument = await barber.evaluate(() => performance.timeOrigin);
    const email = 'barbero@example.test',
      password = randomUUID();
    await login.getByLabel('Correo').fill(email);
    await login.getByLabel('Contraseña').fill(randomUUID());
    await login.getByRole('button', { name: 'Entrar' }).click();
    await text(barber, '#error', 'Correo o contraseña incorrectos');
    await enabled(barber, '#login button');
    assert.equal(await barber.locator('#saving').textContent(), '');

    await barber.locator('#registerCard summary').click();
    const register = barber.locator('#register');
    await register.getByLabel('Nombre de la barbería').fill('Barbería Prueba');
    await register.getByLabel('Dirección del enlace').fill('barberia-prueba');
    await register.getByLabel('Correo').fill(email);
    await register.getByLabel('Contraseña').fill(password);
    await register.getByRole('button', { name: 'Crear barbería' }).click();
    const wizard = barber.locator('#onboarding');
    await wizard.waitFor();
    assert.match(await wizard.textContent(), /Paso 1 de 3/);
    if (process.env.TURNO_SCREENSHOTS_DIR)
      await barber.screenshot({ path: join(process.env.TURNO_SCREENSHOTS_DIR, '4-asistente.png') });
    await wizard.getByRole('button', { name: 'Continuar' }).click();
    await text(barber, '#wizardTitle', 'Tus servicios');
    assert.equal(
      await wizard.locator('#serviceSettings input[aria-label="Nombre del servicio"]').count(),
      3,
    );
    await wizard.getByRole('button', { name: 'Omitir por ahora' }).click();
    await text(barber, '#wizardTitle', 'Tu QR está listo');
    await wizard.getByRole('button', { name: 'Empezar' }).click();
    await wizard.waitFor({ state: 'hidden' });
    assert.equal(
      (await (await barber.request.get(base + '/api/v1/agenda')).json()).onboarded,
      true,
    );
    await barber.locator('#controls').waitFor();
    const manifestResponse = await barber.request.get(base + '/manifest.webmanifest');
    assert.match(manifestResponse.headers()['content-type'], /^application\/manifest\+json/);
    const manifest = await manifestResponse.json();
    assert.deepEqual(
      [manifest.name, manifest.start_url, manifest.scope, manifest.display],
      ['Turno Listo', '/barbero', '/', 'standalone'],
    );
    assert.ok(manifest.icons.some((icon) => icon.purpose === 'maskable'));
    for (const icon of manifest.icons) {
      const response = await barber.request.get(base + icon.src);
      assert.equal(response.status(), 200);
      assert.match(response.headers()['content-type'], /^image\/png/);
      const png = await response.body(),
        size = Number(icon.sizes.split('x')[0]);
      assert.equal(png.readUInt32BE(16), size);
      assert.equal(png.readUInt32BE(20), size);
    }
    const sw = await barber.request.get(base + '/sw.js');
    assert.match(sw.headers()['content-type'], /^text\/javascript/);
    assert.equal(sw.headers()['cache-control'], 'no-cache');
    assert.equal(sw.headers()['service-worker-allowed'], '/');
    await barber.waitForFunction(() => navigator.serviceWorker.controller);
    assert.equal(await barber.evaluate(async () => (await fetch('/api/v1/agenda')).ok), true);
    assert.deepEqual(
      await barber.evaluate(async () => {
        const keys = await caches.keys(),
          paths = [];
        for (const key of keys)
          for (const request of await (await caches.open(key)).keys()) {
            const url = new URL(request.url);
            if (url.pathname.startsWith('/api/') || url.searchParams.has('t'))
              paths.push(url.pathname);
          }
        return paths;
      }),
      [],
    );
    await enabled(barber, '#toggle');
    assert.equal(await barber.evaluate(() => performance.timeOrigin), initialDocument);
    await barber.locator('#toggle').click();
    await text(barber, '#shop', 'Pausada');
    await barber.locator('#toggle').click();
    await text(barber, '#shop', 'Recibiendo');

    assert.equal(await barber.locator('#nextBar').isVisible(), false);
    assert.equal(await barber.locator('#qrBanner').isVisible(), true);
    assert.match(barber.url(), /#fila$/);
    await tab(barber, 'Compartir');
    await barber.waitForFunction(() =>
      document.getElementById('download').getAttribute('href')?.startsWith('data:image/png'),
    );
    await barber.emulateMedia({ media: 'print' });
    assert.equal(await barber.locator('#poster').isVisible(), true);
    assert.equal(
      await barber.locator('#posterQr').evaluate((img) => img.complete && img.naturalWidth > 0),
      true,
    );
    assert.equal(await barber.locator('#panelTabs').isVisible(), false);
    if (process.env.TURNO_SCREENSHOTS_DIR)
      await barber.screenshot({ path: join(process.env.TURNO_SCREENSHOTS_DIR, '3-afiche.png') });
    for (const format of ['Letter', 'A4']) {
      const pdf = await barber.pdf({ format });
      assert.equal(
        (pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length,
        1,
        format + ' tiene una sola página',
      );
    }
    if (process.env.TURNO_SCREENSHOTS_DIR) {
      const viewport = barber.viewportSize();
      await barber.setViewportSize({ width: 360, height: 740 });
      await barber.screenshot({ path: join(process.env.TURNO_SCREENSHOTS_DIR, '6-afiche.png') });
      await barber.setViewportSize(viewport);
    }
    await barber.emulateMedia({ media: null });
    await tab(barber, 'Resumen');
    await text(barber, '#stats', 'Hora pico');
    // Nadie ha avisado todavía: la tarjeta de «Voy en camino» no aparece.
    assert.equal(
      await barber.locator('#stats').getByText('Voy en camino · esta semana').count(),
      0,
    );
    await tab(barber, 'Ajustes');
    assert.equal(await barber.locator('#saveSettings').isVisible(), false);
    await barber.locator('#serviceSection summary').click();
    await barber
      .locator('#serviceSettings input[aria-label="Precio RD$ del servicio"]')
      .first()
      .fill('450');
    await barber.locator('#hoursSection summary').click();
    assert.equal(await barber.locator('#dayChips input').count(), 7);
    await barber.setViewportSize({ width: 360, height: 740 });
    const days = barber.locator('#dayChips');
    const chips = await days.locator('.day-chip span').evaluateAll((items) =>
      items.map((item) => {
        const { width, height } = item.getBoundingClientRect(),
          css = getComputedStyle(item);
        return {
          width,
          height,
          border: css.borderTopWidth,
          borderColor: css.borderTopColor,
          background: css.backgroundColor,
        };
      }),
    );
    assert.ok(
      chips.every((chip) => chip.width >= 44 && chip.height >= 44 && chip.border === '1px'),
    );
    assert.equal(chips[0].borderColor, 'rgb(138, 150, 168)');
    assert.equal(chips[1].background, 'rgb(29, 78, 158)');
    const sunday = days.locator('.day-chip').first();
    await sunday.click();
    assert.equal(await sunday.locator('input').isChecked(), true);
    assert.equal(
      await sunday.locator('span').evaluate((el) => getComputedStyle(el).backgroundColor),
      'rgb(29, 78, 158)',
    );
    await sunday.click();
    await enabled(barber, '#saveSettings');
    await barber.setViewportSize({ width: 360, height: 740 });
    assert.ok(
      await barber
        .locator('#panelTabs button')
        .evaluateAll((tabs) =>
          tabs.every(
            (tab) =>
              parseFloat(getComputedStyle(tab).fontSize) >= 12 &&
              tab.scrollWidth <= tab.clientWidth + 2,
          ),
        ),
    );
    const activeTab = await barber.locator('[role=tab][aria-selected=true]').evaluate((tab) => {
      const style = getComputedStyle(tab);
      return [style.backgroundColor, style.borderTopColor];
    });
    assert.deepEqual(activeTab, ['rgba(0, 0, 0, 0)', 'rgb(200, 32, 58)']);
    if (process.env.TURNO_SCREENSHOTS_DIR) {
      await mkdir(process.env.TURNO_SCREENSHOTS_DIR, { recursive: true });
      await barber.screenshot({ path: join(process.env.TURNO_SCREENSHOTS_DIR, '0-barra.png') });
    }
    assert.equal(await barber.locator('#saveSettings').isVisible(), true);
    const tabsBox = await barber.locator('#panelTabs').boundingBox(),
      saveBox = await barber.locator('#saveSettings').boundingBox();
    assert.ok(saveBox.y + saveBox.height < tabsBox.y, 'Guardar flota encima de las pestañas');
    assert.ok(360 - saveBox.x - saveBox.width <= 20, 'Guardar se alinea a la derecha');
    await tab(barber, 'Fila');
    assert.equal(await barber.locator('#saveSettings').isVisible(), false);
    await tab(barber, 'Ajustes');
    assert.equal(await barber.locator('#saveSettings').isVisible(), true);
    await barber.locator('#saveSettings').click();
    await text(barber, '#settingsStatus', 'Guardado.');
    assert.equal(await barber.locator('#saveSettings').isVisible(), false);
    const saved = await (await barber.request.get(base + '/api/v1/agenda')).json();
    assert.equal(saved.services[0].price, 450);
    await barber.reload();
    await barber.locator('#controls').waitFor();
    assert.equal(await barber.locator('#onboarding').isVisible(), false);
    assert.equal(await barber.locator('#tab-ajustes').getAttribute('aria-selected'), 'true');
    await barber.locator('#accountSection summary').click();
    await barber.evaluate(() => {
      const install = new Event('beforeinstallprompt', { cancelable: true });
      /** @type {any} */ (install).prompt = async () => {};
      window.dispatchEvent(install);
    });
    assert.equal(await barber.locator('#installApp').isVisible(), true);
    if (process.env.TURNO_SCREENSHOTS_DIR)
      await barber.screenshot({ path: join(process.env.TURNO_SCREENSHOTS_DIR, '5-instalar.png') });
    await Promise.all([
      barber.waitForNavigation(),
      barber.getByRole('button', { name: 'Cerrar sesión' }).click(),
    ]);
    const loginDocument = await barber.evaluate(() => performance.timeOrigin);
    await login.getByLabel('Correo').fill(email);
    await login.getByLabel('Contraseña').fill(password);
    await login.getByRole('button', { name: 'Entrar' }).click();
    await barber.locator('#controls').waitFor();
    await enabled(barber, '#toggle');
    assert.equal(await barber.evaluate(() => performance.timeOrigin), loginDocument);

    await client.goto(base + '/b/barberia-prueba');
    await text(client, '#headline', 'Puedes pasar ahora');
    assert.deepEqual(
      await client.evaluate(() => {
        const positions = ['.hero', '#join', '#join button.join-submit', '#publicHours'].map(
          (id) => document.querySelector(id).getBoundingClientRect().top,
        );
        return [
          positions.every((y, i) => !i || y > positions[i - 1]),
          window.innerWidth,
          !!document.getElementById('count'),
        ];
      }),
      [true, 360, false],
    );
    assert.equal(await client.getByRole('button', { name: 'Anotarme', exact: true }).count(), 1);
    assert.equal(await client.getByRole('link', { name: 'Anotarme', exact: true }).count(), 0);
    const iconPath = await client.locator('link[rel=icon]').getAttribute('href');
    assert.equal(iconPath, '/assets/favicon.svg');
    for (const path of [iconPath, '/favicon.ico']) {
      const icon = await client.request.get(base + path);
      assert.equal(icon.status(), 200);
      assert.match(icon.headers()['content-type'], /^image\/svg\+xml/);
    }
    assert.equal(
      clientAssets.some((path) => /\/(qrcode|admin)\.js$/.test(path)),
      false,
    );
    await tab(barber, 'Ajustes');
    await barber.locator('#accountSection summary').click();
    await barber.locator('#turnSound').uncheck();
    await tab(barber, 'Resumen');
    const joinForm = client.locator('#join');
    await joinForm.getByLabel('Nombre', { exact: true }).fill('Cliente Prueba');
    await joinForm.getByLabel('WhatsApp', { exact: true }).fill('8095550101');
    await joinForm.locator('select[name=serviceId]').selectOption('corte');
    await joinForm.locator('[name=consent]').check();
    await joinForm.getByRole('button', { name: 'Anotarme' }).click();
    await text(client, '#ownText', 'Posición 1');
    await text(barber, '#newTurnNotice', 'Se anotó Cliente Prueba');
    assert.equal(await barber.title(), '(1) Turno Listo');
    assert.equal(await barber.evaluate(() => window.turnBeeps), 0);
    if (process.env.TURNO_SCREENSHOTS_DIR)
      await barber.screenshot({ path: join(process.env.TURNO_SCREENSHOTS_DIR, '2-aviso.png') });
    await tab(barber, 'Fila');
    assert.equal(await barber.title(), 'Turno Listo');
    await text(barber, '#queue', 'Cliente Prueba');
    await client.getByRole('button', { name: 'Voy en camino' }).click();
    // El texto ya está en el HTML aunque oculto: hay que esperar a que se vea.
    await client.getByText('Avisaste que vas en camino').waitFor();
    assert.equal(await client.locator('#onWay').isVisible(), false);
    await text(barber, '#queue', 'En camino');
    assert.equal(await barber.locator('#nextBar').isVisible(), true);
    await barber.getByRole('button', { name: 'Pausa 5 min', exact: true }).click();
    await text(barber, '#chairs', 'En pausa');
    assert.equal(await barber.locator('#nextBar').isVisible(), false);
    if (process.env.TURNO_SCREENSHOTS_DIR)
      await barber.screenshot({ path: join(process.env.TURNO_SCREENSHOTS_DIR, '6-pausa.png') });
    await barber.getByRole('button', { name: 'Volver ya' }).click();
    await barber.getByRole('button', { name: 'Llamar al siguiente' }).waitFor();
    await tab(barber, 'Compartir');
    assert.equal(await barber.locator('#nextBar').isVisible(), false);
    await tab(barber, 'Ajustes');
    assert.equal(await barber.locator('#nextBar').isVisible(), false);
    await tab(barber, 'Resumen');
    assert.equal(await barber.locator('#nextBar').isVisible(), false);
    await tab(barber, 'Fila');
    assert.equal(await barber.locator('#nextBar').isVisible(), true);

    // Hold a real GET from the refresh timer while the barber submits the POST.
    let resolvePoll, releasePoll;
    const pollSeen = new Promise((resolve) => {
      resolvePoll = resolve;
    });
    const hold = new Promise((resolve) => {
      releasePoll = resolve;
    });
    let held = false;
    await barber.route('**/api/v1/agenda', async (route) => {
      if (route.request().method() === 'GET' && !held) {
        held = true;
        resolvePoll();
        await hold;
        await route.abort().catch(() => {});
        return;
      }
      await route.continue();
    });
    await pollSeen;
    try {
      await barber.getByRole('button', { name: 'Llamar al siguiente' }).click();
      await barber.getByRole('button', { name: 'Llegó · Empezar corte' }).waitFor();
      assert.equal(await barber.locator('#saving').textContent(), '');
    } finally {
      releasePoll();
    }
    await text(client, '#ownText', '¡Te toca! Pasa a la barbería.');
    assert.equal(await client.locator('#headline').textContent(), '¡Te toca!');
    await text(barber, '#chairs', 'En camino');
    // A new entry on the customer side must reach the barber after the mutation.
    const second = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await observe(second, errors);
    await second.goto(base + '/b/barberia-prueba');
    const nextForm = second.locator('#join');
    await nextForm.getByLabel('Nombre', { exact: true }).fill('Otra Persona');
    await nextForm.getByLabel('WhatsApp', { exact: true }).fill('8295550102');
    await nextForm.locator('[name=consent]').check();
    await nextForm.getByRole('button', { name: 'Anotarme' }).click();
    await text(second, '#ownText', 'Posición 1');
    await text(second, '#headline', 'Hay 1 antes que tú · espera aprox.');
    assert.equal(await second.locator('#onWay').isVisible(), true);
    await text(barber, '#queue', 'Otra Persona');

    assert.equal(await barber.evaluate(() => performance.timeOrigin), loginDocument);
    assert.match(await barber.locator('#download').getAttribute('href'), /^data:image\/png/);
    assert.equal(
      await barber.locator('#panelBottom').evaluate((el) => getComputedStyle(el).position),
      'fixed',
    );
    assert.equal(await barber.locator('#nextBar').isVisible(), false);
    assert.equal(
      await client.locator('.hero').evaluate((el) => getComputedStyle(el).backgroundColor),
      'rgb(255, 212, 71)',
    );
    assert.match(response.headers()['content-security-policy'], /style-src 'self';/);
    for (const page of [barber, client, second])
      assert.deepEqual(await page.evaluate(() => window.cspViolations), []);
    assert.deepEqual(errors, []);
    await capturePanels(barber, browser, base);
    if (!process.env.TURNO_SCREENSHOTS_DIR) {
      // capturePanels ya empieza el corte cuando saca capturas; aquí lo hacemos sin ellas.
      await barber.getByRole('button', { name: 'Llegó · Empezar corte' }).click();
      await text(client, '#ownText', 'En el sillón');
      assert.equal(await client.locator('#headline').textContent(), 'Estás en el sillón');
      assert.equal(await client.locator('#ownOnWay').isVisible(), false);
    }
    assert.equal(await client.locator('#ownOnWay').getAttribute('role'), 'status');
    // Quien avisó ya está en el sillón en los dos modos (capturePanels solo lo empieza):
    // al terminar, las estadísticas lo cuentan. capturePanels deja abierta otra pestaña.
    await tab(barber, 'Fila');
    await barber.getByRole('button', { name: 'Terminar corte', exact: true }).click();
    await tab(barber, 'Resumen');
    await text(barber, '#stats', 'Voy en camino · esta semana');
    await text(barber, '#stats', 'Llegaron');
    await tab(barber, 'Fila');
    const config = await (await barber.request.get(base + '/api/v1/agenda')).json();
    const added = await barber.request.post(base + '/api/v1/agenda', {
      data: {
        ...config,
        action: 'settings',
        chairs: [...config.chairs, { name: 'Yefri', specialty: 'Barba' }],
        address: 'Av. Duarte 10',
        mapsUrl: 'https://www.google.com/maps/search/?api=1&query=Duarte',
        payments: ['efectivo', 'transferencia'],
      },
    });
    assert.equal(added.status(), 200);
    const newcomer = await browser.newPage({ viewport: { width: 360, height: 740 } });
    await newcomer.goto(base + '/b/barberia-prueba');
    await newcomer.locator('#chairChoices').waitFor();
    const locationCard = newcomer.locator('#locationCard');
    await locationCard.waitFor();
    assert.match(await locationCard.textContent(), /Av\. Duarte 10.*Efectivo.*Transferencia/s);
    assert.equal(await locationCard.getByRole('link').getAttribute('rel'), 'noopener noreferrer');
    if (process.env.TURNO_SCREENSHOTS_DIR) {
      await locationCard.scrollIntoViewIfNeeded();
      await newcomer.screenshot({
        path: join(process.env.TURNO_SCREENSHOTS_DIR, '4-como-llegar.png'),
      });
    }
    await newcomer.getByRole('radio', { name: /Yefri/ }).check();
    if (process.env.TURNO_SCREENSHOTS_DIR)
      await newcomer.locator('#chairChoices').scrollIntoViewIfNeeded();
    if (process.env.TURNO_SCREENSHOTS_DIR)
      await newcomer.screenshot({
        path: join(process.env.TURNO_SCREENSHOTS_DIR, '1-elegir-barbero.png'),
      });
    const form = newcomer.locator('#join');
    await form.locator('[name=name]').fill('Miguel');
    await form.locator('[name=phone]').fill('8495550103');
    await form.locator('[name=firstVisit]').check();
    await form.locator('[name=note]').fill('Solo las puntas');
    await form.locator('[name=remember]').check();
    await form.locator('[name=consent]').check();
    await form.getByRole('button', { name: 'Anotarme' }).click();
    await text(newcomer, '#ownBarber', 'Con Yefri');
    await text(barber, '#queue', 'Miguel');
    const row = barber.locator('#queue li').filter({ hasText: 'Miguel' });
    assert.match(await row.textContent(), /NUEVO/);
    assert.match(await row.textContent(), /Solo las puntas/);
    await text(newcomer, '#ownNote', 'Solo las puntas');
    if (process.env.TURNO_SCREENSHOTS_DIR) {
      await row.scrollIntoViewIfNeeded();
      await barber.screenshot({
        path: join(process.env.TURNO_SCREENSHOTS_DIR, '3-cliente-nuevo.png'),
      });
    }
    assert.match(await row.textContent(), /Yefri/);
    await row.getByRole('button', { name: 'Cambiar barbero de Miguel' }).click();
    await row.getByRole('combobox', { name: 'Barbero para Miguel' }).selectOption('any');
    await row.getByRole('button', { name: 'Cambiar', exact: true }).click();
    await row.locator('.queue-badge').filter({ hasText: 'Cualquiera' }).waitFor();
    await row.getByRole('button', { name: 'Cambiar barbero de Miguel' }).click();
    await row
      .getByRole('combobox', { name: 'Barbero para Miguel' })
      .selectOption({ label: 'Yefri' });
    await row.getByRole('button', { name: 'Cambiar', exact: true }).click();
    await barber.waitForFunction(() =>
      [...document.querySelectorAll('#queue li')].some(
        (row) =>
          row.textContent.includes('Miguel') &&
          row.querySelector('.queue-badge')?.textContent === 'Yefri',
      ),
    );
    if (process.env.TURNO_SCREENSHOTS_DIR) {
      const queue = await (await barber.request.get(base + '/api/v1/agenda')).json();
      for (const t of queue.queue.filter(
        (t) => !['Miguel', 'Otra Persona', 'Joel Ramírez'].includes(t.name),
      ))
        await barber.request.post(base + '/api/v1/agenda', {
          data: { action: 'remove', id: t.id },
        });
      await text(barber, '#queueHeading', 'En espera (3)');
      await barber.locator('#queueHeading').scrollIntoViewIfNeeded();
      await barber.screenshot({ path: join(process.env.TURNO_SCREENSHOTS_DIR, '2-lista.png') });
    }
  },
);

test('la portada explica la app y lleva al panel sin consultar ninguna barbería', async (t) => {
  const browser = await startBrowser(t);
  if (!browser) return;
  const base = await startServer(t);
  const page = await browser.newPage({ viewport: { width: 360, height: 740 } });
  const errors = [];
  const requests = [];
  page.on('request', (request) => requests.push(new URL(request.url()).pathname));
  await observe(page, errors);
  const response = await page.goto(base + '/');
  assert.equal(response?.status(), 200);
  await page.getByRole('heading', { level: 1, name: /llegan cuando les toca/ }).waitFor();
  assert.equal(await page.getByText('Barbería no encontrada').count(), 0);
  assert.equal(
    await page.getByRole('link', { name: 'Ver una fila de ejemplo' }).getAttribute('href'),
    '/b/barberia-demo',
  );
  // En un celular de 360 px la portada no se desborda hacia los lados.
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(
    requests.filter((path) => path.startsWith('/api')),
    [],
  );
  await page.getByRole('link', { name: 'Soy barbero' }).first().click();
  // El panel agrega #fila apenas carga: solo importa la página.
  await page.waitForURL((url) => url.pathname === '/barbero');
  await page.locator('#login').waitFor();
  assert.deepEqual(await page.evaluate(() => window.cspViolations), []);
  assert.deepEqual(errors, []);
});

test('en computadora el formulario del cliente queda al lado del ticket y en celular debajo', async (t) => {
  const browser = await startBrowser(t);
  if (!browser) return;
  const base = await startServer(t);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  await observe(page, errors);
  const created = await page.request.post(base + '/api/v1/auth/register', {
    data: {
      name: 'Barbería Ancha',
      slug: 'barberia-ancha',
      email: 'ancha@example.test',
      password: randomUUID(),
    },
  });
  assert.equal(created.status(), 200);
  await page.goto(base + '/b/barberia-ancha');
  const form = page.locator('#join');
  await form.waitFor();
  const ticket = page.locator('#client .hero');
  let a = await ticket.boundingBox(),
    b = await form.boundingBox();
  assert.ok(b.x >= a.x + a.width, 'En 1280 px el formulario va a la derecha del ticket');
  assert.ok(b.y < a.y + a.height, 'y empieza a la altura del ticket');
  await page.setViewportSize({ width: 360, height: 740 });
  a = await ticket.boundingBox();
  b = await form.boundingBox();
  assert.ok(b.y >= a.y + a.height, 'En 360 px el formulario va debajo del ticket');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  // Quien ya está en la fila no debe leer que se anote ni contarse entre los que van delante.
  await form.getByLabel('Nombre', { exact: true }).fill('Ana');
  await form.getByLabel('WhatsApp', { exact: true }).fill('8095550100');
  await form.getByLabel(/^Acepto que la barbería/).check();
  await form.getByRole('button', { name: 'Anotarme', exact: true }).click();
  await page.locator('#own').waitFor();
  assert.equal(
    await page.locator('#detail').textContent(),
    'Tu turno se actualiza solo en esta página.',
  );
  assert.equal(await page.locator('#headline').textContent(), 'Eres el siguiente');
  assert.deepEqual(await page.evaluate(() => window.cspViolations), []);
  assert.deepEqual(errors, []);
});

test('el ticket se anima solo cuando avanzas o te toca, y espera a que vuelvas a mirar', async (t) => {
  const browser = await startBrowser(t);
  if (!browser) return;
  const base = await startServer(t);
  const errors = [];
  // El mismo turno en dos celulares: uno normal y otro que pide menos movimiento.
  const open = async (reducedMotion) => {
    const context = await browser.newContext({
      viewport: { width: 320, height: 740 },
      reducedMotion,
    });
    const page = await context.newPage();
    await observe(page, errors);
    await page.addInitScript(() => {
      window.moves = [];
      const original = Element.prototype.animate;
      Element.prototype.animate = function (frames, options) {
        const keys = new Set([frames].flat().flatMap(Object.keys));
        keys.delete('easing');
        window.moves.push((this.id || this.classList[1]) + ': ' + [...keys].sort().join(' '));
        return original.call(this, frames, options);
      };
      let hidden = false;
      Object.defineProperty(document, 'hidden', { get: () => hidden });
      window.look = (visible) => {
        hidden = !visible;
        document.dispatchEvent(new Event('visibilitychange'));
      };
    });
    await page.clock.install();
    return page;
  };
  const page = await open('no-preference'),
    calm = await open('reduce');
  const post = async (path, data) => {
    const reply = await page.request.post(base + path, { data });
    assert.equal(reply.status(), 200, await reply.text());
    return reply.json();
  };
  await post('/api/v1/auth/register', {
    name: 'Barbería Viva',
    slug: 'barberia-viva',
    email: 'viva@example.test',
    password: randomUUID(),
  });
  const agenda = (data) => post('/api/v1/agenda', data);
  await agenda({ action: 'add', name: 'Uno', serviceId: 'corte' });
  const { queue } = await agenda({ action: 'add', name: 'Dos', serviceId: 'corte' });
  const { token } = await post('/api/v1/b/barberia-viva/fila', {
    action: 'join',
    name: 'Ana',
    phone: '8095550100',
    serviceId: 'corte',
    consent: true,
  });
  const both = [page, calm];
  // Adelanta el reloj hasta la próxima consulta y espera a que se pinte.
  const poll = async (fragment) => {
    for (const p of both) await p.clock.runFor(5000);
    for (const p of both) await text(p, '#headline', fragment);
  };
  const moves = (p) => p.evaluate(() => window.moves.splice(0));

  for (const p of both) await p.goto(base + '/b/barberia-viva?t=' + token);
  for (const p of both) await text(p, '#headline', 'Hay 2 antes que tú');
  for (const p of both) assert.deepEqual(await moves(p), [], 'al abrir la página no se mueve nada');

  // Se anota alguien detrás: la página se repinta, pero tu lugar es el mismo.
  const later = await agenda({ action: 'add', name: 'Detrás', serviceId: 'corte' });
  const painted = page.waitForResponse((r) => r.url().endsWith('/estado'));
  await poll('Hay 2 antes que tú');
  await painted;
  // Lo pasan delante de ti: retroceder tampoco se anima.
  await agenda({
    action: 'reorder',
    id: later.queue.at(-1).id,
    direction: 'first',
    revision: later.revision,
  });
  await poll('Hay 3 antes que tú');
  for (const p of both) assert.deepEqual(await moves(p), [], 'tu lugar no mejoró');
  await agenda({ action: 'remove', id: later.queue.at(-1).id });
  await poll('Hay 2 antes que tú');
  for (const p of both) await moves(p);
  await agenda({ action: 'remove', id: queue[0].id });
  await poll('Hay 1 antes que tú');
  assert.deepEqual(await moves(page), ['headline: opacity transform'], 'avanzar mueve el texto');
  assert.deepEqual(await moves(calm), ['headline: opacity'], 'sin movimiento si lo pide');

  // Avanza y le toca con el celular en otra cosa: el aviso espera a que vuelva.
  for (const p of both) await p.evaluate(() => window.look(false));
  await agenda({ action: 'remove', id: queue[1].id });
  await poll('Eres el siguiente');
  await agenda({ action: 'next', chairId: 'principal' });
  await poll('¡Te toca!');
  for (const p of both) assert.deepEqual(await moves(p), [], 'nadie está mirando');
  for (const p of both) await p.evaluate(() => window.look(true));
  assert.deepEqual(await moves(page), ['hero: transform', 'headline: opacity transform']);
  assert.deepEqual(await moves(calm), ['headline: opacity']);
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    'el latido no desborda la página',
  );

  // Al terminar todo queda en su sitio, y volver a mirar no lo repite.
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
  for (const selector of ['.hero', '#headline'])
    assert.deepEqual(
      await page.locator(`#client ${selector}`).evaluate((el) => {
        const { transform, opacity } = getComputedStyle(el);
        return [transform, opacity];
      }),
      ['none', '1'],
    );
  await page.evaluate(() => {
    window.look(false);
    window.look(true);
  });
  assert.deepEqual(await moves(page), []);
  for (const p of both) assert.deepEqual(await p.evaluate(() => window.cspViolations), []);
  assert.deepEqual(errors, []);
});

test('en un celular los campos no acercan la página, los botones no quedan marcados y la muesca no tapa nada', async (t) => {
  const browser = await startBrowser(t);
  if (!browser) return;
  const base = await startServer(t);
  const context = await browser.newContext({
    viewport: { width: 360, height: 740 },
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  const errors = [];
  await observe(page, errors);
  await page.goto(base + '/barbero');
  // El enlace solo acepta minúsculas: el teclado no debe poner la primera letra en mayúscula.
  assert.equal(await page.locator('#register [name=slug]').getAttribute('autocapitalize'), 'none');
  const created = await page.request.post(base + '/api/v1/auth/register', {
    data: {
      name: 'Barbería Móvil',
      slug: 'barberia-movil',
      email: 'movil@example.test',
      password: randomUUID(),
    },
  });
  assert.equal(created.status(), 200);
  await page.goto(base + '/barbero');
  await page.locator('#onboarding').waitFor();
  for (let i = 0; i < 2; i++) await page.getByRole('button', { name: 'Omitir por ahora' }).click();
  await page.getByRole('button', { name: 'Empezar' }).click();
  await page.locator('#onboarding').waitFor({ state: 'hidden' });
  await tab(page, 'Ajustes');
  await page.locator('#serviceSection summary').click();
  await page.locator('#serviceSettings input').first().waitFor();
  // iOS acerca la página al tocar un campo con letra de menos de 16 px.
  assert.deepEqual(
    await page.evaluate(() =>
      [...document.querySelectorAll('input:not([type=checkbox], [type=radio]), select')]
        .map((el) => /** @type {HTMLInputElement | HTMLSelectElement} */ (el))
        .filter((field) => parseFloat(getComputedStyle(field).fontSize) < 16)
        .map((field) => field.name || field.id || field.getAttribute('aria-label')),
    ),
    [],
  );
  for (const name of ['Fila', 'Compartir', 'Resumen', 'Ajustes']) {
    await tab(page, name);
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      name + ' no se desborda en 360 px',
    );
  }
  // Con muesca y barra de inicio, el contenido y las pestañas quedan dentro de la zona segura.
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', {
    insets: { top: 0, left: 47, right: 47, bottom: 34 },
  });
  const safe = await page.evaluate(() => {
    const box = (selector) => document.querySelector(selector).getBoundingClientRect();
    return {
      cover: document
        .querySelector('meta[name=viewport]')
        .getAttribute('content')
        .includes('viewport-fit=cover'),
      brand: box('.brand').left >= 47,
      tabs: box('.panel-tabs').left >= 47 && box('.panel-tabs').right <= innerWidth - 47,
      bottom: box('.panel-tabs').bottom <= innerHeight - 34,
    };
  });
  assert.deepEqual(safe, { cover: true, brand: true, tabs: true, bottom: true });

  await page.goto(base + '/b/barberia-movil');
  const button = page.locator('.join-submit');
  await button.waitFor();
  const color = () => button.evaluate((el) => getComputedStyle(el).backgroundColor);
  const before = await color();
  // Tras un toque el navegador deja :hover puesto; en pantallas táctiles no debe verse.
  await button.hover();
  assert.equal(await color(), before);
  assert.deepEqual(await page.evaluate(() => window.cspViolations), []);
  assert.deepEqual(errors, []);
});

// Cada sistema trae su letra. Verdana ocupa casi lo mismo que la de Linux, bastante más que la de
// Windows: así lo que se sale por una letra ancha se ve en cualquier computadora.
for (const font of ['', 'Verdana, "DejaVu Sans"'])
  test(
    'con datos extremos se lee todo, nada se aplasta y ninguna pantalla se desborda' +
      (font && ' con letra ancha'),
    async (t) => {
      const browser = await startBrowser(t);
      if (!browser) return;
      const base = await startServer(t, 'casos-extremos.mjs');
      const context = await browser.newContext({ viewport: { width: 320, height: 740 } });
      const page = await context.newPage();
      const errors = [];
      await observe(page, errors);
      const open = async (shop, view) => {
        await page.goto(base + '/__casos/' + shop + '/' + view);
        // El selector de casos flota encima de la página: aquí estorba.
        await page.locator('#casos').evaluate((nav) => nav.remove());
        await page
          .locator(view === 'panel' ? '#controls' : '#publicServices li')
          .first()
          .waitFor();
        if (font)
          await page.evaluate((font) => {
            const sheet = new CSSStyleSheet();
            sheet.replaceSync('* { font-family: ' + font + ' !important }');
            document.adoptedStyleSheets = [sheet];
          }, font);
      };
      const fits = async (label) =>
        assert.ok(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          label + ' no se desborda',
        );
      const widths = (selector) =>
        page
          .locator(selector)
          .evaluateAll((all) => [...new Set(all.map((el) => el.getBoundingClientRect().width))]);

      // Cliente: elegir barbero y aceptar el aviso.
      await open('peor', 'cliente');
      await fits('Cliente');
      await text(page, '#publicHours', 'Todos los días · 00:00 a 23:59');
      assert.deepEqual(await widths('.chair-choice input'), [20]);
      assert.deepEqual(await widths('#join input[type=checkbox]'), [20]);
      assert.ok(
        await page.locator('.choice-state').evaluateAll((all) =>
          all.every((state) => {
            const name = state.parentElement.querySelector('strong').getBoundingClientRect();
            return state.getBoundingClientRect().top >= name.bottom;
          }),
        ),
        'el estado va debajo del nombre',
      );
      // «Libre ahora» con espera al lado se contradice: solo sale cuando de verdad puede pasar.
      await open('demo', 'cliente');
      const free = page.locator('.chair-choice', { hasText: 'Yefri' });
      await free.waitFor();
      assert.doesNotMatch(await free.innerText(), /Libre ahora/);
      const agenda = base + '/api/v1/agenda';
      for (const { id } of (await (await page.request.get(agenda)).json()).queue)
        await page.request.post(agenda, { data: { action: 'remove', id } });
      await open('demo', 'cliente');
      assert.match(await free.innerText(), /Libre ahora\s+Sin espera/);

      // Quien ya fue llamado: la promo es texto y el aviso no se estira a todo el ancho.
      await open('peor', 'toca');
      await page.locator('#ownPromo').waitFor();
      assert.doesNotMatch(await page.locator('#ownPromo').getAttribute('class'), /queue-badge/);
      assert.ok(
        await page
          .locator('#ownOnWay')
          .evaluate((badge) => badge.offsetWidth < badge.parentElement.clientWidth * 0.9),
        'el aviso no ocupa todo el ancho',
      );

      // Panel: notas completas, etiquetas cortas y tiempos en horas.
      await open('peor', 'panel');
      await fits('Fila');
      assert.deepEqual(
        await page
          .locator('.turn-note')
          .evaluateAll((all) => all.filter((n) => n.scrollHeight > n.clientHeight + 1).length),
        0,
      );
      const badges = page.locator('#panel-fila .queue-badge.assigned', { hasText: 'NUEVO' });
      assert.deepEqual([...new Set(await badges.allTextContents())], ['NUEVO']);
      await text(page, '#queue li', 'Promo: 15% de descuento');
      await text(page, '#chairs', 'Promo: 15% de descuento');
      await text(page, '#chairs', 'En atención · 5 h 17 min');
      await text(page, '#todaySummary', '1 h 36 min');

      await tab(page, 'Resumen');
      await text(page, '#stats', 'Por barbero · esta semana');
      // Lo máximo que cabe en una semana llena de servicios caros.
      await page
        .locator('.stats-table')
        .last()
        .evaluate((table) => {
          for (const cell of table.querySelectorAll('td:nth-child(3)'))
            cell.textContent = 'RD$ 1,432,100.00';
        });
      await fits('Resumen');
      // Los montos no parten los nombres a mitad de palabra; si no caben, se desliza la tabla.
      assert.equal(
        await page
          .locator('.stats-table td:first-child')
          .first()
          .evaluate((cell) => getComputedStyle(cell).overflowWrap),
        'normal',
      );
      await page.setViewportSize({ width: 360, height: 740 });
      await fits('Resumen a 360 px');
      await page.setViewportSize({ width: 320, height: 740 });

      await tab(page, 'Ajustes');
      await page.locator('#settings').evaluate((form) => {
        for (const section of form.querySelectorAll('details')) section.open = true;
      });
      await fits('Ajustes');
      const inside = (selector) =>
        page.locator(selector).evaluateAll((all) =>
          all.every((row) => {
            const limit = row.closest('details').getBoundingClientRect().right;
            return [...row.querySelectorAll('input')].every(
              (field) => field.getBoundingClientRect().right <= limit - 14,
            );
          }),
        );
      assert.ok(await inside('.hours-row'), 'las horas caben en su tarjeta');
      assert.ok(
        await page.locator('.arrival-row').evaluate((row) => row.scrollWidth <= row.clientWidth),
        '«Quitar automáticamente» cabe en su fila',
      );
      assert.ok((await widths('#serviceSettings input:first-child')).every((width) => width > 220));
      assert.ok((await widths('#chairSettings input:first-child')).every((width) => width > 220));
      assert.deepEqual(
        await page.locator('#serviceSettings input[type=number]').evaluateAll((all) =>
          all
            .map((el) => /** @type {HTMLInputElement} */ (el))
            .filter((field) => field.scrollWidth > field.clientWidth)
            .map((field) => field.value),
        ),
        [],
      );
      // Minutos y precio llevan su título al lado en celular y en la cabecera cuando caben en fila.
      const titles = async () => [
        await page.locator('#serviceHead').isVisible(),
        await page.locator('#serviceSettings .unit span').first().isVisible(),
      ];
      assert.deepEqual(await titles(), [false, true]);
      await page.setViewportSize({ width: 1280, height: 800 });
      assert.deepEqual(await titles(), [true, false]);
      assert.deepEqual(errors, []);
    },
  );
