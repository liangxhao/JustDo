export type Assistant = { id: string; name: string; instructions: string; archived: boolean };
export type AssistantChange = { type: 'assistant'; id: string } & (
  | { action: 'save'; target?: string; name: string; instructions: string }
  | { action: 'select' | 'archive' | 'restore'; target: string }
);
