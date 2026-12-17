export const McpUiChannel = {
  Open: 'mcp-ui:open',
  Resources: 'mcp-ui:resources',
  Layout: 'mcp-ui:layout',
  Detach: 'mcp-ui:detach',
  Close: 'mcp-ui:close',
  Failed: 'mcp-ui:failed',
  Event: 'mcp-ui:event',
} as const;

export { mcpAppHeaderCapability, McpUiSharedHeader, McpUiReadOnly } from '../../../plugins/sdk/app-plugin-sdk/mcp-app.js';

export interface McpUiTarget {
  sessionId: string;
  appId: string;
  tool: string;
  seq?: number;
  resultId?: string;
  file?: { workspace: string; path: string };
}

export interface McpUiDocument {
  server: string;
  callable: string[];
  whileOpenTools?: readonly string[];
  tools?: McpUiTool[];
  resourceUri?: string;
  lease?: string;
  readOnly?: boolean;
  resourceOrigin?: string;
  html: string;
  input?: Record<string, unknown>;
  result?: unknown;
}

export interface McpUiTool {
  name: string;
  description?: string;
  inputSchema: object;
  annotations?: object;
}

export type McpUiResourceRequest =
  | { method: 'resources/list'; cursor?: string }
  | { method: 'resources/templates/list'; cursor?: string }
  | { method: 'resources/read'; uri: string };

export interface McpUiResourceResult {
  result: unknown;
  grants?: { uri: string; grant: string }[];
}

export type McpUiHeaderAction = 'pin' | 'expand' | 'close';

interface McpUiRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface McpUiBounds extends McpUiRect {
  theme: 'light' | 'dark';
  clip?: McpUiRect;
  presentation?: 'inline' | 'expanded' | 'sidebar';
  allowFullscreen?: boolean;
  sharedHeader?: {
    height: number;
    left: number;
    right: number;
    title: string;
    icon?: string;
    initials?: string;
    notice?: string;
    controls: { action: McpUiHeaderAction; label: string }[];
  };
}

export type McpUiEvent =
  | { type: 'sharedHeader'; supported: boolean }
  | { type: 'readOnly'; value: boolean }
  | ({ type: 'editorState' } & McpUiEditorState)
  | { type: 'close' }
  | { type: 'resize'; height: number }
  | { type: 'header'; action: McpUiHeaderAction }
  | { type: 'display'; mode: 'inline' | 'fullscreen' };

export interface McpUiState {
  resources: string[];
  partial?: boolean;
  readOnly?: boolean;
  sharedHeader?: boolean;
  editorState?: McpUiEditorState;
}

export interface McpUiEditorState {
  ready: boolean;
  dirty: boolean;
  busy: boolean;
  title?: string;
}

export function canRetainMcpEditor(state: McpUiEditorState | undefined) {
  return state?.ready === true || state?.dirty === true;
}

export interface McpUiBridge {
  open(id: string, target: McpUiTarget): Promise<McpUiState | null>;
  resources(id: string): Promise<McpUiState | null>;
  layout(id: string, bounds: McpUiBounds | null): Promise<void>;
  detach(id: string): Promise<void>;
  close(id: string): Promise<void>;
  failed(listener: (id: string) => void): () => void;
  events(listener: (id: string, event: McpUiEvent) => void): () => void;
}
