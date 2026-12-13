export const McpUiChannel = {
  Open: 'mcp-ui:open',
  Resources: 'mcp-ui:resources',
  Layout: 'mcp-ui:layout',
  Close: 'mcp-ui:close',
  Failed: 'mcp-ui:failed',
} as const;

export interface McpUiTarget {
  sessionId: string;
  appId: string;
  tool: string;
  seq?: number;
  file?: { workspace: string; path: string };
}

export interface McpUiDocument {
  server: string;
  callable: string[];
  resourceOrigin?: string;
  html: string;
  input?: Record<string, unknown>;
  result?: unknown;
}

export interface McpUiBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  theme: 'light' | 'dark';
}

export interface McpUiState {
  resources: string[];
  partial?: boolean;
}

export interface McpUiBridge {
  open(id: string, target: McpUiTarget): Promise<McpUiState | null>;
  resources(id: string): Promise<McpUiState | null>;
  layout(id: string, bounds: McpUiBounds | null): Promise<void>;
  close(id: string): Promise<void>;
  failed(listener: (id: string) => void): () => void;
}
