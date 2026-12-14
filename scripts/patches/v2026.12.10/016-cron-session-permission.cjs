'use strict';

// Capability: persist and enforce the desktop's per-task cron permission modes.
// Target: openclaw@2026.12.10 does not carry a per-task session permission through cron admission.
// Scope: isolated and current agentTurn definitions, locked add/update/run admission and the selected embedded run.
// Safety: explicit changes and manual Full operations require an unscoped operator.admin.
// Remove when: native cron persists an equivalent mode and applies it under the same owner and authority.

const fs = require('node:fs');
const path = require('node:path');
const { assertCurrentPatchContract, findMatchingDelimiter, replaceUnique, readRuntimeTextFile, writeIfChanged } =
  require('./_patch-utils.js');
const { verifyNativeSupportBindings } =
  require('../../openclaw/native-support-contract.cjs');

const CONTRACT = 'RUNTIME_CRON_SESSION_PERMISSION_V2026_12_10';

function requireScheduledPermissionAuthority(job, client, callerScope, explicit = false) {
  const mode = job?.payload?.permissionMode;
  if (mode !== undefined && (job.payload.kind !== 'agentTurn' || !['isolated', 'current'].includes(job.sessionTarget) ||
      (mode !== 'read-only' && mode !== 'full'))) {
    throw new TypeError('Scheduled session permissions require a valid detached agent-turn job.');
  }
  if ((explicit || mode === 'full') &&
      (!client?.connect?.scopes?.includes('operator.admin') || callerScope)) {
    throw new TypeError('Scheduled session permissions require an unscoped operator.admin client.');
  }
}

function guardedRequest(job, client, scope, explicit, respond, method) {
  return `try { requireScheduledPermissionAuthority(${job}, ${client}, ${scope}, ${explicit}); }
  catch (error) { respondInvalidCronParams(${respond}, "${method}", formatErrorMessage(error)); return; }`;
}

const addCandidate = 'const h=applyCronCreateCallerScopeDefault(f,m);';
const addExisting = 'matchesExisting:e=>cronJobMatchesDeclarationScope({job:e,input:h,callerScope:m,creatorProfileId:A,defaultAgentId:n.cron.getDefaultAgentId()}),';
const updateOwner = 'const validateUpdate=async e=>{';
const updateProjection = 'currentJob:e,patch:x,adoptPersonalOwner:R,toolOptions:h?z:void 0});';
const runPolicy = 'assertCronModelJobAllowed(s,d,r);';
const runCommit = 'u=e?await o.cron.enqueueRun(t,i.mode??`force`,{commitGuard:e}):await o.cron.enqueueRun(t,i.mode??`force`)';
const workspace = 'const V=B.workspaceDir;';
const dispatch = 'scheduledRuntimeAuthority:e.job.runtimeAuthority,';
const schemaAnchor = 'includeReasoning:Type.Optional(Type.Boolean()),toolsAllow:Type.Optional(e.toolsAllow),';

