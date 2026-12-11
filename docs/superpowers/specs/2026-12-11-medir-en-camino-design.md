# Medir «Voy en camino» — diseño corto

Fecha: 2026-12-11 · Estado: aprobado

## Intención

Saber si «Voy en camino» reduce las ausencias. El barbero ve, por semana, cuántos clientes avisaron, cuántos de esos llegaron y cuántas ausencias hubo sin aviso.

## Metas

- El historial guarda si el cliente había avisado.
- Las estadísticas semanales muestran **Avisaron**, **Llegaron** y **Ausencias sin aviso**.
- El mensaje semanal para WhatsApp lo incluye cuando alguien avisó.

## No metas

- La hora exacta del aviso ni el tiempo que tardan en llegar.
- Conteos de hoy o por barbero.

## Anti-metas

- Ningún dato personal en el historial.
- Una tarjeta llena de ceros para quien todavía no usa la función.

## Enfoques

| Enfoque | Decisión |
|---|---|
| Booleano `onWay` en cada entrada del historial | **Elegido**: mínimo y suficiente para responder la pregunta |
| Guardar la hora del aviso y medir el tiempo de llegada | Descartado: más datos sin necesidad para esta pregunta |

## Comportamiento

- **`record()`** (`estimates.mjs`) agrega `onWay: t.onWay != null` a cada `HistoryEntry`. En una ausencia, el registro ocurre antes de que `resolveNoShow` borre el aviso, así que «avisó y no llegó» queda guardado.
- **`HistoryEntry.onWay?: boolean`.** Las entradas viejas no lo tienen y cuentan como «no avisó».
- **`summarize()`** (`stats.mjs`) devuelve, para la semana (desde el lunes, igual que el resto):
  - `onWayWeek`: entradas con `onWay` y resultado `served` o `no-show`;
  - `onWayArrived`: las de esas que son `served`;
  - `noShowsWithoutNotice`: entradas `no-show` sin `onWay`.
  - Quien avisó y después salió de la fila (`left`) no cuenta en ninguno de los tres: le avisó al barbero, así que no es una sorpresa.
- **El mensaje semanal** agrega «Avisaron que venían: N; llegaron: M.» solo si `onWayWeek > 0`.
- **El panel** (`admin.js`, pestaña de estadísticas) muestra la tarjeta «Voy en camino · esta semana» con las fichas «Avisaron», «Llegaron» y «Ausencias sin aviso», solo si `onWayWeek > 0`.

## Pruebas

- `record` guarda `onWay` en los turnos atendidos y en las ausencias.
- `summarize` cuenta bien un caso mixto: avisó y llegó, avisó y faltó, faltó sin avisar, y avisó y salió de la fila. También revisa el mensaje.
- Sin avisos, el mensaje no cambia y los conteos son 0.
- Prueba de navegador: después de atender al cliente que avisó, la pestaña de estadísticas muestra la tarjeta.
