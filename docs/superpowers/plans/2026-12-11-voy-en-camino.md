# Voy en camino Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** El cliente que está por pasar avisa «Voy en camino» desde la página de su turno, y el barbero ve «En camino» en la fila y en el sillón.

**Architecture:**
- Nueva acción pública `on-way` en `actions.mjs`, con el mismo token que `leave`. Marca `onWay` en el turno.
- `publicView` expone `own.onWay`. El panel recibe el campo solo, porque `adminView` copia los turnos sin el token.
- La interfaz son un botón en «Mi turno» (`client.js` + `index.html`) y una etiqueta `queue-badge` en `admin.js`.

**Tech Stack:**
- Node 22.13+ sin dependencias de ejecución, Cloudflare Worker con D1.
- JS con JSDoc revisado por TypeScript en modo estricto.
- `node --test` y Playwright.

**Spec:** `docs/superpowers/specs/2026-12-11-voy-en-camino-design.md`

## Global Constraints

- Nadie pierde su lugar ni recibe penalización por no confirmar.
- Ningún dato personal nuevo; `onWay` es solo una marca de tiempo y desaparece con el turno.
- Textos exactos:
  - botón «Voy en camino»;
  - confirmación «Avisaste que vas en camino»;
  - etiqueta del panel «En camino».
- Antes de cada commit deben pasar:
  - `npm run format:check`
  - `npm run lint`
  - `npm run typecheck`
  - `node build.mjs`
  - `TURNO_REQUIRE_BROWSER=1 node --test`
- Los módulos nuevos del servidor deben seguir el formato de import de una línea que acepta `build.mjs`. Este plan no crea módulos nuevos.

## Review Focus

- Un turno ya en el sillón (`started`) que manda `on-way` recibe `409` y no se marca.
- Después de `leave` o `erase`, el mismo token recibe `409` en `on-way`.
- Si mandan a un ausente al final con `no-show` + `back`, vuelve a la fila sin `onWay`, y su página vuelve a mostrar el botón.
- Repetir `on-way` mantiene la primera hora y responde `200`, sin error al tocar dos veces.
- `next` conserva `onWay` al pasar el turno a activo (lo prueba Task 1). `reorder` y `reassign` mueven el mismo objeto o solo cambian `chairId`, así que también lo conservan; la revisión final debe confirmarlo leyendo el código.

---

### Task 1: Acción `on-way` en el servidor

**Files:**
- Modify: `types.d.ts`: agregar `onWay?: number` a `Ticket` (con comentario: hora en que el cliente avisó que va en camino), y `onWay?: boolean` a `OwnTicketView`.
- Modify: `actions.mjs`: función `onWay` y registro en `publicActions`.
- Modify: `queue.mjs:resolveNoShow`: sacar también `onWay` en la desestructuración de `back`.
- Modify: `views.mjs:publicView`: `own.onWay = mine.onWay != null` dentro del `Object.assign` que ya agrega `firstVisit` y `note`.
- Modify: `docs/api.md:24` y `:54`: listar `on-way` junto a `leave`, explicar que vale en espera o llamado sin empezar, y que repetirla no cambia nada.
- Test: `test/turno.test.mjs`, dentro del test que ya define `req`, `admin` y `join` para la barbería `acciones` (cerca de la línea 1290).

**Interfaces:**
- Produces: la acción `{ action: 'on-way' }` en `POST /api/v1/b/{slug}/fila`, con `X-Turno-Token`. Responde el estado público con `own.onWay: true`. En el panel, cada turno de `queue[]` y de `active{}` trae `onWay?: number`.

- [ ] **Step 1: Write the failing tests**

En el test de `acciones`, después del bloque de `leave` (Ana sigue en la fila, Pedro salió):

```js
const onWay = (token) => req('/api/b/acciones/fila', { token, body: { action: 'on-way' } });
assert.equal((await onWay(pedro.data.token)).status, 409); // ya salió
assert.equal((await req('/api/b/acciones/fila', { body: { action: 'on-way' } })).status, 409);
const marked = await onWay(ana.data.token);
assert.equal(marked.status, 200);
assert.equal(marked.data.own.onWay, true);
const panel = async () => (await req('/api/agenda', { session })).data; // GET del panel
const stamp = (await panel()).queue[0].onWay;
assert.equal(typeof stamp, 'number');
assert.equal((await onWay(ana.data.token)).status, 200);
assert.equal((await panel()).queue[0].onWay, stamp); // repetir no cambia la hora
```

Después de `const called = await admin('next', …)`:
- `called.data.active.principal.onWay` sigue siendo `stamp`.
- `onWay(ana.data.token)` en estado llamado responde `200`.

