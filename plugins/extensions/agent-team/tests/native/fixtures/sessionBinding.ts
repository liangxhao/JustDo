import { isDeepStrictEqual } from 'node:util';

type Coordinates = { agentId?: string; sessionKey: string; fields?: readonly string[]; errorMessage?: string };
type Entry = Record<string, unknown>;

/** Unit fixture for the worker's owner-published currentness, with live mutable rows. */
export function sessionBindingFixture(read: (input: Coordinates) => Entry | undefined | Promise<Entry | undefined>) {
  return {
    async captureSessionEntryCurrentCheckAsync(input: Coordinates) {
      const entry = structuredClone(await read(input));
      const fields = ['sessionId', 'lifecycleRevision', ...(input.fields ?? [])];
      let active = true;
      const source = () => {
        const current = read(input);
        if (current && 'then' in current) throw new Error('Fixture needs a synchronous publication reader');
        if (!active || (entry === undefined) !== (current === undefined) ||
            fields.some(field => !isDeepStrictEqual(current?.[field], entry?.[field])))
          throw new Error(input.errorMessage ?? 'Session changed');
      };
      return { entry, source, release() { active = false; } };
    },
    composeSessionEntryCommitGuards(
      sources: readonly ((() => void) | undefined)[],
      assertHost?: (assertSources: () => void) => void,
    ) {
      const assertSources = () => { for (const source of sources) source?.(); };
      return () => { if (assertHost) assertHost(assertSources); else assertSources(); };
    },
  };
}
