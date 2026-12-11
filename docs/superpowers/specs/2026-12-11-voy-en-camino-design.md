# Voy en camino — diseño corto

Fecha: 2026-12-11 · Estado: aprobado

## Intención

En una fila por llegada, el barbero se entera de que alguien no viene solo cuando vence el plazo de llegada. Con esto, el cliente que está por pasar avisa que va en camino. El barbero ve quién confirmó y puede decidir mejor a quién esperar.

Ataca el mismo problema que el depósito de otras apps (la gente que se anota y no llega), pero sin cobrar. Stripe no acepta negocios en República Dominicana, y una pasarela local es un proyecto mucho mayor.

## Metas

- El cliente puede avisar «Voy en camino» desde la página de su turno cuando está por pasar.
- El barbero ve la etiqueta «En camino» en la fila y en el sillón.

## No metas

- Estadísticas de cuántos confirmaron y llegaron (puede venir después).
- Confirmar respondiendo por WhatsApp.

## Anti-metas

- Nadie pierde su lugar ni recibe una penalización por no confirmar. Mucha gente tiene mala señal o no mira el celular.
- No se guarda ningún dato personal nuevo ni por más tiempo.

## Enfoques

| Enfoque | Qué implica | Decisión |
|---|---|---|
| A. Botón en la página del turno | Usa la página personal y las acciones públicas con token que ya existen. Sin dependencias nuevas. | **Elegido** |
| B. Responder «1» por WhatsApp | Requiere webhooks de Meta y solo sirve con avisos automáticos. | Descartado |
| C. A + quitar de la fila a quien no confirme | Castiga a quien no ve el celular; choca con las anti-metas. | Descartado |

## Comportamiento

**Cliente** (vista pública, `client.js`):
- El botón «Voy en camino» aparece en «Tu turno» cuando:
  - está en espera y le faltan unos 15 minutos (`range[0] <= 15`) o está entre los dos primeros;
  - o ya lo llamaron (`called`) y todavía no empezó el corte.
- Al tocarlo, el botón se reemplaza por el texto «Avisaste que vas en camino».
- No aparece en el sillón (`serving`) ni si ya avisó.

**Barbero** (panel, `admin.js`):
- Etiqueta «En camino» en la fila de espera y en la tarjeta del sillón mientras espera la llegada.
- Sin confirmación no se muestra nada.

**Servidor:**
- Nueva acción pública `on-way` en `POST /b/{slug}/fila`, con `X-Turno-Token` como `leave`.
  - Busca el turno del token en la fila o entre los activos que aún no empezaron.
  - Guarda `t.onWay = Date.now()` solo la primera vez; repetirla no cambia nada.
  - Sin turno válido responde `409`, igual que `leave` (`notWaiting`).
- `Ticket.onWay?: number` en `types.d.ts`.
- `publicView` agrega `own.onWay: boolean`. `adminView` ya incluye el campo porque copia los turnos sin el token.
- Si el barbero marca ausencia y manda al cliente al final, se borra `onWay`: ese aviso ya no vale.
- El campo desaparece con el turno, igual que los demás datos.

## Pruebas

- **Servidor:**
  - `on-way` sin token responde `409`;
  - con token marca el turno, y repetirla no cambia la hora;
  - en un turno llamado también funciona;
  - una ausencia que manda al final la borra.
- **Navegador (Playwright):**
  - el cliente cerca del frente ve el botón, lo toca y ve el texto de confirmación;
  - el panel muestra «En camino».
- Actualizar `docs/api.md` con la acción nueva.

## Queda a criterio de quien lo construya

- El texto exacto y el estilo de la etiqueta. Reusar `queue-badge`.
- El lugar exacto del botón dentro de «Tu turno».