Antes de que el test termine:
- marca una ausencia con `admin('no-show', { id, chairId: 'principal', disposition: 'back' })`;
- revisa que `queue.at(-1).onWay === undefined`;
- revisa que el estado público de Ana tiene `own.onWay === false`.

Agrega también un caso aparte:
- `admin('start', …)` sobre un turno llamado y luego `on-way` con su token → `409`.

Ajusta los ids reales a la secuencia del test existente; si el flujo actual no deja a Ana disponible para estos pasos, usa a otro cliente con `join`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/turno.test.mjs`
Expected: FAIL en las aserciones nuevas con `Acción desconocida.`

- [ ] **Step 3: Implement `onWay(s, input, ctx)` in `actions.mjs`**

Usa la misma firma JSDoc que `leave`.
- Busca el turno con `ctx.token`: primero en `s.queue`, luego en `activeTickets(s)` con `!t.started`.
- Sin turno, devuelve `notWaiting()`.
- Con turno, hace `t.onWay ??= Date.now()`.
- No llama a `queueEvent` ni a `record`.

Regístrala como `'on-way': onWay` en `publicActions`. Aplica también los cambios de `types.d.ts`, `queue.mjs`, `views.mjs` y `docs/api.md` listados arriba.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/turno.test.mjs && npm run typecheck && node build.mjs`
Expected: todas pasan y el build no falla.

- [ ] **Step 5: Commit**

```bash
git add types.d.ts actions.mjs queue.mjs views.mjs docs/api.md test/turno.test.mjs
git commit -m "Agrega la acción on-way para que el cliente avise que va en camino"
```

### Task 2: Botón del cliente y etiqueta del panel

**Files:**
- Modify: `index.html:19`: dentro de `#own`, después de `#ownBarber`, agregar `<div class="actions" id="ownOnWayActions" hidden><button id="onWay">Voy en camino</button></div><p id="ownOnWay" class="queue-badge assigned" hidden>Avisaste que vas en camino</p>`.
- Modify: `client.js`:
  - en `publicRender`, decidir qué se ve;
  - en `startClient`, el `onclick`;
  - agregar `s.own?.onWay` a `publicStamp`, para que el cambio se pinte al consultar.
- Modify: `admin.js`:
  - en `renderQueue`, agregar a `heading` un `element('span', 'En camino', 'queue-badge')` si `t.onWay`;
  - en `renderChairs`, lo mismo en la tarjeta si `!t.started && t.onWay`, junto a `newBadge`.
- Test: `test/turno.browser.test.mjs`, flujo principal, cerca de la línea 455.

**Interfaces:**
- Consumes: de Task 1, `own.onWay: boolean` en `PublicView` y `onWay?: number` en los turnos de `AdminView`.

- [ ] **Step 1: Write the failing browser test**

Va justo después de `await text(barber, '#queue', 'Cliente Prueba');`:

```js
await client.getByRole('button', { name: 'Voy en camino' }).click();
await text(client, '#ownOnWay', 'Avisaste que vas en camino');
assert.equal(await client.locator('#onWay').isVisible(), false);
await text(barber, '#queue', 'En camino');
```

Más adelante, cuando el barbero llama al cliente (`¡Te toca!`), agrega:
- `await text(barber, '#chairs', 'En camino')`.

En el cliente `second`, después de `Posición 1`, agrega:
- `assert.equal(await second.locator('#onWay').isVisible(), true)`. Es el segundo cliente de la fila, así que está entre los dos primeros.

- [ ] **Step 2: Run test to verify it fails**

Run: `TURNO_REQUIRE_BROWSER=1 node --test test/turno.browser.test.mjs`
Expected: FAIL esperando el botón «Voy en camino».

- [ ] **Step 3: Implement the client and panel rendering**

En `publicRender`, el botón (`#ownOnWayActions`) se ve si:
- no hay `own.onWay`;
- y además `own.status === 'called'`, o bien `own.status === 'waiting'` y (`own.range[0] <= 15` o `own.position <= 2`).

`#ownOnWay` se ve cuando `own.onWay`. Sin `own`, ambos quedan ocultos.

`$('onWay').onclick = () => publicChange({ action: 'on-way' })`.

- [ ] **Step 4: Run all checks**

Run: `npm run format && npm run lint && npm run typecheck && node build.mjs && TURNO_REQUIRE_BROWSER=1 node --test`
Expected: todo pasa; 31 pruebas o las mismas más las nuevas, sin fallas.

- [ ] **Step 5: Commit**

```bash
git add index.html client.js admin.js test/turno.browser.test.mjs
git commit -m "Muestra «Voy en camino» al cliente y «En camino» al barbero"
```
