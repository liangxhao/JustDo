import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { isChromePermissionMode, type ChromePermissionMode, type ExternalConversationAction, type ExternalThread } from '../../../shared/external-conversations.js';
import { type InlineAttachment, PermissionMode } from '../../../shared/protocol.js';
import { prepareAppServerInput, type AppServerAttachment } from './protocol/appServerInput.js';
import { invalidParams, optionalString } from './protocol/appServerPagination.js';
import { AppServerRpcError, isAppServerRecord, type AppServerParams } from './protocol/appServerProtocol.js';
import type { AppServerModel } from './protocol/appServerTypes.js';

export type ExternalSendAction = Extract<ExternalConversationAction, { kind: 'send' }>;
export type ExternalCreateAction = Extract<ExternalConversationAction, { kind: 'create' }>;

export async function externalWorkingDirectory(path: string) {
  if (!isAbsolute(path) || path.includes('\0')) return invalidParams('Choose an absolute working directory.');
  try {
    const cwd = await realpath(path);
    if ((await stat(cwd)).isDirectory()) return cwd;
  } catch { /* Match the error for a missing or inaccessible directory. */ }
  return invalidParams('The requested working directory is unavailable.');
}

export function requiredString(params: AppServerParams, key: string, maximum = 256): string {
  const value = optionalString(params, key);
  if (!value?.trim() || value.length > maximum || value.includes('\0')) invalidParams('Invalid ' + key + '.');
  return value;
}

export function optionalRecord(params: AppServerParams, key: string): AppServerParams {
  if (params[key] === undefined) return {};
  if (!isAppServerRecord(params[key])) invalidParams('Invalid ' + key + '.');
  return params[key];
}

export function rejectOverrides(params: AppServerParams, overrides: readonly string[]) {
  for (const override of overrides) {
    if (params[override] != null) invalidParams(override + ' overrides are not available.');
  }
}

export function chromePermission(value: unknown): ChromePermissionMode | undefined {
  if (value === undefined) return;
  if (isChromePermissionMode(value)) return value;
  return invalidParams('Invalid permission mode.');
}

export function publicPermission(thread: ExternalThread): ChromePermissionMode {
  return thread.chromePermission ?? (thread.permissionMode === PermissionMode.Full ? 'full' : 'ask');
}

export type ChromeDocumentExtractor = (files: { name: string; mimeType: string; bytes: Uint8Array }[],
  signal: AbortSignal) => Promise<InlineAttachment[]>;

const binaryDocuments = /\.(?:pdf|docx|xlsx|pptx)$/iu;

function decodeAttachment(attachment: AppServerAttachment) {
  const { name, mimeType, base64Data } = attachment;
  if (!name || name.length > 255 || /[\\/:\p{Cc}]/u.test(name)) invalidParams('Invalid attachment name.');
  if (!base64Data || base64Data.length % 4 !== 0 || base64Data.length > 5592408 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64Data))
    invalidParams('Invalid attachment encoding.');
  const bytes = Buffer.from(base64Data, 'base64');
  if (bytes.toString('base64') !== base64Data) invalidParams('Invalid attachment encoding.');
  return { name, mimeType, bytes, base64Data };
}

function safeUpload({ name, mimeType, bytes, base64Data }: ReturnType<typeof decodeAttachment>): InlineAttachment {
  if (mimeType === 'image/png' || mimeType === 'image/jpeg' || mimeType === 'image/webp' || mimeType === 'image/gif')
    return { name, mediaType: mimeType, data: base64Data };
  if (mimeType.startsWith('image/')) invalidParams('The configured host cannot accept this image format.');
  try {
    if (bytes.length > 64 * 1024 || bytes.includes(0)) invalidParams('The configured host requires UTF-8 document attachments.');
    const data = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { name, mediaType: 'text/plain', data };
  } catch {
    return invalidParams('The configured host requires UTF-8 document attachments.');
  }
}

