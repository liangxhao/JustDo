'use strict';

// Capability: exact admin-managed destination and assistant-inclusive local history cut.
// Target: OpenClaw 2026.12.10 fork protocol, controller, and native SQLite cut planner.
// Scope: explicit managed forks and exact active-path assistant boundaries.
// Safety: native admission and the SQLite transaction own creation and collision checks.
// Remove when: native fork supports the same destination and assistant cut contract.
const fs = require('node:fs');
const path = require('node:path');
const { assertCurrentPatchContract, readRuntimeTextFile, writeIfChanged } = require('./_patch-utils.js');
const { functionRange } = require('./prepared-read-patch-shapes.js');

const CONTRACT = 'RUNTIME_MANAGED_SESSION_FORK_V2026_12_10';
const HISTORICAL_CONTRACT = /(?:RUNTIME|JUSTDO)_MANAGED_SESSION_FORK_(?:TARGET_KEY_(?:SCHEMA|HANDLER)|ASSISTANT_ENTRY)_V\d+_\d+_\d+/u;
const TARGETS = {
  schema: 'dist/sessions-CCjckSzI.mjs',
  validator: 'dist/protocol-validator-Bdp3HB6Z.mjs',
  gateway: 'dist/sessions-rewind-syRGVJaI.mjs',
  sqlite: 'dist/session-accessor.sqlite-message-cut-DdHrfa5A.mjs',
  planner: 'dist/session-message-cut-plan-DdkrtWDD.mjs',
};

