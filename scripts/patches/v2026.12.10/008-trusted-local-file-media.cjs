'use strict';

// Capability: deliver trusted local MEDIA files whose MIME type cannot be detected and keep the
// original MEDIA references in the chat display projection.
// Target: openclaw@2026.12.10 managed outgoing media preparation, HTTP disposition, and chat history.
// Scope: trusted local generic downloads plus original MEDIA reference retention for JustDo's
// local desktop renderer.
// Safety: media admission and size checks stay unchanged.
// Remove when: upstream safely downloads generic trusted local files and exposes original MEDIA
// references to authenticated local chat clients.

const fs = require('fs');
const path = require('path');
const { parseExpressionAt } = require('acorn');
const {
  countOccurrences,
  findFilesContaining,
  findMatchingDelimiter,
  isGatewayBundlePath,
  readRuntimeTextFile,
  writeIfChanged,
} = require('./_patch-utils.js');
const { assertTargetPaths } = require('./prepared-read-patch-shapes.js');
const { verifyBundledOwner } = require('./bundle-owner-equivalence.js');
const MARKER = 'RUNTIME_TRUSTED_LOCAL_FILE_MEDIA_V2026_12_10';
const PROJECTION_MARKER = 'RUNTIME_RETAIN_ASSISTANT_MEDIA_URLS_V2026_12_10';
const DOCUMENT_SET_PATTERN =
  /\bMANAGED_DOCUMENT_MIME_TYPES\s*=\s*(?:\/\*[^*]*\*\/\s*)?new Set\(\[/gu;
const ORIGINAL_DOCUMENT_MIME_PATTERN =
  /(["'`])application\/json\1\s*,(\s*)(["'`])application\/msword\3/gu;
const PATCHED_DOCUMENT_MIME_PATTERN =
  /(["'`])application\/json\1\s*,(\s*)(["'`])application\/octet-stream\3\s*,(\s*)(["'`])application\/msword\5/gu;
const ORIGINAL_CONTENT_TYPE_PATTERN =
  /((?:(?:const|let)\s+|,)\s*([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\.contentType\s*\?\?\s*([A-Za-z_$][\w$]*)\.mimeType)\s*;/gu;
const PATCHED_CONTENT_TYPE_PATTERN =
  /((?:(?:const|let)\s+|,)\s*([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\.contentType\s*\?\?\s*([A-Za-z_$][\w$]*)\.mimeType)\s*\?\?\s*\(\s*([A-Za-z_$][\w$]*)\s*&&\s*\4\.trustedLocal\s*\?\s*(["'`])application\/octet-stream\6\s*:\s*(?:void\s+0|undefined)\s*\)\s*;(?:\/\*RUNTIME_TRUSTED_LOCAL_FILE_MEDIA_V2026_12_10\*\/)?/gu;
const ORIGINAL_KIND_GUARD_PATTERN =
  /((?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*resolveManagedMediaKind\(\s*([A-Za-z_$][\w$]*)\s*\)\s*;)\s*if\s*\(\s*!\2\s*\)\s*(\{\s*[\w$]+\s*=\s*["`']unsupported-format["`']\s*;\s*throw new Error\(["`']Managed media attachment has an unsupported content type["`']\);?\s*\})/gu;
const PATCHED_KIND_GUARD_PATTERN =
  /((?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*resolveManagedMediaKind\(\s*([A-Za-z_$][\w$]*)\s*\)\s*;)\s*if\s*\(\s*!\2\s*\|\|\s*\(?\s*normalizeMimeType\(\s*\3\s*\)\s*===\s*(["'`])application\/octet-stream\4\s*&&\s*!\(\s*([A-Za-z_$][\w$]*)\s*&&\s*([A-Za-z_$][\w$]*)\.trustedLocal\s*\)\s*\)?\s*\)\s*\{\s*[\w$]+\s*=\s*["`']unsupported-format["`']\s*;\s*throw new Error\(["`']Managed media attachment has an unsupported content type["`']\);?\s*\}/gu;

function expectedCount(runtimeDir) {
  return fs.existsSync(path.join(runtimeDir, 'gateway-bundle.mjs')) ? 2 : 1;
}

function managedMediaTargets(runtimeDir) {
  return findFilesContaining(runtimeDir, [
    'function resolveManagedMediaKind(',
    'Managed media attachment has no detectable content type',
  ]);
}

function findDocumentMimeSet(content, filePath) {
  const matches = [...content.matchAll(DOCUMENT_SET_PATTERN)];
  if (matches.length !== 1) {
    throw new Error(
      `${filePath}: managed document MIME set count is ${matches.length}, expected 1`,
    );
  }
  const bodyStart = matches[0].index + matches[0][0].lastIndexOf('[');
  const bodyEnd = findMatchingDelimiter(
    content,
    bodyStart,
    '[',
    ']',
    `${filePath}: managed document MIME set`,
  );
  return { bodyStart, bodyEnd, body: content.slice(bodyStart + 1, bodyEnd) };
}

function findFunctionSegment(content, filePath, functionName) {
  const signature = `function ${functionName}(`;
  const start = content.indexOf(signature);
  if (start < 0 || content.indexOf(signature, start + signature.length) >= 0) {
    throw new Error(`${filePath}: ${functionName} function could not be identified exactly`);
  }
  const expressionStart = content.slice(start - 6, start) === 'async ' ? start - 6 : start;
  const owner = parseExpressionAt(content, expressionStart, { ecmaVersion: 'latest', sourceType: 'module' });
  if (owner.type !== 'FunctionExpression' || owner.id?.name !== functionName)
    throw new Error(`${filePath}: native ${functionName} function changed`);
  return { start, end: owner.end, body: content.slice(start, owner.end) };
}

function replaceRange(content, range, updatedBody) {
  return content.slice(0, range.bodyStart + 1) + updatedBody + content.slice(range.bodyEnd);
}

function replaceSegment(content, range, updatedBody) {
  return content.slice(0, range.start) + updatedBody + content.slice(range.end);
}

function matchState(content, filePath) {
  const documentSet = findDocumentMimeSet(content, filePath);
  const prepare = findFunctionSegment(content, filePath, 'createManagedOutgoingMediaBlocks');
  return {
    documentSet,
    prepare,
    originalDocument: [...documentSet.body.matchAll(ORIGINAL_DOCUMENT_MIME_PATTERN)],
    patchedDocument: [...documentSet.body.matchAll(PATCHED_DOCUMENT_MIME_PATTERN)],
    originalContentType: [...prepare.body.matchAll(ORIGINAL_CONTENT_TYPE_PATTERN)],
    patchedContentType: [...prepare.body.matchAll(PATCHED_CONTENT_TYPE_PATTERN)],
    originalKindGuard: [...prepare.body.matchAll(ORIGINAL_KIND_GUARD_PATTERN)],
    patchedKindGuard: [...prepare.body.matchAll(PATCHED_KIND_GUARD_PATTERN)],
  };
}

function isExactPatchedState(state, markerCount, filePath) {
  if (
    state.patchedDocument.length !== 1 ||
    state.patchedContentType.length !== 1 ||
    state.patchedKindGuard.length !== 1 ||
    state.originalDocument.length > 0 ||
    state.originalContentType.length > 0 ||
    state.originalKindGuard.length > 0
  ) {
    return false;
  }
  const contentType = state.patchedContentType[0];
  const kindGuard = state.patchedKindGuard[0];
  if (
    contentType[2] !== kindGuard[3] ||
    contentType[4] !== kindGuard[6] ||
    contentType[5] !== kindGuard[5]
  ) {
    return false;
  }
  const markerInContentType = contentType[0].includes(`/*${MARKER}*/`);
  if (isGatewayBundlePath(filePath)) {
    return markerCount === 0 || (markerCount === 1 && markerInContentType);
  }
  return markerCount === 1 && markerInContentType;
}

function transformManagedMedia(content, filePath) {
  const markerCount = countOccurrences(content, MARKER);
  const state = matchState(content, filePath);
  if (isExactPatchedState(state, markerCount, filePath)) {
    return isGatewayBundlePath(filePath) && markerCount === 1
      ? content.replace(`/*${MARKER}*/`, '')
      : content;
  }

  const hasAnyPatchedShape =
    state.patchedDocument.length > 0 ||
    state.patchedContentType.length > 0 ||
    state.patchedKindGuard.length > 0 ||
    markerCount > 0 ||
    content.includes('JUSTDO_TRUSTED_LOCAL_FILE_MEDIA');
  if (hasAnyPatchedShape) {
    throw new Error(
      `${filePath}: historical or partial trusted local file media patch detected ` +
        `(marker=${markerCount}, document=${state.originalDocument.length}/${state.patchedDocument.length}, ` +
        `contentType=${state.originalContentType.length}/${state.patchedContentType.length}, ` +
        `kindGuard=${state.originalKindGuard.length}/${state.patchedKindGuard.length})`,
    );
  }
  if (
    state.originalDocument.length !== 1 ||
    state.originalContentType.length !== 1 ||
    state.originalKindGuard.length !== 1
  ) {
    throw new Error(
      `${filePath}: trusted local file media pristine anchors are ambiguous: ${state.originalDocument.length}/${state.originalContentType.length}/${state.originalKindGuard.length}`,
    );
  }

  const originalContentType = state.originalContentType[0];
  const originalKindGuard = state.originalKindGuard[0];
  if (originalContentType[2] !== originalKindGuard[3] || originalContentType[4] === undefined) {
    throw new Error(`${filePath}: trusted local file media variables do not match`);
  }
  const contentTypeName = originalContentType[2];
  const itemName = originalContentType[4];
  const mediaKindName = originalKindGuard[2];
  const localPathName = (() => {
    const localPathPattern =
      /(?:^|[,;])\s*(?:(?:const|let)\s+)?([A-Za-z_$][\w$]*)\s*=\s*[^,;]*resolveLocalMediaPath\(/gu;
    const matches = [...state.prepare.body.matchAll(localPathPattern)];
    if (matches.length !== 1) {
      throw new Error(
        `${filePath}: local media path variable count is ${matches.length}, expected 1`,
      );
    }
    return matches[0][1];
  })();
  if (originalKindGuard[3] !== contentTypeName) {
    throw new Error(`${filePath}: managed media kind uses an unexpected content type variable`);
  }

  const documentMatch = state.originalDocument[0];
  const documentBody = state.documentSet.body.replace(
    ORIGINAL_DOCUMENT_MIME_PATTERN,
    `${documentMatch[1]}application/json${documentMatch[1]},${documentMatch[2]}` +
      `${documentMatch[3]}application/octet-stream${documentMatch[3]},${documentMatch[2]}` +
      `${documentMatch[3]}application/msword${documentMatch[3]}`,
  );
  const marker = isGatewayBundlePath(filePath) ? '' : `/*${MARKER}*/`;
  const contentTypeReplacement =
    `${originalContentType[1]} ?? (${localPathName} && ${itemName}.trustedLocal ? ` +
    `"application/octet-stream" : void 0);${marker}`;
  const kindGuard = originalKindGuard;
  const kindGuardReplacement =
    `${kindGuard[1]}if (!${mediaKindName} || (` +
    `normalizeMimeType(${contentTypeName}) === "application/octet-stream" && ` +
    `!(${localPathName} && ${itemName}.trustedLocal))) ` +
    kindGuard[4];
  const prepareWithGuard = state.prepare.body
    .replace(ORIGINAL_CONTENT_TYPE_PATTERN, contentTypeReplacement)
    .replace(ORIGINAL_KIND_GUARD_PATTERN, kindGuardReplacement);
  const withPrepare = replaceSegment(content, state.prepare, prepareWithGuard);
  const updated = replaceRange(withPrepare, findDocumentMimeSet(withPrepare, filePath), documentBody);

  const finalState = matchState(updated, filePath);
  const finalMarkerCount = countOccurrences(updated, MARKER);
  if (!isExactPatchedState(finalState, finalMarkerCount, filePath)) {
    throw new Error(`${filePath}: trusted local file media patch produced an invalid shape`);
  }
  return updated;
}

const PROJECTION_OWNER = 'takeAssistantManagedMediaUrlsForDisplay';
// Keep the native assistant-only URL selection. The main chunk and worker use
// different local bindings, but both must leave the original delivery untouched.
const PROJECTIONS = [
  {
    file: 'dist/chat-display-projection.canvas-CVQBeU9a.mjs',
    read: 'function takeAssistantManagedMediaUrlsForDisplay(e,t){const n=t===`assistant`?asOptionalRecord(e.openclawDelivery):void 0;const r=Array.isArray(n?.mediaUrls)?n.mediaUrls.filter(e=>typeof e===`string`):[];',
    remove: 'if(!n||!Object.hasOwn(n,`mediaUrls`))return{changed:false,urls:r};const i={...n};delete i.mediaUrls;if(Object.keys(i).length>0)e.openclawDelivery=i;else delete e.openclawDelivery;return{changed:true,urls:r}}',
    urls: 'r',
  },
  {
    file: 'dist/infra/shared-worker-host-chat-display-projection.sanitize-DttnYsZ5.mjs',
    read: 'function takeAssistantManagedMediaUrlsForDisplay(t,n){let r=n===`assistant`?e(t.openclawDelivery):void 0,i=Array.isArray(r?.mediaUrls)?r.mediaUrls.filter(e=>typeof e==`string`):[];',
    remove: 'if(!r||!Object.hasOwn(r,`mediaUrls`))return{changed:!1,urls:i};let a={...r};return delete a.mediaUrls,Object.keys(a).length>0?t.openclawDelivery=a:delete t.openclawDelivery,{changed:!0,urls:i}}',
    urls: 'i',
  },
];

function projectionTargets(runtimeDir) {
  return findFilesContaining(runtimeDir, [
    'function takeAssistantManagedMediaUrlsForDisplay(',
    '.openclawDelivery',
    '.mediaUrls',
  ]);
}

function retainedProjection({ read, urls }) {
  return read + `return { changed: false, urls: ${urls} };/*${PROJECTION_MARKER}*/}`;
}

function transformDisplayProjection(content, filePath) {
  if (isGatewayBundlePath(filePath)) {
    verifyBundledOwner(retainedProjection(PROJECTIONS[0]), content, PROJECTION_OWNER, [
      ['asOptionalRecord', /^asOptionalRecord\d+$/u],
    ]);
    return content;
  }
  const shape = PROJECTIONS.find(({ file }) => path.basename(filePath) === path.basename(file));
  if (!shape) throw new Error(`${filePath}: unexpected assistant MEDIA owner`);
  const range = findFunctionSegment(content, filePath, PROJECTION_OWNER);
  const current = retainedProjection(shape);
  if (range.body === current) return content;
  if (range.body !== shape.read + shape.remove)
    throw new Error(`${filePath}: historical or partial assistant MEDIA projection`);
  return replaceSegment(content, range, current);
}

function buildTransformMap(runtimeDir) {
  const mediaFiles = managedMediaTargets(runtimeDir);
  const projectionFiles = projectionTargets(runtimeDir);
  const bundle = expectedCount(runtimeDir) === 2 ? ['gateway-bundle.mjs'] : [];
  assertTargetPaths(runtimeDir, mediaFiles, ['dist/managed-image-attachments-Cm3dheVT.mjs', ...bundle], 'trusted local file media');
  assertTargetPaths(runtimeDir, projectionFiles, [
    ...PROJECTIONS.map(({ file }) => file),
    ...bundle,
  ], 'assistant MEDIA projection');
  const transforms = new Map();
  const add = (filePath, transform) =>
    transforms.set(filePath, [...(transforms.get(filePath) ?? []), transform]);
  for (const filePath of mediaFiles) add(filePath, transformManagedMedia);
  for (const filePath of projectionFiles) add(filePath, transformDisplayProjection);
  return transforms;
}

function applyPatch(runtimeDir) {
  assertNativeDispositions(runtimeDir);
  const states = [];
  const plans = [...buildTransformMap(runtimeDir)].map(([filePath, transformers]) => {
    const original = readRuntimeTextFile(filePath);
    const updated = transformers.reduce((current, transform) => {
      const next = transform(current, filePath);
      states.push(next === current);
      return next;
    }, original);
    return { filePath, original, updated };
  });
  if (states.some(Boolean) && !states.every(Boolean))
    throw new Error('Mixed pristine and patched trusted media targets');
  return plans.flatMap(({ filePath, original, updated }) =>
    writeIfChanged(filePath, original, updated) ? [path.relative(runtimeDir, filePath)] : [],
  );
}

function assertNativeDispositions(runtimeDir) {
  // 9.8 split the native disposition owner out of the attachment module. Check
  // it independently so the main attachment owner cannot silently be omitted.
  const dispositions = findFilesContaining(runtimeDir, [
    'function buildManagedMediaContentDisposition(',
  ]);
  if (dispositions.length !== expectedCount(runtimeDir))
    throw new Error('Native managed media disposition owners changed');
  for (const filePath of dispositions) {
    const content = readRuntimeTextFile(filePath);
    const body = findFunctionSegment(content, filePath, 'buildManagedMediaContentDisposition').body;
    if (!body.includes('buildAssistantMediaContentDisposition('))
      throw new Error('Native managed media disposition delegation changed');
  }
}

function verifyPatch(runtimeDir) {
  assertNativeDispositions(runtimeDir);
  for (const [filePath, transformers] of buildTransformMap(runtimeDir)) {
    const content = readRuntimeTextFile(filePath);
    if (transformers.some(transformer => transformer(content, filePath) !== content)) {
      throw new Error(`${filePath}: trusted local MEDIA capability is missing`);
    }
  }
}

module.exports = {
  applyPatch,
  verifyPatch,
  __testing: {
    MARKER,
    PROJECTION_MARKER,
    transform: transformManagedMedia,
    transformDisplayProjection,
  },
};
