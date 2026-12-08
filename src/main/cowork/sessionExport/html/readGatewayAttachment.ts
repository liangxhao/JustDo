import {
  type OpenClawAssistantMediaRequest,
  type OpenClawAssistantMediaResult,
  parseManagedOutgoingMediaSource,
} from '../../../../shared/openclaw/assistantMedia';
import {
  type ManagedAssistantDelivery,
  type ManagedAssistantDeliveryRequest,
  MAX_MANAGED_DOCUMENT_BYTES,
} from '../../../openclaw/media/readManagedAssistantDelivery';
import type { SessionExportAttachmentReader } from '../exportSession';

export function createSessionExportGatewayAttachmentReader({
  readManagedDelivery,
  readAssistantMedia,
}: {
  readManagedDelivery: (request: ManagedAssistantDeliveryRequest) => Promise<ManagedAssistantDelivery>;
  readAssistantMedia: (
    request: OpenClawAssistantMediaRequest,
    signal: AbortSignal,
  ) => Promise<OpenClawAssistantMediaResult>;
}): SessionExportAttachmentReader {
  return async request => {
    if (parseManagedOutgoingMediaSource(request.source, request.sessionKey)) {
      return readManagedDelivery({ ...request, maxBytes: MAX_MANAGED_DOCUMENT_BYTES });
    }
    if (!request.source.startsWith('media://inbound/')) return;
    const result = await readAssistantMedia(request, request.signal);
    if (!result.success) return;
    return {
      bytes: Buffer.from(result.dataUrl.slice(result.dataUrl.indexOf(',') + 1), 'base64'),
      mimeType: result.mimeType,
    };
  };
}
