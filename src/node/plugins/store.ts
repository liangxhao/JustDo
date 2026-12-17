import type { ExtensionInfo } from '../../shared/protocol.js';

export interface Installed extends ExtensionInfo {
  source: string;
  bundle?: string;
  configuration?: Record<string, unknown>;
  outboundHeaderPolicyHash?: string;
  encrypted?: string;
  grant?: string;
}
