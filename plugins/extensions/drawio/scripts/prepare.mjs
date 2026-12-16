import { createHash } from 'node:crypto';
import { closeSync, cpSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { build } from 'esbuild';
import { list } from 'tar';

import upstream from '../upstream.json' with { type: 'json' };

const plugin = resolve(import.meta.dirname, '..');
const root = resolve(plugin, '../../..');
const source = `drawio-${upstream.commit}`;
const webapp = `${source}/src/main/webapp/`;
const archive = process.env.DRAWIO_ARCHIVE || join(root, 'cache', 'drawio', source + '.tar.gz');
const sha256 = data => createHash('sha256').update(data).digest('hex');
if (!existsSync(archive)) throw new Error('Missing Draw.io archive. See docs/offline-downloads.md or set DRAWIO_ARCHIVE.');
const bytes = readFileSync(archive);
if (sha256(bytes) !== upstream.archiveSha256) throw new Error('Draw.io archive SHA-256 mismatch');

function customize(path, data) {
  if (path === 'js/app.min.js') {
    return Buffer.concat([data, Buffer.from('\n'), readFileSync(join(plugin, 'editor-bridge.js'))]);
  }
  if (path === 'index.html') {
    const links = '<!-- Local editor: hide external links. -->' +
      '<style>a[href^="https://"],a[href^="http://"]{display:none!important}</style>';
    return Buffer.from(data.toString().replace('</head>', links + '</head>'));
  }
  if (path === 'js/PreConfig.js') {
    return Buffer.from(`// Local editor: use offline fonts and disable remote exports.
window.DRAWIO_CONFIG={defaultFonts:["Arial","Helvetica","Verdana","Times New Roman","Courier New"],fontCss:'',enableCustomFonts:false};
window.EXPORT_URL='';window.PLANT_URL='';window.DRAWIO_GOOGLE_APP_ID='';window.DRAWIO_GOOGLE_CLIENT_ID='';
`);
  }
  return data;
}

async function appWrapper() {
  const result = await build({
    absWorkingDir: plugin,
    entryPoints: ['mcp-app.ts'],
    bundle: true,
    platform: 'browser',
    target: 'chrome134',
    format: 'iife',
    minify: true,
    legalComments: 'eof',
    write: false,
  });
  const script = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  const css = readFileSync(join(plugin, 'mcp-app.css'), 'utf8').replace(/<\/style/gi, '<\\/style');
  const html = Buffer.from(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body>
<div id="toolbar"><span id="title"></span><button id="open" disabled></button><button id="save" disabled></button>
<button id="png" disabled>PNG</button><button id="svg" disabled>SVG</button><button id="undo" hidden disabled></button><span id="status" role="status"></span></div>
<dialog id="restore" aria-labelledby="restore-message"><p id="restore-message"></p><footer><button id="restore-cancel" autofocus></button><button id="restore-diagram"></button></footer></dialog>
<iframe id="editor" title="draw.io" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe><script>${script}</script></body></html>`);
  if (html.length > 2 * 1024 * 1024) throw new Error('Draw.io MCP App wrapper exceeds its UI resource budget');
  return html;
}

const html = await appWrapper();
// Pack only editor resources. Archive names become lookup keys, never filesystem paths.
const output = join(root, 'dist', 'drawio');
mkdirSync(output, { recursive: true });
const temporary = join(output, 'public.pack.tmp');
const fd = openSync(temporary, 'w');
const index = Object.create(null);
const header = Buffer.from('DRAWIO1\n');
let offset = header.length;
let license;
function put(key, data) {
  if (index[key] || data.length > 32 * 1024 * 1024) throw new Error('Invalid editor asset ' + key);
  index[key] = { offset, size: data.length, sha256: sha256(data) };
  writeFileSync(fd, data);
  offset += data.length;
}
function addEntry(entry) {
  if (entry.type !== 'File') return;
  const isLicense = entry.path === source + '/LICENSE';
  if (!isLicense && !entry.path.startsWith(webapp)) return;
  const path = entry.path.slice(webapp.length);
  if (/^(WEB-INF|META-INF)\//.test(path) || path.endsWith('.map')) return;
  const chunks = [];
  entry.on('data', chunk => chunks.push(chunk));
  entry.on('end', () => {
    const original = Buffer.concat(chunks);
    if (isLicense) {
      license = original;
      return;
    }
    put('editor/' + path, customize(path, original));
  });
}

try {
  writeFileSync(fd, header);
  put('app.html', html);
  list({ sync: true, strict: true, onReadEntry: addEntry }).end(bytes);
  if (!license || !index['editor/index.html'] || !index['editor/js/app.min.js'] || !index['editor/js/PreConfig.js']) {
    throw new Error('Draw.io archive is missing editor files or license');
  }
} finally {
  closeSync(fd);
}
renameSync(temporary, join(output, 'public.pack'));
writeFileSync(join(output, 'integrity.json'), JSON.stringify(index));
writeFileSync(join(output, 'LICENSE'), license);
cpSync(join(plugin, 'licenses'), join(output, 'licenses'), { recursive: true });
