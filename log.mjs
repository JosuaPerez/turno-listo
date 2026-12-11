// Registro estructurado en una línea JSON, legible en la consola de Node y en los logs de Workers.
// Nunca pases nombres, teléfonos, tokens ni cuerpos de solicitud en el contexto.
const cut = (value, limit) => String(value ?? '').slice(0, limit);
export function errorDetails(error) {
  if (!(error instanceof Error)) return { message: cut(error, 300) };
  const details = {
    name: error.name,
    message: cut(error.message, 300),
    stack: cut(error.stack, 2000),
  };
  if (error.cause !== undefined)
    details.cause = cut(
      error.cause instanceof Error ? error.cause.name + ': ' + error.cause.message : error.cause,
      300,
    );
  return details;
}
export function logEvent(level, event, context = {}, error) {
  /** @type {Record<string, unknown>} */
  const entry = { level, event, time: new Date().toISOString(), ...context };
  if (error !== undefined) entry.error = errorDetails(error);
  try {
    (level === 'error' ? console.error : console.warn)(JSON.stringify(entry));
  } catch {}
}