const edits = {
  schema: [[
    'const SessionsForkParamsSchema=closedObject(SessionsRewindParamsSchema.properties);',
    `const SessionsForkParamsSchema = closedObject({
	...SessionsRewindParamsSchema.properties,
	targetKey: Type.Optional(NonEmptyString),
	includeEntry: Type.Optional(Type.Boolean())
});`,
  ]],
  validator: [[
    'var check_2539=e=>check_2538(e);',
    `function check_2539(value) {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const { targetKey, includeEntry, ...base } = Object.getOwnPropertyDescriptors(value);
	return (!targetKey || targetKey.value === void 0 || check_6(targetKey.value)) &&
		(!includeEntry || includeEntry.value === void 0 || typeof includeEntry.value === "boolean") &&
		check_2538(Object.create(Object.getPrototypeOf(value), base));
}`,
  ]],
  gateway: [
    [
      'import path from"node:path";',
      `import path from "node:path";
import { m as hasGatewayAdminScope } from "./operator-scopes-qfPBNVQ8.mjs";
import { a as normalizeStoreSessionKey } from "./store-entry-C9qsuP-i.mjs";`,
    ],
    [
      'const{params:s,respond:c,context:l,client:u}=e;',
      `		const { params: s, respond: c, context: l, client: u } = e;
		const requestedForkTarget = t === "fork" && typeof s.targetKey === "string" ? s.targetKey.trim() : void 0;
		const includeForkEntry = t === "fork" && s.includeEntry === true;
		if (requestedForkTarget !== void 0 && u !== null && !hasGatewayAdminScope(u)) {
			c(false, void 0, errorShape(ErrorCodes.FORBIDDEN, "sessions.fork targetKey requires operator.admin"));
			return;
		}
		if (includeForkEntry && !requestedForkTarget) {
			c(false, void 0, errorShape(ErrorCodes.INVALID_REQUEST, "sessions.fork includeEntry requires targetKey"));
			return;
		}`,
    ],
    [
      'if(rejectInitializing(i.entry.initializationPending))return;',
      `		if (rejectInitializing(i.entry.initializationPending)) return;
		if (requestedForkTarget !== void 0) {
			const prefix = \`agent:\${i.agentId}:justdo:\`;
			const suffix = requestedForkTarget.slice(prefix.length);
			if (!requestedForkTarget.startsWith(prefix) || !suffix || suffix.trim() !== suffix || suffix.includes(":") || normalizeStoreSessionKey(requestedForkTarget) !== requestedForkTarget) {
				reject("sessions.fork targetKey must use the managed session namespace for the source agent");
				return;
			}
			if (d || i.entry.incognito === true || isIncognitoSessionKey(i.canonicalKey)) {
				reject("sessions.fork targetKey is unavailable for incognito sessions");
				return;
			}
		}`,
    ],
    [
      'const x=t===`fork`?b.link:void 0;',
      `		const x = t === "fork" ? b.link : void 0;
		if (includeForkEntry && x) {
			reject("sessions.fork includeEntry is unavailable for linked sessions");
			return;
		}`,
    ],
    [
      'let E;await runSessionMutation({target:T,',
      `		let E;
		await runSessionMutation({
			...(requestedForkTarget ? { targets: [T, captureSessionTarget({
				storeScope: i.storePath,
				sessionKey: requestedForkTarget,
				agentId: i.agentId
			})] } : { target: T }),`,
    ],
    [
      'const p=t===`fork`?buildDashboardSessionKey(o.agentId,{incognito:o.entry.incognito===true||isIncognitoSessionKey(o.canonicalKey)}):o.canonicalKey;',
      `					if (requestedForkTarget && (o.entry.incognito === true || isIncognitoSessionKey(o.canonicalKey))) {
						reject("sessions.fork targetKey is unavailable for incognito sessions");
						return;
					}
					if (requestedForkTarget) {
						const target = await withGatewaySessionEntryReadOnly({ key: requestedForkTarget, cfg: n, agentId: o.agentId, assertActive: assertMutationCurrent }, async (target) => target);
						assertMutationCurrent();
						if (target.canonicalKey !== requestedForkTarget || target.agentId !== o.agentId || target.storePath !== o.storePath) {
							reject("sessions.fork targetKey resolved outside the source owner");
							return;
						}
						if (target.entry) {
							reject("sessions.fork targetKey already exists");
							return;
						}
					}
					const p = t === "fork" ? requestedForkTarget ?? buildDashboardSessionKey(o.agentId, { incognito: o.entry.incognito === true || isIncognitoSessionKey(o.canonicalKey) }) : o.canonicalKey;`,
    ],
    [
      'if(O?.status===`created`){',
      `					if (O?.status === "created") {
						if (requestedForkTarget && O.key !== requestedForkTarget) {
							reject("Linked session fork did not confirm the requested target", ErrorCodes.UNAVAILABLE);
							return;
						}`,
    ],
    [
      'targetKey:p,repositoryWorkspaceId:M?.workspaceId,',
      `							targetKey: p,
							includeEntry: includeForkEntry,
							requireFreshTarget: requestedForkTarget !== void 0,
							repositoryWorkspaceId: M?.workspaceId,`,
    ],
    [
      '"missing-session":`session not found`,"missing-entry":',
      `							"missing-session": "session not found",
							"target-exists": "sessions.fork targetKey already exists",
							"missing-entry":`,
    ],
  ],
  sqlite: [
    [
      'entryId:e.entryId,expectedState:n?{...n}:void 0,',
      `		entryId: e.entryId,
		includeEntry: t === "fork" && e.includeEntry === true,
		requireFreshTarget: t === "fork" && e.requireFreshTarget === true,
		expectedState: n ? { ...n } : void 0,`,
    ],
    [
      'function mutateSqliteSessionAtMessageInTransaction(e,t,n,r){const i=readSessionEntryRow(e,n.sourceKey)?.entry;',
      `function hasManagedForkTarget(database, targetKey) {
	const keys = collectSessionEntryLookupKeys(targetKey);
	const db = getSessionKysely(database.db);
	return executeSqliteQueryTakeFirstSync(database.db, db.selectFrom("session_nodes").select("session_key").where("session_key", "in", keys).limit(1)) ||
		executeSqliteQueryTakeFirstSync(database.db, db.selectFrom("session_windows").select("session_key").where("session_key", "in", keys).limit(1));
}
function mutateSqliteSessionAtMessageInTransaction(e, t, n, r) {
	if (n.mode === "fork" && n.requireFreshTarget && hasManagedForkTarget(e, n.targetKey)) return { status: "target-exists" };
	const i = readSessionEntryRow(e, n.sourceKey)?.entry;`,
    ],
  ],
  planner: [
    [
      'resolveForkPrefix(t,n.entryId)',
      'resolveForkPrefix(t,n.entryId,n.includeEntry === true)',
    ],
    [
      '...readMessageCutEditorFields(s.message)',
      '...readMessageCutEditorFields(s.message?.role === "user" ? s.message : void 0)',
    ],
    [
      'function resolveForkPrefix(e,t){',
      'function resolveForkPrefix(e, t, includeEntry) {',
    ],
    [
      'if(i?.type!==`message`||a?.role!==`user`)return{status:`not-user-message`};',
      `const includeAssistant = includeEntry && a?.role === "assistant" && (a.stopReason == null || a.stopReason === "stop" || a.stopReason === "length");
  if (i?.type !== "message" || (a?.role !== "user" && !includeAssistant)) return { status: "not-user-message" };`,
    ],
    [
      'for(const e of o.slice(0,s)){',
      'for (const e of o.slice(0, s + (includeAssistant ? 1 : 0))) {',
    ],
    [
      'message:a,parentId:r.parentId,prefix:c',
      'message:a,parentId:includeAssistant ? r.id : r.parentId,prefix:c',
    ],
  ],
};