const editsByFile = {
  'dist/src-COLJZT04.mjs': ['Add', 'Update'].map(operation => [
    `createProtocolValidator(Cron${operation}ParamsSchema,isCron${operation}Params,void 0,cron${operation}Diagnostics)`,
    `createProtocolValidator(Cron${operation}ParamsSchema, value => Value.Check(Cron${operation}ParamsSchema, value), void 0, cron${operation}Diagnostics)`,
  ]),
  'dist/cron-BbBzGBjX.mjs': [
    ['cronAgentTurnPayloadSchema({message:Type.Optional(NonEmptyString),model:',
      'cronAgentTurnPayloadSchema({ allowPermissionClear: true, message:Type.Optional(NonEmptyString),model:'],
    [schemaAnchor, 'permissionMode: Type.Optional(Type.Union([Type.Literal("read-only"), Type.Literal("full"), ...(e.allowPermissionClear ? [Type.Null()] : [])])),\n\t\t' + schemaAnchor],
  ],
  'dist/jobs-DJIGl-Bm.mjs': [
    ['if(typeof t.message===`string`)n.message=t.message;', 'if (t.permissionMode === null) delete n.permissionMode; else if (t.permissionMode !== void 0) n.permissionMode = t.permissionMode;\n\t\tif(typeof t.message===`string`)n.message=t.message;'],
  ],
  'dist/cron-BbimCgsx.mjs': [
    ['const cronAddHandler=async(', requireScheduledPermissionAuthority.toString() + '\nconst cronAddHandler=async('],
    [addCandidate, addCandidate + '\n\t' + guardedRequest('h', 'r', 'm', 'h.payload?.permissionMode !== void 0', 't', 'cron.add')],
    [addExisting, `matchesExisting: (e) => {
          if (!cronJobMatchesDeclarationScope({ job: e, input: h, callerScope: m, creatorProfileId: A, defaultAgentId: n.cron.getDefaultAgentId() })) return false;
          const currentScope = readCronCallerScope(r);
          requireScheduledPermissionAuthority(e, r, currentScope);
          requireScheduledPermissionAuthority(h, r, currentScope, h.payload?.permissionMode !== void 0);
          return true;
        },`],
    [updateOwner, updateOwner + '\n\t\t\trequireScheduledPermissionAuthority(e, r, readCronCallerScope(r));'],
    [updateProjection, updateProjection + '\n\t\t\trequireScheduledPermissionAuthority(t, r, readCronCallerScope(r), f.payload?.permissionMode !== void 0);'],
    [runPolicy, 'requireScheduledPermissionAuthority(r, s, n);\n\t\t\t' + runPolicy],
    [runCommit, `u = await o.cron.enqueueRun(t, i.mode ?? "force", { commitGuard: () => {
        e?.();
        requireScheduledPermissionAuthority(o.cron.getJob(t), s, readCronCallerScope(s));
      } });`],
  ],
  'dist/isolated-agent-A-7JXY40.mjs': [
    [workspace, workspace + `
        if (n.job.payload?.permissionMode !== void 0) {
          const scheduledPermission = n.job.payload.permissionMode;
          if (!["isolated", "current"].includes(n.job.sessionTarget) || n.job.payload.kind !== "agentTurn" ||
              (scheduledPermission !== "read-only" && scheduledPermission !== "full")) {
            throw new TypeError("Invalid stored scheduled session permission.");
          }
          s.sessionEntry.permissionMode = scheduledPermission;
          s.sessionEntry.sessionRoot = V;
        }`],
  ],
  'dist/run-executor.runtime-CbxIhlUe.mjs': [
    [dispatch, 'permissionMode: e.cronSession.sessionEntry.permissionMode,\n\t\t\t\t\t\tsessionRoot: e.cronSession.sessionEntry.sessionRoot,\n\t\t\t\t\t\t' + dispatch],
  ],
};

function transformSource(source, relative) {
  assertCurrentPatchContract(source, CONTRACT, relative, false);
  const current = source.includes(CONTRACT);
  const edits = editsByFile[relative];
  const patched = edits.map(([, after]) => source.split(after).length === 2);
  if (current || patched.some(Boolean)) {
    if (!current || !patched.every(Boolean)) throw new Error(relative + ': partially patched cron permission');
    return source;
  }
  const next = edits.reduce((body, [before, after]) => replaceUnique(body, before, after, relative), source);
  return `// ${CONTRACT}\n${next}`;
}

