import { createHash } from 'node:crypto';
import { closeSync, cpSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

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

// Pack only editor resources. Archive names become lookup keys, never filesystem paths.
const output = join(root, 'dist', 'drawio');
mkdirSync(output, { recursive: true });
const temporary = join(output, 'public.pack.tmp');
const fd = openSync(temporary, 'w');
const index = Object.create(null);
const header = Buffer.from('DRAWIO1\n');
let offset = header.length;
let license;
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
    const key = 'editor/' + path;
    const data = customize(path, original);
    if (index[key] || data.length > 32 * 1024 * 1024) throw new Error('Invalid editor asset ' + path);
    index[key] = { offset, size: data.length, sha256: sha256(data) };
    writeFileSync(fd, data);
    offset += data.length;
  });
}

try {
  writeFileSync(fd, header);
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
