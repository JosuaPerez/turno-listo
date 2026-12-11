// Genera las claves del Worker de demostración, las guarda en .data/cloudflare-secretos.json
// (git-ignorado) y las sube con Wrangler. Si el archivo ya existe, reutiliza sus valores:
// cambiar TURNO_PASSWORD_PEPPER bloquearía todas las cuentas.
// Uso: node cloudflare-secrets.mjs https://<worker>.<subdominio>.workers.dev
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { execSync } from 'node:child_process';

const secretsFile = '.data/cloudflare-secretos.json';
const upload = '.data/cloudflare-secretos-subida.json';

const origin = process.argv[2];
if (!origin || !/^https:\/\/[a-z0-9.-]+$/.test(origin))
  throw Error('Indica el origen HTTPS del Worker, sin barra final.');

const random = () => randomBytes(32).toString('base64url');
/** @type {Record<string, string>} */
const saved = existsSync(secretsFile) ? JSON.parse(readFileSync(secretsFile, 'utf8')) : {};
/** @type {Record<string, string>} */
const secrets = {
  ...saved,
  TURNO_PASSWORD_PEPPER: saved.TURNO_PASSWORD_PEPPER ?? random(),
  TURNO_RATE_SALT: saved.TURNO_RATE_SALT ?? random(),
  TURNO_MAINTENANCE_KEY: saved.TURNO_MAINTENANCE_KEY ?? random(),
  TURNO_INVITE: saved.TURNO_INVITE ?? 'demo-' + randomBytes(6).toString('hex'),
  TURNO_PUBLIC_ORIGIN: origin,
};
mkdirSync('.data', { recursive: true });
writeFileSync(secretsFile, JSON.stringify(secrets, null, 2));

// Solo las variables del servidor; los datos de la cuenta de muestra no se suben.
const { DEMO_SLUG, DEMO_EMAIL, DEMO_PASSWORD, ...server } = secrets;
writeFileSync(upload, JSON.stringify(server));
try {
  execSync(`npx -y wrangler@4 secret bulk ${upload}`, { stdio: ['ignore', 'inherit', 'inherit'] });
} finally {
  rmSync(upload);
}
console.log('Claves guardadas en ' + secretsFile + '. Respáldalo en un lugar seguro.');
