import { maxMcpExportBytes } from '../../../node/plugins/mcp-ui-export.js';

// The fixed parent document owns only presentation and the constrained guest
// message queue. The service HTML is an opaque-origin child with no preload.
const shell = `<!doctype html>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src about:; child-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline' data:; img-src data:; font-src data:; media-src data:; base-uri 'none'; connect-src 'none'; form-action 'none'; worker-src 'none'">
<meta name="referrer" content="no-referrer">
<style>
html,body{margin:0;width:100%;height:100%;overflow:hidden}
#surface{position:absolute}
iframe{display:block;width:100%;height:100%;border:0}
#header{position:absolute;inset:0 0 auto;display:flex;justify-content:space-between;align-items:stretch;
  pointer-events:none;font:13px system-ui;color:#202124}
#header[hidden]{display:none}
#header[data-theme=dark]{color:#e6e6e6}
#title-lane,#actions{display:flex;height:100%;align-items:center;gap:5px;padding-inline:8px;box-sizing:border-box;
  pointer-events:auto;background:#fff;overflow:hidden}
#header[data-theme=dark] #title-lane,#header[data-theme=dark] #actions{background:#212121}
#title-lane{min-width:0}
#actions{padding-inline:6px;gap:3px;justify-content:flex-end}
#title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}
#app-icon,#app-initials{height:18px;width:18px;object-fit:contain;flex:none}
#app-initials{border-radius:4px;background:color-mix(in srgb,currentColor 12%,transparent);
  display:grid;place-items:center;font-size:9px}
#app-initials[hidden]{display:none}
#notice{opacity:.7;white-space:nowrap}
button{pointer-events:auto;background:transparent;border:0;color:inherit;width:26px;height:26px;display:grid;
  place-items:center;border-radius:5px;padding:5px;flex:none}
button:hover,button:focus-visible{background:color-mix(in srgb,currentColor 12%,transparent)}
button svg{height:16px;width:16px;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
</style>
<body><div id="surface">
  <div id="header" hidden><div id="title-lane"><img id="app-icon" hidden alt=""><span id="app-initials" hidden></span>
    <bdi id="title"></bdi><span id="notice"></span></div><div id="actions"></div></div>
</div><script>
const surface = document.getElementById('surface');
const header = document.getElementById('header');
const titleLane = document.getElementById('title-lane');
const title = document.getElementById('title');
const icon = document.getElementById('app-icon');
const initials = document.getElementById('app-initials');
const actions = document.getElementById('actions');
const notice = document.getElementById('notice');
icon.addEventListener('error', () => { icon.hidden = true; initials.hidden = false; });
const paths = {
  pin: 'M3 4h18v16H3zM15 4v16M5.5 12h6m-2.5-2.5 2.5 2.5-2.5 2.5',
  expand: 'M8 4H4v4m12-4h4v4M4 16v4h4m12-4v4h-4',
  close: 'm6 6 12 12M18 6 6 18'
};
const child = document.createElement('iframe');
child.sandbox = 'allow-scripts';
child.allow = "camera 'none'; microphone 'none'; geolocation 'none'; fullscreen 'none'; clipboard-read 'none'; clipboard-write 'none'";
let waiter;
let stopping;
let currentHeader;
let largeRequest;
let largeMessage;
const largeLimit = ${Math.ceil(maxMcpExportBytes / 3) * 4};
const queue = [];
function exportBlob(part) {
  if (typeof part.blob === 'string' && part.text === undefined && part.blob.length <= largeLimit) return part.blob;
  if (typeof part.text !== 'string' || part.blob !== undefined || part.text.length > ${maxMcpExportBytes}) return;
  const data = new TextEncoder().encode(part.text);
  if (data.length > ${maxMcpExportBytes}) return;
  const chunks = [];
  for (let offset = 0; offset < data.length; offset += 8192)
    chunks.push(String.fromCharCode(...data.subarray(offset, offset + 8192)));
  return btoa(chunks.join(''));
}
function queueMessage(message, priority = false) {
  if (waiter) { waiter(message); waiter = undefined; }
  else if (priority) {
    if (queue.length >= 8 && queue.pop() === largeMessage && largeMessage !== undefined) {
      largeRequest = undefined;
      largeMessage = undefined;
    }
    queue.unshift(message);
  }
  else if (queue.length < 8) queue.push(message);
}
window.receive = () => queue.length ? queue.shift() : new Promise(resolve => { waiter = resolve; });
window.respond = data => {
  if (largeRequest !== undefined && data.id === largeRequest) {
    largeRequest = undefined;
    largeMessage = undefined;
  }
  child.contentWindow.postMessage(data, '*');
};
window.teardown = id => new Promise(resolve => {
  const deadline = setTimeout(() => { stopping = undefined; resolve(); }, 200);
  stopping = { id, done: () => { clearTimeout(deadline); stopping = undefined; resolve(); } };
  window.respond({ jsonrpc: '2.0', id, method: 'ui/resource-teardown', params: {} });
});
window.setViewport = ({ width, height, offsetX, offsetY, theme, chrome }) => {
  surface.style.width = width + 'px';
  surface.style.height = height + 'px';
  surface.style.left = offsetX + 'px';
  surface.style.top = offsetY + 'px';
  header.dataset.theme = theme;
  const next = JSON.stringify(chrome);
  if (currentHeader === next) return;
  currentHeader = next;
  header.hidden = !chrome;
  if (!chrome) return;
  header.style.height = chrome.height + 'px';
  titleLane.style.width = chrome.left + 'px';
  actions.style.width = chrome.right + 'px';
  title.textContent = chrome.title;
  title.title = chrome.title;
  icon.hidden = !chrome.icon;
  initials.hidden = !!chrome.icon;
  initials.textContent = chrome.initials || Array.from(chrome.title.trim()).slice(0, 2).join('').toLocaleUpperCase();
  if (chrome.icon) icon.src = chrome.icon;
  else icon.removeAttribute('src');
  notice.textContent = chrome.notice || '';
  notice.hidden = !chrome.notice;
  actions.replaceChildren();
  for (const { action, label } of chrome.controls) {
    const button = document.createElement('button');
    button.type = 'button';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.dataset.action = action;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', paths[action]);
    svg.append(path);
    button.append(svg);
    button.addEventListener('click', event => {
      if (event.isTrusted) queueMessage({ action }, true);
    });
    actions.append(button);
  }
};
function parse(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const nodes = Array.from(doc.querySelectorAll('script[src],link[rel~="stylesheet"][href],img[src]')).slice(0, 128);
  return { doc, nodes };
}
const attr = node => node.localName === 'link' ? 'href' : 'src';
window.references = html => parse(html).nodes.map(node => ({
  tag: node.localName, path: node.getAttribute(attr(node))
}));
window.mount = (prefix, html, assets) => {
  if (assets.length) {
    const { doc, nodes } = parse(html);
    for (const [index, value] of assets) nodes[index].setAttribute(attr(nodes[index]), value);
    html = doc.documentElement.outerHTML;
  }
  child.srcdoc = prefix + html;
  surface.prepend(child);
};
window.addEventListener('message', event => {
  if (event.origin !== 'null' || event.source !== child.contentWindow) return;
  if (stopping && event.data && event.data.jsonrpc === '2.0' && event.data.id === stopping.id &&
      (Object.hasOwn(event.data, 'result') || Object.hasOwn(event.data, 'error'))) {
    stopping.done();
    return;
  }
  if (queue.length >= 8) return;
  try {
    // Only an explicitly embedded file may exceed the ordinary message limit.
    // Keep at most one such request between the isolated frame and its reply.
    const value = event.data;
    if (value?.method === 'ui/download-file' && value.jsonrpc === '2.0') {
      const file = value.params?.contents;
      const part = file?.[0]?.resource;
      const id = value.id;
      if (!part || file.length !== 1 || file[0].type !== 'resource' ||
          typeof part.uri !== 'string' || part.uri.length > 4096 ||
          typeof part.mimeType !== 'string' || part.mimeType.length > 256 ||
          !(typeof id === 'string' && id.length > 0 && id.length <= 256 || Number.isSafeInteger(id)) ||
          largeRequest !== undefined) return;
      const blob = exportBlob(part);
      if (blob === undefined) return;
      const bounded = JSON.stringify({ jsonrpc: '2.0', id, method: value.method, params: {
        contents: [{ type: 'resource', resource: { uri: part.uri, mimeType: part.mimeType, blob } }]
      } });
      if (bounded.length > largeLimit + 8192) return;
      largeRequest = id;
      largeMessage = bounded;
      queueMessage(bounded);
      return;
    }
    const data = JSON.stringify(event.data);
    if (!data || data.length > 65536) return;
    queueMessage(data);
  } catch { /* cyclic or non-JSON input */ }
});
</script>`;

export const shellURL = 'data:text/html;charset=utf-8;base64,' + Buffer.from(shell).toString('base64');

export function drawioShellURL(editorBase: string) {
  const editorShell = shell.replace('frame-src about:;', `frame-src about: ${editorBase};`)
    .replace('let waiter;', `let waiter;
let editorRequest;
window.callEditor = data => { editorRequest = data.id; window.respond(data); };
window.cancelEditor = id => { if (editorRequest === id) editorRequest = undefined; };`)
    .replace('    const data = JSON.stringify(event.data);', `    if (editorRequest && value?.id === editorRequest && value.jsonrpc === '2.0' &&
        value.method === undefined && (Object.hasOwn(value, 'result') || Object.hasOwn(value, 'error'))) {
      const response = JSON.stringify(value);
      if (response.length <= 3 * 1024 * 1024) {
        editorRequest = undefined;
        queueMessage(response, true);
      }
      return;
    }
    const data = JSON.stringify(event.data);`);
  return 'data:text/html;charset=utf-8;base64,' + Buffer.from(editorShell).toString('base64');
}