function transform(source, kind, file) {
  if (HISTORICAL_CONTRACT.test(source)) throw new Error(`${file}: historical managed fork owner`);
  assertCurrentPatchContract(source, CONTRACT, file, false);
  const marker = `/*${CONTRACT}*/`;
  const markerStart = source.indexOf(marker);
  const current = markerStart >= 0;
  if (current && source.indexOf(marker, markerStart + marker.length) >= 0) throw new Error(`${file}: duplicate managed fork contract`);
  for (const [before, after] of edits[kind]) {
    if (!current && source.includes(after)) throw new Error(`${file}: unmarked managed fork owner seam`);
    const needle = current ? after : before;
    const start = source.indexOf(needle);
    if (start < 0 || source.indexOf(needle, start + needle.length) >= 0) {
      throw new Error(`${file}: managed fork owner seam changed or is partial: ${before.trim().split('\n')[0]}`);
    }
    if (!current) source = source.slice(0, start) + after + source.slice(start + before.length);
  }
  return current ? source : `${marker}\n${source}`;
}

function verifyBundle(source) {
  const owners = {
    mutatePreparedSessionAtMessage: [/hasGatewayAdminScope\d*\(/, /targetKey requires operator\.admin/, /includeEntry is unavailable for linked sessions/, /includeEntry: includeForkEntry/, /requireFreshTarget: requestedForkTarget !== void 0/],
    mutateSqliteSessionAtMessage: [/includeEntry: \w+ === "fork" && \w+\.includeEntry === true/, /requireFreshTarget: \w+ === "fork" && \w+\.requireFreshTarget === true/],
    mutateSqliteSessionAtMessageInTransaction: [/if \(\w+\.mode === "fork" && \w+\.requireFreshTarget && hasManagedForkTarget\([^\n]+[\s\S]*?appendTranscriptEventsInTransaction\d*\(/],
    hasManagedForkTarget: [/\.selectFrom\("session_nodes"\)/, /\.selectFrom\("session_windows"\)/],
    planSessionMessageCut: [/resolveForkPrefix\d*\([^\n]+\w+\.includeEntry === true\)/,
      /readMessageCutEditorFields\d*\(\w+\.message\?\.role === "user" \? \w+\.message : void 0\)/],
    resolveForkPrefix: [/\.stopReason === "stop"/, /\.stopReason === "length"/, /\.slice\(0, \w+ \+ \(includeAssistant \? 1 : 0\)\)/],
  };
  for (const [owner, requirements] of Object.entries(owners)) {
    const { text } = functionRange(source, owner);
    if (requirements.some(requirement => !requirement.test(text))) throw new Error(`Bundled managed fork binding changed: ${owner}`);
  }
  const protocolBindings = {
    schema: /\bSessionsForkParamsSchema\s*=\s*[^\n]*closedObject\w*\(\{\s*\.\.\.SessionsRewindParamsSchema\.properties,\s*targetKey:\s*\w+\.Optional\(\w+\),\s*includeEntry:\s*\w+\.Optional\(\w+\.Boolean\(\)\)/u,
    generated: /function check_2539\(value\) \{[\s\S]{1,300}const \{ targetKey(?:: \w+)?, includeEntry(?:: \w+)?, \.\.\.base\d* \} = Object\.getOwnPropertyDescriptors\(value\);/u,
    fork: /isSessionsForkParams\s*=\s*\(\w+\)\s*=>\s*check_2539\(/u,
    rewind: /isSessionsRewindParams\s*=\s*\(\w+\)\s*=>\s*check_2537\(/u,
    resolved: /validateSessionsForkParams\s*=\s*[^\n]*createProtocolValidator\w*\(SessionsForkParamsSchema, isSessionsForkParams\)/u,
  };
  for (const [binding, contract] of Object.entries(protocolBindings)) {
    if (!contract.test(source)) throw new Error(`Bundled managed fork protocol binding changed: ${binding}`);
  }
}

function processTargets(root, verify) {
  const plans = Object.entries(TARGETS).map(([kind, relative]) => {
    const file = path.join(root, relative);
    const source = readRuntimeTextFile(file);
    return { file, relative, source, next: transform(source, kind, relative) };
  });
  const present = plans.filter(plan => plan.source === plan.next).length;
  if ((present && present !== plans.length) || (verify && present !== plans.length)) {
    throw new Error('Missing or mixed managed fork owners; rebuild the pristine runtime');
  }
  const bundle = path.join(root, 'gateway-bundle.mjs');
  if (fs.existsSync(bundle)) {
    if (present !== plans.length) throw new Error('Bundled managed fork requires patched source owners');
    verifyBundle(readRuntimeTextFile(bundle));
  }
  return plans.flatMap(plan => !verify && writeIfChanged(plan.file, plan.source, plan.next) ? [plan.relative] : []);
}

module.exports = {
  applyPatch: root => processTargets(root, false),
  verifyPatch: root => processTargets(root, true),
  __testing: { TARGETS, transform, verifyBundle },
};
