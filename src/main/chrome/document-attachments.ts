import { spawn } from 'node:child_process';
import { dirname, extname, isAbsolute } from 'node:path';
import {
  ATTACHMENT_TEXT_BYTES, type InlineAttachment,
} from '../../shared/protocol.js';
import { AppServerErrorCode, AppServerRpcError } from '../clients/appServer/protocol/appServerProtocol.js';

const documentTypes = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
} as const;
type DocumentType = keyof typeof documentTypes;
const inputLimit = 4 * 1024 * 1024;
const fileLimit = 5;
const parserTimeoutMs = 12_000;
const concurrentBatches = 2;
let activeBatches = 0;

export interface ChromeDocumentAttachment {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}

interface DocumentEnvironment {
  pythonExecutable: string;
  parserPath: string;
  signal?: AbortSignal;
}

function documentType(name: string): DocumentType | undefined {
  const suffix = extname(name).toLowerCase();
  return Object.hasOwn(documentTypes, suffix) ? suffix as DocumentType : undefined;
}

function failure(message: string) {
  return new AppServerRpcError(AppServerErrorCode.InvalidParams, message);
}

const childFailures = new Map([
  [2, 'The binary document format is unsupported.'],
  [3, 'The document exceeds the extraction limit.'],
  [4, 'Encrypted documents cannot be extracted.'],
  [5, 'The document is malformed or does not match its filename.'],
  [6, 'The document contains no extractable text.'],
  [7, 'The bundled document parser is unavailable.'],
]);

function extract(document: ChromeDocumentAttachment, kind: DocumentType, environment: DocumentEnvironment,
  deadline: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      reject(failure('Document extraction timed out.'));
      return;
    }
    const env: NodeJS.ProcessEnv = {};
    for (const key of ['SystemRoot', 'SystemDrive', 'WINDIR']) {
      if (process.env[key] !== undefined) env[key] = process.env[key];
    }
    const child = spawn(environment.pythonExecutable, ['-I', '-B', environment.parserPath, kind.slice(1)], {
      cwd: dirname(environment.pythonExecutable), env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let error: Error | undefined;
    function abort(reason: Error) {
      error ??= reason;
      child.kill();
    }
    const cancel = () => abort(failure('Document extraction was cancelled.'));
    const timeout = setTimeout(() => abort(failure('Document extraction timed out.')), remaining);
    environment.signal?.addEventListener('abort', cancel, { once: true });
    if (environment.signal?.aborted) cancel();
    child.stdout.on('data', (chunk: Buffer) => {
      if (error) return;
      size += chunk.length;
      if (size > ATTACHMENT_TEXT_BYTES) abort(failure('Extracted text exceeds the attachment limit.'));
      else chunks.push(chunk);
    });
    child.stdin.on('error', () => {}); // The child can reject an input before consuming its entire pipe.
    child.once('error', () => { error ??= failure('The bundled document parser is unavailable.'); });
    child.once('close', code => {
      clearTimeout(timeout);
      environment.signal?.removeEventListener('abort', cancel);
      if (error || code !== 0) {
        reject(error ?? failure(childFailures.get(code ?? -1) ?? 'Document extraction failed.'));
        return;
      }
      try {
        const documentText = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size));
        if (!documentText.trim()) reject(failure('The document contains no extractable text.'));
        else resolve(documentText);
      } catch {
        reject(failure('Document extraction returned invalid text.'));
      }
    });
    child.stdin.end(document.bytes);
  });
}

/** Parse explicit attachments offline. The returned native upload holds real UTF-8 text under the original visible name. */
export async function extractChromeDocuments(files: readonly ChromeDocumentAttachment[],
  environment: DocumentEnvironment): Promise<InlineAttachment[]> {
  if (!files.length) return [];
  if (files.length > fileLimit || files.reduce((bytes, file) => bytes + file.bytes.byteLength, 0) > inputLimit)
    throw failure('Binary document attachments exceed the combined size limit.');
  if (!isAbsolute(environment.pythonExecutable) || !isAbsolute(environment.parserPath))
    throw failure('The bundled document parser is unavailable.');
  if (activeBatches >= concurrentBatches) throw failure('The document parser is busy. Try again once it finishes.');
  const admitted = files.map(file => {
    const kind = documentType(file.name);
    if (!kind || !file.name.trim() || file.name.length > 255 || /[\\/:\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(file.name) ||
        !file.bytes.byteLength ||
        (file.mimeType !== documentTypes[kind] && file.mimeType !== 'application/octet-stream' && file.mimeType !== ''))
      throw failure('The binary document format or content type is unsupported.');
    return { file, kind };
  });
  activeBatches++;
  try {
    const deadline = Date.now() + parserTimeoutMs;
    const uploads: InlineAttachment[] = [];
    for (const { file, kind } of admitted) {
      if (environment.signal?.aborted) throw failure('Document extraction was cancelled.');
      const data = await extract(file, kind, environment, deadline);
      uploads.push({ name: file.name, mediaType: 'text/plain', data });
    }
    return uploads;
  } finally {
    activeBatches--;
  }
}
