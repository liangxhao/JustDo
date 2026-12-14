'use strict';

// Capability: use the session's persisted workspace for manually prepared MCP Apps.
// Target: openclaw@2026.12.10 manual App preparation omits the session cwd.
// Scope: reuse the session-run workspace resolver and pin the selected workspace.
// Safety: retain native session, client, configuration, and harness admission.
// Remove when: native App preparation resolves and rechecks the session workspace.

const fs = require('node:fs');
const path = require('node:path');
const { assertCurrentPatchContract, findFilesContaining, isGatewayBundlePath,
  readRuntimeTextFile, replaceUnique, writeIfChanged } = require('./_patch-utils.js');
const { assertTargetPaths, functionRange, same } = require('./prepared-read-patch-shapes.js');

const CONTRACT = 'RUNTIME_MCP_APP_SESSION_WORKSPACE_V2026_12_10';
const TARGET = 'dist/mcp-app-extensions--0Bswt9C.mjs';
const OWNER = 'prepareMcpAppExtensionRuntime';
const HELPER = 'resolveIngressWorkspaceOverrideForSessionRun';
const IMPORT = `import { r as ${HELPER} } from "./spawned-context-ZljECdlM.mjs";`;
const CURRENT = 'const current=(r=t.assertCurrent)=>{';
const WORKSPACE = 'const h=m.entry.spawnedWorkspaceDir??resolveAgentWorkspaceDir(c,r);';
const POLICY = 'i.entry.authProfileOverride!==d||i.entry.authProfileOverrideSource!==f||i.entry.sandboxMode!==p';
const RESOLVER = `const workspaceForEntry = entry => ${HELPER}({
    spawnedBy: entry.spawnedBy, workspaceDir: entry.spawnedWorkspaceDir, cwd: entry.spawnedCwd,
  }) ?? resolveAgentWorkspaceDir(c, r);`;

function verifyOwner(source, file) {
  const bundle = isGatewayBundlePath(file);
  assertCurrentPatchContract(source, CONTRACT, file, !bundle);
  const { text } = functionRange(source, OWNER);
  if (!bundle && !source.includes(IMPORT)) throw new Error(`${file}: missing native workspace binding`);
  const workspace = text.match(/const openedWorkspace = workspaceForEntry\(([\w$]+)\.entry\);/u);
  const suppliedWorkspace = text.match(/const ([\w$]+) = openedWorkspace;/u)?.[1];
  const resolver = text.match(/const workspaceForEntry = \(?([\w$]+)\)? => (resolveIngressWorkspaceOverrideForSessionRun\d*)\([\s\S]*?\) \?\? resolveAgentWorkspaceDir\(([\w$]+), ([\w$]+)\);/u);
  if (!workspace || !suppliedWorkspace || !resolver ||
      !same(resolver[0], RESOLVER.replace(/\bentry\b/gu, resolver[1])
        .replace(HELPER, resolver[2]).replace('(c, r)', `(${resolver[3]}, ${resolver[4]})`)) ||
      !/if \(workspaceForEntry\([\w$]+\.entry\) !== openedWorkspace\) throw new Error\("MCP App session workspace changed; reopen the App"\);/u.test(text) ||
      !new RegExp(`workspaceDir:\\s*${suppliedWorkspace}\\b`, 'u').test(text)) {
    throw new Error(`${file}: manual App workspace owner changed`);
  }
}

function transform(source, file = TARGET) {
  const bundle = isGatewayBundlePath(file);
  if (bundle || source.includes(CONTRACT)) {
    verifyOwner(source, file);
    return source;
  }
  assertCurrentPatchContract(source, CONTRACT, file, false);
  const range = functionRange(source, OWNER);
  let body = replaceUnique(range.text, CURRENT, `\t${RESOLVER}\n\tconst openedWorkspace = workspaceForEntry(s.entry);\n${CURRENT}`, file);
  const guard = `if(${POLICY})throw new Error(\`MCP App session runtime selection changed; reopen the App\`);`;
  body = replaceUnique(body, guard,
    `${guard}\n\t\tif (workspaceForEntry(i.entry) !== openedWorkspace) throw new Error("MCP App session workspace changed; reopen the App");`, file);
  body = replaceUnique(body, WORKSPACE, '\tconst h = openedWorkspace;', file);
  const updated = `// ${CONTRACT}\n${IMPORT}\n` + source.slice(0, range.start) + body + source.slice(range.end);
  verifyOwner(updated, file);
  return updated;
}

function processTargets(root, verify) {
  const bundle = fs.existsSync(path.join(root, 'gateway-bundle.mjs'));
  const files = findFilesContaining(root, `function ${OWNER}(`);
  assertTargetPaths(root, files, [TARGET, ...(bundle ? ['gateway-bundle.mjs'] : [])], OWNER);
  return files.flatMap(file => {
    const before = readRuntimeTextFile(file);
    if (verify || bundle) {
      verifyOwner(before, file);
      return [];
    }
    return writeIfChanged(file, before, transform(before, file)) ? [path.relative(root, file)] : [];
  });
}

module.exports = {
  applyPatch: root => processTargets(root, false),
  verifyPatch: root => processTargets(root, true),
  __testing: { transform, CONTRACT, TARGET },
};
