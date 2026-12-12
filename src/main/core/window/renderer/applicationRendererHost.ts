import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';

import { readAppAsset } from '../../../plugins/app/assets';
import { buildApplicationContentSecurityPolicy, inlineApplicationScriptHashes } from './applicationContentSecurityPolicy';

const LOOPBACK_HOST = '127.0.0.1';
export const SESSION_DIAGRAM_DOCUMENT = 'session-diagram.html';
export const REPAIR_MODE_DOCUMENT = 'repair-mode.html';
const REPAIR_MODE_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'none'",
  "worker-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');
export const SESSION_DIAGRAM_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src data: blob:",
  "font-src 'self'",
  "connect-src 'none'",
  "worker-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');
const MAX_ASSET_BYTES = 64 * 1024 * 1024;
const MAX_ASSETS = 4096;
const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
};
const ASSET_EXTENSIONS = new Set([
  '.js',
  '.mjs',
  '.css',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.svg',
  '.webp',
  '.avif',
  '.ico',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.wasm',
]);

type PackagedAssetMetadata = {
  absolutePath: string;
  size: number;
  modifiedAt: number;
};
type PackagedAsset = PackagedAssetMetadata & { digest: string };

export type ApplicationRendererHost = {
  origin: string;
  url: string;
  close: () => Promise<void>;
};

