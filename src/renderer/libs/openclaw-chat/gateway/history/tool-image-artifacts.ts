import {
  ArtifactRpcMethod,
  readTranscriptImageArtifactDownload,
  type TranscriptImageArtifact,
} from '@shared/openclaw/artifacts';

import type { GatewayClient } from '../client';

export interface LoadedToolImage {
  url: string;
  label?: string;
}

export type ToolImageArtifactReader = (
  image: TranscriptImageArtifact,
  signal: AbortSignal,
) => Promise<LoadedToolImage | null>;

export function createToolImageArtifactReader(
  client: Pick<GatewayClient, 'request'>,
  sessionKey: string,
  isCurrent: () => boolean,
): ToolImageArtifactReader {
  // A single expanded result can contain several full-size images.
  const lanes = [Promise.resolve(), Promise.resolve()];
  let nextLane = 0;
  return (image, signal) => {
    const lane = nextLane;
    nextLane = (nextLane + 1) % lanes.length;
    const pending = lanes[lane].then(async () => {
      if (signal.aborted || !isCurrent()) return null;
      const result = await client.request<unknown>(
        ArtifactRpcMethod.DOWNLOAD,
        { sessionKey, artifactId: image.id },
        { signal, timeoutMs: 30_000 },
      );
      if (signal.aborted || !isCurrent()) return null;
      const downloaded = readTranscriptImageArtifactDownload(result, sessionKey, image);
      if (!downloaded) return null;
      return {
        url: `data:${downloaded.mimeType};base64,${downloaded.data}`,
        label: image.label,
      };
    });
    lanes[lane] = pending.then(() => {}, () => {});
    return pending;
  };
}
