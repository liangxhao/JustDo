import { net, session } from 'electron';

import { previewAssetMime } from '../../../shared/preview/file-preview.js';
import type { ProxyConfig } from '../../../shared/network/proxy.js';
import { detectedImageMime, remoteImageTarget } from '../../core/network/remote-image.js';

export const previewImageLimit = 4 * 1024 * 1024;
const partition = () => session.fromPartition('workspace-remote-images', { cache: false });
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
      if (++redirects > 4 || !connected() || credential !== proxy || !remoteImageTarget(target)) abort();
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
  const target = remoteImageTarget(value);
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