const isWithinRoot = (root: string, candidate: string): boolean => {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

const allowedPackagedAsset = (relative: string): boolean => {
  const segments = relative.split('/');
  if (
    segments.some(
      segment =>
        !segment || segment.startsWith('.') || /[\\:%?#\u0000-\u001f\u007f]/u.test(segment),
    )
  )
    return false;
  if (
    ['index.html', 'storage-maintenance.html', 'image-preview.html', 'workspace.html', 'widget-viewer.html', 'embed-viewer.html', SESSION_DIAGRAM_DOCUMENT, REPAIR_MODE_DOCUMENT].includes(relative)
  )
    return true;
  const extension = path.extname(relative).toLowerCase();
  if (segments[0] === 'assets') return ASSET_EXTENSIONS.has(extension);
  return false;
};

/** Decode before checking segments so URL normalization cannot hide traversal. */
const requestAssetPath = (rawUrl: string | undefined): string | null => {
  if (
    !rawUrl ||
    rawUrl.length > 2048 ||
    !rawUrl.startsWith('/') ||
    rawUrl.startsWith('//') ||
    rawUrl.includes('#')
  )
    return null;
  try {
    const queryIndex = rawUrl.indexOf('?');
    const pathname = queryIndex === -1 ? rawUrl : rawUrl.slice(0, queryIndex);
    if (queryIndex !== -1) {
      const query = new URLSearchParams(rawUrl.slice(queryIndex + 1));
      if (
        !['/workspace.html', '/widget-viewer.html', '/embed-viewer.html'].includes(pathname) ||
        [...query].length !== 1 ||
        !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/iu.test(
          (pathname === '/workspace.html'
            ? query.get('generation') ?? query.get('surface')
            : query.get('mount')) ?? '',
        )
      )
        return null;
    }
    if (/%(?:2f|5c)/iu.test(pathname)) return null;
    const decoded = decodeURIComponent(pathname);
    const relative = decoded === '/' ? 'index.html' : decoded.slice(1);
    return allowedPackagedAsset(relative) ? relative : null;
  } catch {
    return null;
  }
};

const digestAsset = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

const readPackagedAsset = async (
  root: string,
  asset: PackagedAssetMetadata & { digest?: string },
): Promise<Buffer> => {
  const assertCurrent = async (): Promise<void> => {
    if (
      (await realpath(root)) !== root ||
      (await realpath(asset.absolutePath)) !== asset.absolutePath
    ) {
      throw new Error('Packaged asset path changed');
    }
    const stats = await lstat(asset.absolutePath);
    if (
      !isWithinRoot(root, asset.absolutePath) ||
      !stats.isFile() ||
      stats.isSymbolicLink() ||
      stats.size !== asset.size ||
      stats.mtimeMs !== asset.modifiedAt
    ) {
      throw new Error('Packaged asset changed');
    }
  };
  await assertCurrent();
  // Electron's ASAR-aware readFile supports packaged virtual assets; raw fd APIs do not.
  const bytes = await readFile(asset.absolutePath);
  await assertCurrent();
  if (
    bytes.byteLength !== asset.size ||
    (asset.digest !== undefined && digestAsset(bytes) !== asset.digest)
  )
    throw new Error('Packaged asset changed');
  return bytes;
};

const resolvePackagedRendererRoot = async (directory: string): Promise<string> => {
  const absolute = path.resolve(directory);
  const rootStats = await lstat(absolute);
  if (!rootStats.isDirectory() || rootStats.isSymbolicLink())
    throw new Error('Invalid packaged renderer directory');
  return realpath(absolute);
};

/** The neutral bootstrap is a single local document and does not need an HTTP host. */
export async function readPackagedStartupDocument(directory: string): Promise<string> {
  const root = await resolvePackagedRendererRoot(directory);
  const absolutePath = path.join(root, 'startup-bootstrap.html');
  const stats = await lstat(absolutePath);
  if (!stats.isFile() || stats.isSymbolicLink() || stats.size > MAX_ASSET_BYTES)
    throw new Error('Invalid packaged startup document');
  const bytes = await readPackagedAsset(root, { absolutePath, size: stats.size, modifiedAt: stats.mtimeMs });
  return bytes.toString('utf8');
}

const collectPackagedAssets = async (
  directory: string,
  entry: string,
): Promise<{ root: string; assets: Map<string, PackagedAsset> }> => {
  const root = await resolvePackagedRendererRoot(directory);
  const assets = new Map<string, PackagedAsset>();
  const visit = async (relative: string): Promise<void> => {
    const candidate = path.join(root, relative);
    const stats = await lstat(candidate);
    if (
      stats.isSymbolicLink() ||
      (await realpath(candidate)) !== candidate ||
      !isWithinRoot(root, candidate)
    )
      return;
    if (stats.isDirectory()) {
      if (relative && !/^assets(?:[/\\]|$)/u.test(relative)) return;
      if (relative.split(path.sep).length > 16)
        throw new Error('Packaged renderer asset tree too deep');
      for (const child of await readdir(candidate)) {
        if (!child.startsWith('.')) await visit(path.join(relative, child));
      }
      return;
    }
    const resource = relative.split(path.sep).join('/');
    if (!stats.isFile() || !allowedPackagedAsset(resource) || stats.size > MAX_ASSET_BYTES) return;
    if (entry === REPAIR_MODE_DOCUMENT && resource !== entry && !resource.startsWith('assets/')) return;
    if (assets.size >= MAX_ASSETS) throw new Error('Too many packaged renderer assets');
    const metadata = { absolutePath: candidate, size: stats.size, modifiedAt: stats.mtimeMs };
    const bytes = await readPackagedAsset(root, metadata);
    assets.set(resource, { ...metadata, digest: digestAsset(bytes) });
  };
  await visit('');
  if (!assets.has(entry))
    throw new Error('Packaged renderer entry missing');
  return { root, assets };
};

/** A read-only artifact server: no workspace roots, routes, credentials or IPC endpoints. */
export const startApplicationRendererHost = async (
  directory: string,
  options: { entry?: 'storage-maintenance.html' | typeof REPAIR_MODE_DOCUMENT } = {},
): Promise<ApplicationRendererHost> => {
  const entry = options.entry ?? 'index.html';
  const { root, assets } = await collectPackagedAssets(directory, entry);
  const index = await readPackagedAsset(root, assets.get(entry)!);
  const inlineScriptHashes = inlineApplicationScriptHashes(index.toString('utf8'));
  const repairMode = entry === REPAIR_MODE_DOCUMENT;
  const policy = repairMode
    ? REPAIR_MODE_CSP
    : buildApplicationContentSecurityPolicy({ isDev: false, inlineScriptHashes });
  let origin = '';
  let closed = false;
  const reject = (response: ServerResponse, status: number): void => {
    response.writeHead(status, {
      'Cache-Control': 'no-store',
      'Content-Length': '0',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end();
  };
  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const hostHeaders = request.rawHeaders.filter(
      (_value, position) =>
        position % 2 === 0 && request.rawHeaders[position].toLowerCase() === 'host',
    );
    if (
      closed ||
      request.socket.remoteAddress !== LOOPBACK_HOST ||
      hostHeaders.length !== 1 ||
      request.headers.host !== new URL(origin).host ||
      (request.headers.origin !== undefined && request.headers.origin !== origin) ||
      (request.headers['sec-fetch-site'] !== undefined &&
        !['same-origin', 'none'].includes(String(request.headers['sec-fetch-site'])))
    ) {
      reject(response, 403);
      return;
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      reject(response, 405);
      return;
    }
    const relative = requestAssetPath(request.url);
    if (relative?.startsWith('assets/app-plugins/')) {
      if (repairMode) {
        reject(response, 404);
        return;
      }
      const bytes = await readAppAsset(relative);
      if (!bytes || closed || response.destroyed) {
        reject(response, 404);
        return;
      }
      response.writeHead(200, {
        'Content-Type': CONTENT_TYPES[path.extname(relative)],
        'Content-Length': bytes.byteLength,
        'Cache-Control': 'no-store',
        'Content-Security-Policy': policy,
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
      });
      response.end(request.method === 'HEAD' ? undefined : bytes);
      return;
    }
    const asset = relative ? assets.get(relative) : undefined;
    if (!asset) {
      reject(response, 404);
      return;
    }
    try {
      const bytes = await readPackagedAsset(root, asset);
      if (closed || response.destroyed) return;
      response.writeHead(200, {
        'Content-Type': CONTENT_TYPES[path.extname(asset.absolutePath).toLowerCase()],
        'Content-Length': bytes.byteLength,
        'Cache-Control': 'no-store',
        'Content-Security-Policy': relative === SESSION_DIAGRAM_DOCUMENT ? SESSION_DIAGRAM_CSP : policy,
        'Referrer-Policy': 'origin',
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
      });
      response.end(request.method === 'HEAD' ? undefined : bytes);
    } catch {
      reject(response, 404);
    }
  };
  const server = createServer((request, response) => {
    void handle(request, response).catch(() => {
      if (!response.headersSent && !response.destroyed) reject(response, 404);
      else response.destroy();
    });
  });
  server.maxHeadersCount = 32;
  server.maxConnections = 64;
  server.requestTimeout = 10_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 1000;
  server.on('upgrade', (_request, socket) => socket.destroy());
  server.on('clientError', (_error, socket) => socket.destroy());
  await new Promise<void>((resolve, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, LOOPBACK_HOST, () => {
      server.removeListener('error', rejectListen);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Invalid application listener');
  }
  origin = `http://${LOOPBACK_HOST}:${address.port}`;
  server.unref();
  let closing: Promise<void> | undefined;
  return {
    origin,
    url: `${origin}/${entry}`,
    close: () => {
      closing ??= new Promise<void>(resolve => {
        closed = true;
        server.close(() => resolve());
        server.closeAllConnections();
      });
      return closing;
    },
  };
};
