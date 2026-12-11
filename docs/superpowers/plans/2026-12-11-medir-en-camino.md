# Medir «Voy en camino» Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** El barbero ve por semana cuántos avisaron, cuántos de esos llegaron y cuántas ausencias hubo sin aviso.

**Architecture:**
- `record()` guarda `onWay` como booleano en el historial.
- `summarize()` agrega tres conteos semanales y una frase al mensaje.
- El panel pinta una tarjeta solo si alguien avisó.

**Tech Stack:** Node 22 sin dependencias, JS con JSDoc y TypeScript estricto, `node --test` y Playwright.

**Spec:** `docs/superpowers/specs/2026-12-11-medir-en-camino-design.md`

## Global Constraints

- Nada personal en el historial.
- Textos exactos:
  - título de la tarjeta: «Voy en camino · esta semana»;
  - fichas: «Avisaron», «Llegaron», «Ausencias sin aviso»;
  - frase del mensaje: «Avisaron que venían: N; llegaron: M.»
- Antes de cada commit deben pasar:
  - `npm run format:check`
  - `npm run lint`
  - `npm run typecheck`
  - `node build.mjs`
  - `TURNO_REQUIRE_BROWSER=1 node --test`

## Review Focus

- Entradas viejas sin `onWay` cuentan como «no avisó» y no rompen el cálculo (lo prueba Task 1).
- Un `left` con aviso no cuenta en ningún conteo (lo prueba Task 1).
- Las entradas de la semana anterior (antes del lunes) no cuentan (lo prueba Task 1).
- Sin avisos en la semana no aparecen ni la tarjeta ni la frase.
- Una ausencia mandada al final y luego atendida produce dos entradas: `no-show` con `onWay: true` y `served` con `onWay: false`, porque el aviso se borró. Así se ve en las cuentas.

---

### Task 1: Historial y resumen semanal

**Files:**
- Modify: `types.d.ts` (`HistoryEntry.onWay?: boolean`), `estimates.mjs:record`, `stats.mjs:summarize`
- Test: `test/turno.test.mjs`, un test nuevo que llama directo a `record` y `summarize` sobre una barbería de `newShop`.

**Interfaces:**
- Produces: `summarize(s, now)` devuelve además `onWayWeek: number`, `onWayArrived: number` y `noShowsWithoutNotice: number`.

- [ ] **Step 1: Write the failing test.** Con `now` fijo, un martes:
  - con `record`, crea:
    - un `served` con aviso;
    - un `no-show` con aviso;
    - un `no-show` sin aviso;
    - un `left` con aviso;
    - un `served` con aviso del domingo anterior;
  - agrega a mano una entrada vieja sin el campo `onWay`, de tipo `no-show`;
  - aserciones:
    - `onWayWeek === 2`
    - `onWayArrived === 1`
    - `noShowsWithoutNotice === 2`
    - el mensaje incluye «Avisaron que venían: 2; llegaron: 1.»
    - `s.history[0].onWay === true`
  - en otra barbería sin avisos, el mensaje no incluye «Avisaron» y los tres conteos son 0.
- [ ] **Step 2:** `node --test test/turno.test.mjs` → FAIL en `onWayWeek` (`undefined`).
- [ ] **Step 3:** Implementarlo.
- [ ] **Step 4:** `node --test test/turno.test.mjs && npm run typecheck` → PASS.
- [ ] **Step 5:** Commit «Cuenta en las estadísticas quién avisó que venía y quién llegó».

### Task 2: Tarjeta en el panel

**Files:**
- Modify: `admin.js:renderMetrics`
- Test: `test/turno.browser.test.mjs`

**Interfaces:**
- Consumes: de Task 1, `stats.onWayWeek`, `stats.onWayArrived` y `stats.noShowsWithoutNotice`.

- [ ] **Step 1: Write the failing test.** Después de que el barbero atiende al cliente que avisó, en la pestaña de estadísticas `#stats` debe contener «Voy en camino · esta semana» y «Llegaron». Elige un punto del flujo donde ese turno ya esté atendido. Si el flujo actual no termina ningún corte sin capturas, agrega «Terminar corte».
- [ ] **Step 2:** `TURNO_REQUIRE_BROWSER=1 node --test test/turno.browser.test.mjs` → FAIL.
- [ ] **Step 3:** Si `stats.onWayWeek > 0`, agrega a `#stats` una `section.card` con un `h3` y una `div.stats-tiles` con las tres fichas, usando `tile()`.
- [ ] **Step 4:** Todos los chequeos de Global Constraints → PASS.
- [ ] **Step 5:** Commit «Muestra la tarjeta «Voy en camino» en las estadísticas».
