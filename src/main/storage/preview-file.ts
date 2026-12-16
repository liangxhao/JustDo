import { constants, type BigIntStats } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { Readable } from 'node:stream';

export interface PreviewFileLease {
  file: string;
  info: BigIntStats;
  connected(): boolean;
  current(): boolean;
}

export function sameFileVersion(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.nlink === b.nlink &&
    a.ctimeNs === b.ctimeNs && a.mtimeNs === b.mtimeNs && a.isFile() && b.isFile();
}

export function previewRange(range: string | null, size: number): { start: number; end: number } | undefined {
  if (range === null) return { start: 0, end: size - 1 };
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match || (!match[1] && !match[2])) return;
  const suffix = match[1] === '';
  const first = Number(match[1]);
  const last = Number(match[2]);
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last)) return;
  const start = suffix ? Math.max(0, size - last) : first;
  const end = suffix || !match[2] ? size - 1 : Math.min(size - 1, last);
  if (start <= end && start < size) return { start, end };
}

export async function previewFileResponse(request: Request, lease: PreviewFileLease, mime: string, policy?: string) {
  const response = (status: number) => new Response(null, { status });
  if ((request.method !== 'GET' && request.method !== 'HEAD') || !lease.current()) return response(404);
  const size = Number(lease.info.size);
  if (!Number.isSafeInteger(size)) return response(413);
  const range = request.headers.get('range');
  const interval = previewRange(range, size);
  if (!interval) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } });
  const length = Math.max(0, interval.end - interval.start + 1);
  const headers = new Headers({
    'Content-Type': mime, 'Content-Length': String(length), 'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  });
  if (policy) {
    headers.set('Content-Security-Policy', policy);
    headers.set('X-DNS-Prefetch-Control', 'off');
  }
  if (range) headers.set('Content-Range', 'bytes ' + interval.start + '-' + interval.end + '/' + size);
  const status = range ? 206 : 200;
  if (request.method === 'HEAD' || !length) return new Response(null, { status, headers });
  let handle: FileHandle | undefined;
  try {
    handle = await open(lease.file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (!sameFileVersion(await handle.stat({ bigint: true }), lease.info) || !lease.current() || request.signal.aborted)
      return response(404);
    const source = handle.createReadStream({ ...interval, signal: request.signal });
    source.on('error', () => {}); // The async iterator forwards stream errors to the Response body.
    const body = Readable.from((async function* () {
      try {
        for await (const chunk of source) {
          if (!lease.connected()) throw new Error('File preview ended');
          yield chunk;
        }
      } finally { source.destroy(); }
    })(), { objectMode: false });
    body.once('close', () => source.destroy());
    handle = undefined; // The stream now owns the descriptor.
    return new Response(Readable.toWeb(body) as ReadableStream<Uint8Array>, { status, headers });
  } catch {
    return response(404);
  } finally {
    await handle?.close();
  }
}
