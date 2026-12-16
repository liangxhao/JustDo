import type { Server } from 'node:http';
import type { SaxesTagPlain } from 'saxes';

export function startAssets(
  readAsset: (name: string) => Promise<Buffer | undefined>,
): Promise<{ http: Server; origin: string; base: string }>;
export function validateDiagram(
  input: unknown,
  structure?: { open(tag: SaxesTagPlain): void; close(): void },
): { xml: string; title: string };
export function validateOpenedDiagram(input: unknown): { xml: string; title: string };