function verifyBundledCronPermission(source) {
  verifyNativeSupportBindings(source, requireScheduledPermissionAuthority.toString(), findMatchingDelimiter);
  const requirements = [
    /permissionMode: [\w$.]+\([\w$.]+\(\[[\w$.]+\("read-only"\), [\w$.]+\("full"\), \.\.\.[^\n]+\.allowPermissionClear \? \[[\w$.]+\(\)\] : \[\]\]\)\)/u,
    /if \(([\w$]+)\.permissionMode === null\) delete [\w$]+\.permissionMode;\s*else if \(\1\.permissionMode !== (?:void 0|undefined)\) [\w$]+\.permissionMode = \1\.permissionMode/u,
    /cronAgentTurnPayloadSchema\d*\(\{\s*allowPermissionClear: true,/u,
    /requireScheduledPermissionAuthority\(([\w$]+), [\w$]+, [\w$]+, \1\.payload\?\.permissionMode !== (?:void 0|undefined)\)/u,
    /matchesExisting: \(?([\w$]+)\)? => \{\s*if \(!cronJobMatchesDeclarationScope[\s\S]{1,280}return false;\s*const ([\w$]+) = readCronCallerScope\(([\w$]+)\);\s*requireScheduledPermissionAuthority\(\1, \3, \2\);\s*requireScheduledPermissionAuthority\(([\w$]+), \3, \2, \4\.payload\?\.permissionMode !== (?:void 0|undefined)\)/u,
    /const validateUpdate = async \(?([\w$]+)\)? => \{\s*requireScheduledPermissionAuthority\(\1, ([\w$]+), readCronCallerScope\(\2\)\)/u,
    /const ([\w$]+) = await assertValidCronUpdatePatch\(\{[^}]+\}\);\s*requireScheduledPermissionAuthority\(\1, ([\w$]+), readCronCallerScope\(\2\), [\w$]+\.payload\?\.permissionMode !== (?:void 0|undefined)\)/u,
    /requireScheduledPermissionAuthority\([\w$]+, [\w$]+, [\w$]+\);\s*assertCronModelJobAllowed/u,
    /commitGuard: \(\) => \{\s*[\w$]+\?\.\(\);\s*requireScheduledPermissionAuthority\([\w$]+\.cron\.getJob\([\w$]+\), ([\w$]+), readCronCallerScope\(\1\)\)/u,
    /([\w$]+)\.sessionEntry\.permissionMode = scheduledPermission;\s*\1\.sessionEntry\.sessionRoot = [\w$]+/u,
    /permissionMode: ([\w$]+)\.cronSession\.sessionEntry\.permissionMode,\s*sessionRoot: \1\.cronSession\.sessionEntry\.sessionRoot,\s*scheduledRuntimeAuthority: \1\.job\.runtimeAuthority/u,
  ];
  const missing = requirements.filter(pattern => !pattern.test(source));
  if (missing.length)
    throw new Error('Bundled scheduled permission authority is incomplete: ' + missing.join(', '));
  for (const operation of ['Add', 'Update']) {
    const validator = new RegExp('createProtocolValidator\\(Cron' + operation +
      'ParamsSchema,\\s*\\(?([\\w$]+)\\)?\\s*=>\\s*(?:Value\\d*|value_exports)\\.Check\\(Cron' +
      operation + 'ParamsSchema,\\s*\\1\\)', 'u');
    if (!validator.test(source)) throw new Error('Bundled cron ' + operation + ' validator is incomplete');
  }

}

function processTargets(root, verify) {
  const bundle = path.join(root, 'gateway-bundle.mjs');
  const bundled = fs.existsSync(bundle);
  const plans = Object.keys(editsByFile).map(relative => {
    const file = path.join(root, relative);
    const before = readRuntimeTextFile(file);
    return { relative, file, before, after: transformSource(before, relative) };
  });
  const pending = plans.filter(({ before, after }) => before !== after);
  if (pending.length && (verify || bundled || pending.length !== plans.length)) {
    throw new Error('Incomplete scheduled session permission capability');
  }
  if (bundled) verifyBundledCronPermission(readRuntimeTextFile(bundle));
  return pending.filter(({ file, before, after }) => writeIfChanged(file, before, after))
    .map(({ relative }) => relative);
}

module.exports = {
  applyPatch: root => processTargets(root, false),
  verifyPatch: root => processTargets(root, true),
  __testing: { requireScheduledPermissionAuthority, transformSource },
};
