import { mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Script } from 'node:vm';

const html = JSON.stringify(readFileSync('index.html', 'utf8'));
const landing = JSON.stringify(readFileSync('landing.html', 'utf8'));
/** @type {(type: string, path: string) => [string, string]} */
const asset = (type, path) => [type, readFileSync(path, 'utf8')];
const assets = JSON.stringify({
  '/manifest.webmanifest': asset('application/manifest+json', 'manifest.webmanifest'),
  '/offline.html': asset('text/html', 'offline.html'),
  '/assets/icon-192.png': ['image/png', readFileSync('icon-192.png').toString('base64'), true],
  '/assets/icon-512.png': ['image/png', readFileSync('icon-512.png').toString('base64'), true],
  '/assets/icon-maskable-512.png': [
    'image/png',
    readFileSync('icon-maskable-512.png').toString('base64'),
    true,
  ],
  '/assets/favicon.svg': asset('image/svg+xml', 'favicon.svg'),
  '/assets/app.js': asset('text/javascript', 'app.js'),
  '/assets/shared.js': asset('text/javascript', 'shared.js'),
  '/assets/client.js': asset('text/javascript', 'client.js'),
  '/assets/admin.js': asset('text/javascript', 'admin.js'),
  '/assets/qrcode.js': asset('text/javascript', 'vendor/qrcode.js'),
  '/assets/app.css': asset('text/css', 'app.css'),
});
const swSource = readFileSync('sw.js', 'utf8');
const swVersion = createHash('sha256')
  .update(swSource)
  .update(html)
  .update(landing)
  .update(assets)
  .digest('hex')
  .slice(0, 16);
const sw = JSON.stringify(swSource.replace('__BUILD__', swVersion));
const modules = [
  'log',
  'estimates',
  'notifications',
  'stats',
  'http',
  'shop',
  'auth',
  'repository',
  'security',
  'password-reset',
  'queue',
  'views',
  'settings',
  'actions',
  'maintenance',
  'api',
];
const identifiers = /^[A-Za-z_$][\w$]*$/;
/** @param {string} list */
function names(list) {
  const result = list.split(',').map((v) => v.trim());
  if (result.length > 1 && result.at(-1) === '') result.pop(); // coma final de Prettier
  if (!result.every((v) => identifiers.test(v)) || new Set(result).size !== result.length)
    throw Error('Lista de nombres inválida: ' + list);
  return result;
}
/**
 * Une los módulos del servidor en un solo archivo para el Worker, en el orden dado.
 * @param {string[]} namesInOrder
 * @param {(module: string) => string} read
 */
export function bundle(namesInOrder, read) {
  /** @type {Map<string, Set<string>>} */
  const known = new Map();
  return namesInOrder
    .map((module) => {
      if (!/^[a-z][a-z0-9-]*$/.test(module) || known.has(module))
        throw Error('Nombre de módulo inválido: ' + module);
      /** @type {Set<string>} */
      const exported = new Set(),
        /** @type {string[]} */
        code = [];
      /** @param {string} name */
      const addExport = (name) => {
        if (exported.has(name)) throw Error('Exportación duplicada en ' + module + ': ' + name);
        exported.add(name);
      };
      // Prettier parte las listas largas de import/export en varias líneas: se juntan en una.
      const source = read(module).replace(
        /^(import|export) \{([^}]*)\}/gm,
        (_, /** @type {string} */ keyword, /** @type {string} */ list) =>
          keyword + ' {' + list.replace(/\s+/g, ' ') + '}',
      );
      for (const line of source.split(/\r?\n/)) {
        if (line.startsWith('import ')) {
          const match = line.trim().match(/^import \{([^}]+)\} from '\.\/([\w-]+)\.mjs';$/);
          if (!match || !known.has(match[2]))
            throw Error('Importación no compatible o fuera de orden en ' + module + ': ' + line);
          const imports = names(match[1]);
          if (imports.some((name) => !known.get(match[2])?.has(name)))
            throw Error('Importación sin exportación en ' + module + ': ' + line);
          code.push('const {' + imports.join(',') + '}=__' + match[2].replaceAll('-', '_') + ';');
        } else if (line.startsWith('export ')) {
          const list = line.trim().match(/^export \{([^}]+)\};$/);
          if (list) {
            names(list[1]).forEach(addExport);
            continue;
          }
          const declaration = line.slice(7);
          const match = declaration.match(
            /^(?:async function|function|const|class) ([A-Za-z_$][\w$]*)\b/,
          );
          if (!match) throw Error('Exportación no compatible en ' + module + ': ' + line);
          addExport(match[1]);
          code.push(declaration);
        } else code.push(line);
      }
      const block =
        'const __' +
        module.replaceAll('-', '_') +
        '=(()=>{\n' +
        code.join('\n') +
        '\nreturn Object.freeze({' +
        [...exported].join(',') +
        '});\n})();\n';
      new Script(block, { filename: module + '.bundle.js' });
      known.set(module, exported);
      return block;
    })
    .join('\n');
}
const api = bundle(modules, (name) => readFileSync(name + '.mjs', 'utf8'));
const worker =
  'const html=' +
  html +
  ', landing=' +
  landing +
  ', assets=' +
  assets +
  ', sw=' +
  sw +
  ';\n' +
  String.raw`
async function handle(request,env,ctx){
  const path=new URL(request.url).pathname;
  if(path==='/favicon.ico')return new Response(null,{status:308,headers:{Location:'/assets/favicon.svg'}});
  if(path==='/sw.js')return new Response(sw,{headers:{'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'no-cache','Service-Worker-Allowed':'/'}});
  if(Object.hasOwn(assets,path)){
    const [type,body,binary]=assets[path];
    return new Response(binary?Uint8Array.from(atob(body),c=>c.charCodeAt(0)):body,{headers:{'Content-Type':binary?type:type+'; charset=utf-8'}});
  }
  if(path==='/')return new Response(landing,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}});
  if(path==='/barbero'||path==='/restablecer'||/^\/b\/[a-z0-9-]+$/.test(path))return new Response(html,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}});
  return __api.route(request,__repository.repository(env.DB),{...env,TURNO_RUNTIME:'worker'},request.headers.get('CF-Connecting-IP')||'unknown',ctx.waitUntil.bind(ctx));
}
export default {
  async fetch(request,env,ctx){
    let response;
    try{response=await handle(request,env,ctx);}
    catch(error){
      const path=new URL(request.url).pathname;
      __log.logEvent('error','request_failed',{method:request.method,path},error);
      response=__http.withApiHeaders(path,__http.fail('No pudimos completar la solicitud.',500));
    }
    return __security.secureResponse(response,true);
  },
  scheduled(controller,env,ctx){
    ctx.waitUntil(__api.maintain(__repository.repository(env.DB),env).catch(error=>__log.logEvent('error','maintenance_failed',{},error)));
  }
};
`;
mkdirSync('dist/server', { recursive: true });
mkdirSync('dist/.openai', { recursive: true });
writeFileSync('dist/server/index.js', api + '\n' + worker);
copyFileSync('.openai/hosting.json', 'dist/.openai/hosting.json');
