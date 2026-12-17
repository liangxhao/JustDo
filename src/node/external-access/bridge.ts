export const externalBridgeFile = 'app-server-bridge.json';
export const externalBridgeVersion = 1;
export const externalBridgeMaxFrame = 8 * 1024 * 1024;
export const externalBridgeMaxPending = 16 * 1024 * 1024;

export interface ExternalBridgeDescriptor {
  version: typeof externalBridgeVersion;
  address: string;
  token: string;
}