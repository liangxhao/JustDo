export interface Diagram {
  title: string;
  xml: string;
}

export interface SaveInput {
  format: 'drawio' | 'png' | 'svg';
  title: string;
  data: string;
}

export interface DrawioBridge {
  url(): Promise<string>;
  open(): Promise<Diagram | null>;
  save(input: SaveInput): Promise<boolean>;
  watch(listener: (request: CanvasRequest) => Promise<CanvasReply | null>): () => void;
  commit(id: string): Promise<number>;
}

export const CanvasChannel = { Request: 'diagram:request', Reply: 'diagram:reply', Commit: 'diagram:commit' } as const;

export interface CanvasView {
  canvasId: string;
  revision: number;
  title: string;
}

export type CanvasRequest = {
  id: string;
  sessionId: string;
  runId: string;
  expiresAt: number;
} & ({ action: 'inspect' } | { action: 'read'; view: CanvasView; version: string }
  | { action: 'replace'; view: CanvasView; version: string; xml: string });

export type CanvasReply = CanvasView & { xml?: string };