function documents(chrome: AppServerParams): ReturnType<typeof decodeAttachment>[] {
  if (chrome.attachments === undefined) return [];
  if (!Array.isArray(chrome.attachments) || chrome.attachments.length > 5) invalidParams('Invalid attachments.');
  return chrome.attachments.map((attachment: unknown) => {
    if (!isAppServerRecord(attachment)) invalidParams('Invalid attachment.');
    const mimeType = requiredString(attachment, 'mimeType', 128);
    if (mimeType.startsWith('image/')) invalidParams('Images use standard image input.');
    return decodeAttachment({
      name: requiredString(attachment, 'name', 255), mimeType,
      base64Data: requiredString(attachment, 'base64Data', 5592408),
    });
  });
}

export async function sendInput(params: AppServerParams, settings: AppServerParams, chrome: boolean,
  thread: ExternalThread, models: () => readonly AppServerModel[] | Promise<readonly AppServerModel[]>, signal: AbortSignal,
  extractDocuments?: ChromeDocumentExtractor,
): Promise<ExternalSendAction> {
  rejectOverrides(params, ['effort', 'serviceTier', 'approvalPolicy', 'sandboxPolicy', 'outputSchema',
    'collaborationMode', 'personality', 'approvalsReviewer', 'toolOutput', 'disabledPluginIds',
    'serviceTierForTurn', 'parentTurnId', 'rootTurnId', 'clientUserMessageId',
    'clientTurnId', 'attachments', 'pageContext', 'permissionMode']);
  const turnId = optionalString(settings, 'clientTurnId') ?? randomUUID();
  if (turnId.length > 128 || !/^[a-z0-9_-]+$/i.test(turnId)) invalidParams('Invalid clientTurnId.');
  if (settings.interpretSlashCommands !== undefined && settings.interpretSlashCommands !== false)
    invalidParams('Invalid slash command option.');
  const files = documents(settings);
  const prepared = await prepareAppServerInput(params.input, {
    cwd: thread.cwd ?? '', allowLocalImages: !chrome && Boolean(thread.cwd),
    allowEmptyForAttachments: files.length > 0, signal,
  });
  if (chrome && prepared.message.length > 32000) invalidParams('The Chrome input text is too long.');
  const attachments = [...prepared.attachments.map(decodeAttachment), ...files];
  const total = attachments.reduce((size, file) => size + file.bytes.length, 0);
  if (attachments.length > 5 || total > 4 * 1024 * 1024) invalidParams('Attachments exceed the combined limit.');
  const binary = files.filter(file => binaryDocuments.test(file.name));
  let binaryUploads: InlineAttachment[] = [];
  if (binary.length) {
    if (!extractDocuments) invalidParams('Document extraction is unavailable in this host.');
    try { binaryUploads = await extractDocuments(binary, signal); }
    catch (error) {
      signal.throwIfAborted();
      if (error instanceof AppServerRpcError) throw error;
      invalidParams('The uploaded document could not be read.');
    }
    if (binaryUploads.length !== binary.length) invalidParams('The uploaded document could not be read.');
  }
  const uploads = attachments.map(attachment => {
    const index = binary.indexOf(attachment);
    return index < 0 ? safeUpload(attachment) : binaryUploads[index]!;
  });
  const model = optionalString(params, 'model') ?? thread.model;
  const configured = (await models()).find(candidate => candidate.id === model);
  if (model && !configured && model !== thread.model) invalidParams('The selected model is unavailable.');
  if (uploads.some(upload => upload.mediaType.startsWith('image/')) && !configured?.inputModalities?.includes('image'))
    invalidParams('The selected model does not accept image inputs.');
  const cwd = optionalString(params, 'cwd');
  if (cwd !== undefined && cwd !== thread.cwd) invalidParams('The working directory changed.');
  return {
    kind: 'send', sessionId: thread.id, clientTurnId: turnId, text: prepared.message,
    ...(uploads.length && { uploads }), ...(model && { model }), expectedCwd: thread.cwd ?? null,
    ...(settings.permissionMode !== undefined && { chromePermission: chromePermission(settings.permissionMode) }),
  };
}
