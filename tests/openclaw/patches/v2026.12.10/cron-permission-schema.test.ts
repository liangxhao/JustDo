import vm from 'node:vm';

import { expect, test } from 'vitest';

const { transformSource } = require('../../../../scripts/patches/v2026.12.10/016-cron-session-permission.cjs').__testing;
const schemaOwner = 'dist/cron-BbBzGBjX.mjs';
const schema = `function cronAgentTurnPayloadSchema(e){
  return {includeReasoning:Type.Optional(Type.Boolean()),toolsAllow:Type.Optional(e.toolsAllow),};
}
const create=cronAgentTurnPayloadSchema({message:NonEmptyString,model:NonEmptyString});
const update=cronAgentTurnPayloadSchema({message:Type.Optional(NonEmptyString),model:NonEmptyString});`;

test('admits clearing a stored cron permission only in the update schema', () => {
  const patched = transformSource(schema, schemaOwner);
  const values = vm.runInNewContext(`${patched}\n[create.permissionMode, update.permissionMode]`, {
    NonEmptyString: {},
    Type: {
      Boolean: () => ({ type: 'boolean' }),
      Optional: (value: unknown) => value,
      Union: (values: unknown[]) => values,
      Literal: (value: unknown) => value,
      Null: () => null,
    },
  });

  expect(values).toEqual([['read-only', 'full'], ['read-only', 'full', null]]);
  expect(transformSource(patched, schemaOwner)).toBe(patched);
  expect(() => transformSource(patched.replace('allowPermissionClear: true, ', ''), schemaOwner)).toThrow(/partial/);
});
