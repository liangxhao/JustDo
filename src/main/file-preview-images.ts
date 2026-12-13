import { net, session } from 'electron';

import { previewAssetMime } from '../file-preview.js';
import type { ProxyConfig } from '../proxy.js';

export const previewImageLimit = 4 * 1024 * 1024;
const partition = () => session.fromPartition('workspace-remote-images', { cache: false });
const metadataHosts = new Set(['metadata.google.internal', 'metadata.azure.internal', 'instance-data.ec2.internal']);
let proxy: { host: string; port: number; name: string; password: string } | undefined;
let running = 0;
const waiting: (() => void)[] = [];

export async function applyPreviewImageProxy(config: ProxyConfig) {
  const isolated = partition();
  proxy = undefined;
  await isolated.clearAuthCache();
  await isolated.setProxy(config.mode === 'manual' ? {
    mode: 'fixed_servers',
    proxyRules: config.url,
    proxyBypassRules: ['<local>', config.bypass].filter(Boolean).join(','),
  } : { mode: config.mode });
  await isolated.closeAllConnections();
  if (config.mode === 'manual' && config.username && config.password) {
    const endpoint = new URL(config.url);
    proxy = {
      host: endpoint.hostname.replace(/^\[|\]$/g, '').toLowerCase(),
      port: Number(endpoint.port || (endpoint.protocol === 'https:' ? 443 : 80)),
      name: config.username, password: config.password,
    };
  }
}

function allowedTarget(input: string) {
  const url = URL.parse(input);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname) return;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (metadataHosts.has(host) || /^169\.254\.|^fe[89ab][a-f0-9]:|^(?:0*:)*ffff:a9fe:/.test(host) ||
      host === '100.100.100.200' || host === '::ffff:6464:64c8' || host === 'fd00:ec2::254') return;
  url.hash = '';
  return url;
}

function detectedImageMime(bytes: Buffer) {
  const lead = bytes.toString('hex', 0, 8);
  const text = bytes.toString('latin1', 0, 48);
  if (lead === '89504e470d0a1a0a') return 'image/png';
  if (lead.startsWith('ffd8ff')) return 'image/jpeg';
  if (text.startsWith('GIF87a') || text.startsWith('GIF89a')) return 'image/gif';
  if (text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP') return 'image/webp';
  if (text.startsWith('BM')) return 'image/bmp';
  if (lead.startsWith('00000100')) return 'image/x-icon';
  if (text.slice(4, 8) === 'ftyp' && /avi[fs]/.test(text.slice(8))) return 'image/avif';
  if (/^[\s\uFEFF]*(?:(?:<\?xml[\s\S]*?\?>|<!--[\s\S]*?-->)\s*)*<svg(?:\s|>)/iu.test(bytes.toString('utf8', 0, 4096)))
    return 'image/svg+xml';
}

export function localImage(name: string, bytes: Buffer) {
  const known = previewAssetMime(name);
  if (!known?.startsWith('image/') || known !== detectedImageMime(bytes)) return null;
  return 'data:' + known + ';base64,' + bytes.toString('base64');
}

function fetchImage(initial: URL, connected: () => boolean): Promise<string | null> {
  return new Promise(resolve => {
    let redirects = 0;
    let replied = false;
    let proxyAnswered = false;
    const credential = proxy;
    const request = net.request({ url: initial.href, session: partition(), credentials: 'omit', redirect: 'manual' });
    const timer = setTimeout(abort, 12000);
    request.setHeader('Accept', 'image/png,image/jpeg,image/gif,image/webp,image/svg+xml,image/avif,image/*;q=0.8');
    function finish(value: string | null = null) {
      if (replied) return;
      replied = true;
      clearTimeout(timer);
      resolve(value);
    }
    function abort() {
      finish();
      request.abort();
    }
    request.on('login', (auth, respond) => {
      if (proxyAnswered || !connected() || !auth.isProxy || !credential || credential !== proxy ||
          auth.host.replace(/^\[|\]$/g, '').toLowerCase() !== credential.host || auth.port !== credential.port) {
        respond();
        return;
      }
      proxyAnswered = true;
      respond(credential.name, credential.password);
    });
    request.on('redirect', (_code, _method, target) => {
      if (++redirects > 4 || !connected() || credential !== proxy || !allowedTarget(target)) abort();
      else request.followRedirect();
    });
    request.on('error', () => finish());
    request.on('abort', () => finish());
    request.on('response', response => {
      const contentType = response.headers['content-type'];
      const mime = (Array.isArray(contentType) ? contentType[0] : contentType)?.split(';')[0].trim().toLowerCase();
      if (response.statusCode < 200 || response.statusCode >= 300 || (mime && !mime.startsWith('image/') &&
          mime !== 'application/octet-stream') || Number(response.headers['content-length']) > previewImageLimit) {
        abort();
        return;
      }
      let length = 0;
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => {
        length += chunk.length;
        if (length > previewImageLimit || !connected() || credential !== proxy) abort();
        else chunks.push(chunk);
      });
      response.on('end', () => {
        const bytes = Buffer.concat(chunks);
        const detected = detectedImageMime(bytes);
        finish(detected && connected() ? 'data:' + detected + ';base64,' + bytes.toString('base64') : null);
      });
      response.on('error', () => finish());
      response.on('aborted', () => finish());
    });
    request.end();
  });
}

export async function remotePreviewImage(value: string, connected: () => boolean) {
  const target = allowedTarget(value);
  if (!target || !connected() || waiting.length >= 48) return null;
  if (running >= 6) await new Promise<void>(resolve => waiting.push(resolve));
  else running++;
  try {
    return connected() ? await fetchImage(target, connected) : null;
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}
