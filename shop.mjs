import { firstChair } from './estimates.mjs';
import { validHours } from './stats.mjs';
/** @type {Omit<import('./types.js').Shop, 'slug' | 'revision'> & { slug: string }} */
export const initial = {
  address: '',
  mapsUrl: '',
  payments: [],
  firstVisitExtra: 5,
  firstVisitMessage: '',
  onboarded: true,
  open: true,
  phone: '',
  name: 'Barbería Turno Listo',
  slug: 'turno-listo',
  duration: 30,
  queue: [],
  current: null,
  notices: [],
  active: {},
  chairs: [firstChair],
  mode: 'shared',
  history: [],
  events: [],
  qrShared: false,
  noShowMinutes: 5,
  autoSkip: false,
  hours: /** @type {import('./types.js').Hours} */ (validHours()),
  services: [
    { id: 'corte', name: 'Corte', minutes: 30 },
    { id: 'corte-barba', name: 'Corte y barba', minutes: 45 },
    { id: 'cejas', name: 'Cejas', minutes: 10 },
  ],
};
/**
 * @param {string} slug
 * @param {string} name
 * @returns {import('./types.js').Shop}
 */
export function newShop(slug, name) {
  // La revisión vive en su propia columna; repository.mjs la agrega al leer.
  return /** @type {import('./types.js').Shop} */ ({ ...structuredClone(initial), slug, name });
}
