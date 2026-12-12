import type { Server } from 'node:http';

export function startAssets(
  readAsset: (name: string) => Promise<Buffer | undefined>,
): Promise<{ http: Server; origin: string; base: string }>;
export function validateDiagram(input: unknown): { xml: string; title: string };
