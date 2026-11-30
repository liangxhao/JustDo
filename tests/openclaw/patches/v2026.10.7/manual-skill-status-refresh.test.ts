import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

import { afterEach, expect, test, vi } from 'vitest';

const patch = require('../../../../scripts/patches/v2026.10.7/049-manual-skill-status-refresh.cjs');
const schemaPath = 'dist/agents-models-skills-Bqpau12X.mjs';
const handlerPath = 'dist/skills-Y9xSqBdN.mjs';
const schema = `const SkillsStatusParamsSchema = closedObject({
\tagentId: Type.Optional(NonEmptyString),
\tsessionKey: Type.Optional(NonEmptyString)
});\n`;
const handler = `import { r as ensureSkillsWatcher } from "./refresh-BKbsZtV1.mjs";
const handleSkillsStatus = async ({ params, respond, context, client, signal, hasCurrentClientAuthority }) => {
\tif (!assertValidParams(params)) return;
\tconst resolved = resolveSkillsAgentWorkspace(params, context);
\tif (!resolved.ok) {
\t\trespond(false, void 0, resolved.error);
\t\treturn;
\t}
\tawait withSessionDiscoveryAccess({ respond }, async () => {
\t\tensureSkillsWatcher(resolved);
\t\tconst { report } = await buildRemoteAwareWorkspaceSkillStatus(resolved);
\t\treturn report;
\t});
};\n`;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-status-refresh-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'dist'));
  fs.writeFileSync(path.join(root, schemaPath), schema);
  fs.writeFileSync(path.join(root, handlerPath), handler);
  return root;
}

test('a current admin refresh sees a replacement before a delayed watcher updates the cache', async () => {
  const root = fixture();
  expect(() => patch.verifyPatch(root)).toThrow();
  expect(patch.applyPatch(root)).toEqual([schemaPath, handlerPath]);
  expect(patch.verifyPatch(root)).toEqual([]);
  expect(patch.applyPatch(root)).toEqual([]);

  const readFile = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
  const schemaFields = vm.runInNewContext(readFile(schemaPath) + '\nSkillsStatusParamsSchema', {
    closedObject: (fields: unknown) => fields,
    Type: { Optional: (value: unknown) => value, Boolean: () => 'boolean' },
    NonEmptyString: 'string',
  });
  expect(schemaFields).toEqual({ agentId: 'string', sessionKey: 'string', refresh: 'boolean' });

  const workspaceDir = '/workspace/main';
  const previous = { name: 'example', description: 'Previous description' };
  const replacement = { ...previous, description: 'Updated description' };
  let cachedSkills = [previous];
  const bumpSkillsSnapshotVersion = vi.fn(() => { cachedSkills = [replacement]; });
  const patchedHandler = readFile(handlerPath);
  const handlerSource = patchedHandler.slice(patchedHandler.indexOf('const handleSkillsStatus'));
  const request = vm.runInNewContext(handlerSource + '\nhandleSkillsStatus', {
    assertValidParams: () => true,
    resolveSkillsAgentWorkspace: () => ({ ok: true, workspaceDir }),
    withSessionDiscoveryAccess: async ({ respond }: { respond: (...args: unknown[]) => void }, read: () => Promise<unknown>) =>
      respond(true, await read(), undefined),
    ensureSkillsWatcher: () => undefined,
    buildRemoteAwareWorkspaceSkillStatus: async () => ({ report: { skills: cachedSkills } }),
    bumpSkillsSnapshotVersion,
    ErrorCodes: { INVALID_REQUEST: 'INVALID_REQUEST' },
    errorShape: (code: string, message: string) => ({ code, message }),
  });
  const read = async (
    scopes: string[],
    params: Record<string, unknown>,
    authority: { current?: boolean; invalidated?: boolean; signal?: AbortSignal } = {},
  ) => {
    const respond = vi.fn();
    await request({
      client: { connect: { scopes }, invalidated: authority.invalidated },
      params,
      respond,
      signal: authority.signal,
      hasCurrentClientAuthority: () => authority.current ?? true,
    });
    return respond.mock.calls[0];
  };

  expect(await read(['operator.read'], {})).toEqual([true, { skills: [previous] }, undefined]);
  expect(await read(['operator.read'], { refresh: false })).toEqual([
    true, { skills: [previous] }, undefined,
  ]);
  expect(await read(['operator.read'], { refresh: true })).toEqual([
    false, undefined, expect.objectContaining({ code: 'INVALID_REQUEST' }),
  ]);
  for (const authority of [
    { current: false },
    { invalidated: true },
    { signal: AbortSignal.abort() },
  ]) {
    expect(await read(['operator.admin'], { refresh: true }, authority)).toEqual([
      false, undefined, expect.objectContaining({ code: 'INVALID_REQUEST' }),
    ]);
  }
  expect(await read(['operator.admin'], { refresh: true, sessionKey: 'agent:main:shared' })).toEqual([
    false, undefined, expect.objectContaining({ code: 'INVALID_REQUEST' }),
  ]);
  expect(bumpSkillsSnapshotVersion).not.toHaveBeenCalled();
  expect(await read(['operator.admin'], { refresh: true })).toEqual([
    true, { skills: [replacement] }, undefined,
  ]);
  expect(bumpSkillsSnapshotVersion).toHaveBeenCalledExactlyOnceWith({ workspaceDir, reason: 'manual' });
  expect(await read(['operator.read'], {})).toEqual([true, { skills: [replacement] }, undefined]);
});

test('rejects a partial patch without writing to the other source owner', () => {
  const root = fixture();
  patch.applyPatch(root);
  const patchedHandler = fs.readFileSync(path.join(root, handlerPath), 'utf8');
  fs.writeFileSync(path.join(root, schemaPath), schema);

  expect(() => patch.applyPatch(root)).toThrow('Partial native skill status refresh');
  expect(fs.readFileSync(path.join(root, schemaPath), 'utf8')).toBe(schema);
  expect(fs.readFileSync(path.join(root, handlerPath), 'utf8')).toBe(patchedHandler);
});
