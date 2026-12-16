import { acceptsExtensionConfigurationValue,
  type ExtensionConfigurationField, type ExtensionConfigurationValue } from '../../shared/plugins/extension-configuration.js';

const unsupportedRules = [
  '$ref', '$dynamicRef', '$recursiveRef', 'allOf', 'anyOf', 'oneOf', 'not', 'if', 'then', 'else',
  'dependencies', 'dependentSchemas', 'dependentRequired', 'patternProperties', 'propertyNames',
  'unevaluatedProperties', 'minProperties', 'maxProperties', 'const', 'pattern', 'multipleOf',
];
const unsafeSegments = new Set(['__proto__', 'prototype', 'constructor']);
const stringBounds = ['minLength', 'maxLength'] as const;
const numberBounds = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum'] as const;
const maxFields = 128;
const maxChoices = 64;
const maxStringLength = 4096;

function isRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function safePath(path: string, wildcard = false) {
  return path.length <= 256 && path.split('.').every(segment =>
    (wildcard && segment === '*') || (/^[A-Za-z_][A-Za-z0-9_-]*$/.test(segment) && !unsafeSegments.has(segment)));
}

type ProtectedPath = { terminal?: true; children: Map<string, ProtectedPath> };

function protectedPathIndex(paths: readonly string[]) {
  const root: ProtectedPath = { children: new Map() };
  for (const path of paths) {
    if (!safePath(path, true)) continue;
    let node = root;
    for (const segment of path.split('.')) {
      let child = node.children.get(segment);
      if (!child) node.children.set(segment, child = { children: new Map() });
      node = child;
    }
    node.terminal = true;
  }
  return root;
}

/** A protected object also protects its descendants; a wildcard matches one path segment. */
function matchesProtectedPath(node: ProtectedPath | undefined, path: readonly string[], index = 0): boolean {
  if (!node) return false;
  if (node.terminal) return true;
  if (index === path.length) return false;
  return matchesProtectedPath(node.children.get(path[index]), path, index + 1) ||
    matchesProtectedPath(node.children.get('*'), path, index + 1);
}

function protectedField(node: Record<string, unknown>) {
  return node.sensitive === true || node.secret === true || node.hidden === true || node.disabled === true ||
    node.readOnly === true || node.writeOnly === true || node.format === 'password';
}

function unsupported(node: Record<string, unknown>) {
  return protectedField(node) || unsupportedRules.some(rule => Object.hasOwn(node, rule));
}

function nestedValue(data: unknown, path: string) {
  return path.split('.').reduce<unknown>((parent, key) =>
    isRecord(parent) && Object.hasOwn(parent, key) ? parent[key] : undefined, data);
}

function setNestedValue(target: Record<string, unknown>, path: string, value: ExtensionConfigurationValue | null) {
  const segments = path.split('.');
  const key = segments.pop()!;
  let parent = target;
  const ancestors: { parent: Record<string, unknown>; segment: string; child: Record<string, unknown> }[] = [];
  for (const segment of segments) {
    const existing = Object.hasOwn(parent, segment) ? parent[segment] : undefined;
    let child: Record<string, unknown>;
    if (isRecord(existing)) child = existing;
    else if (value === null) return;
    else parent[segment] = child = {};
    ancestors.push({ parent, segment, child });
    parent = child;
  }
  if (value !== null) {
    parent[key] = value;
    return;
  }
  if (!Object.hasOwn(parent, key)) return;
  delete parent[key];
  for (const ancestor of ancestors.reverse()) {
    if (Object.keys(ancestor.child).length) break;
    delete ancestor.parent[ancestor.segment];
  }
}

function declaredField(root: unknown, path: string, hint: Record<string, unknown>): ExtensionConfigurationField | undefined {
  let schema = root;
  let required = true;
  for (const segment of path.split('.')) {
    if (!isRecord(schema) || unsupported(schema) || (schema.type !== undefined && schema.type !== 'object') ||
        Object.hasOwn(schema, 'enum') || !isRecord(schema.properties) || !Object.hasOwn(schema.properties, segment)) return;
    // An optional group with required children needs a complete group edit.
    if (!required && Array.isArray(schema.required) && schema.required.length > 0) return;
    required = Array.isArray(schema.required) && schema.required.includes(segment);
    schema = schema.properties[segment];
  }
  if (!isRecord(schema) || unsupported(schema)) return;
  const { type, format } = schema;
  if (type !== 'string' && type !== 'number' && type !== 'integer' && type !== 'boolean') return;
  if (format !== undefined && (type !== 'string' || (format !== 'uri' && format !== 'uri-reference'))) return;
  const label = typeof hint.label === 'string' ? hint.label.trim().slice(0, 128) : '';
  const help = typeof hint.help === 'string' ? hint.help.trim().slice(0, 512) : '';
  const field: ExtensionConfigurationField = {
    path, type, label: label || path.slice(0, 128),
    ...(help && { help }),
    ...(format !== undefined && { format }),
    ...(required && { required }),
  };
  for (const key of [...stringBounds, ...numberBounds]) {
    const bound = schema[key];
    if (bound === undefined) continue;
    const length = key === 'minLength' || key === 'maxLength';
    if (typeof bound !== 'number' || !Number.isFinite(bound) ||
        (length ? type !== 'string' || !Number.isInteger(bound) || bound < 0 : type !== 'number' && type !== 'integer')) return;
    field[key] = bound;
  }
  if (type === 'string') field.maxLength = Math.min(field.maxLength ?? maxStringLength, maxStringLength);
  if ((field.minLength ?? 0) > (field.maxLength ?? Infinity) ||
      (field.minimum ?? -Infinity) > (field.maximum ?? Infinity) ||
      (field.exclusiveMinimum ?? -Infinity) >= (field.exclusiveMaximum ?? Infinity) ||
      (field.exclusiveMinimum ?? -Infinity) >= (field.maximum ?? Infinity) ||
      (field.minimum ?? -Infinity) >= (field.exclusiveMaximum ?? Infinity)) return;
  if (schema.enum !== undefined) {
    if (!Array.isArray(schema.enum) || !schema.enum.length || schema.enum.length > maxChoices) return;
    const choices = schema.enum.filter((value: unknown): value is ExtensionConfigurationValue =>
      acceptsExtensionConfigurationValue(field, value));
    if (choices.length !== schema.enum.length) return;
    field.choices = [...new Set(choices)];
  }
  if (acceptsExtensionConfigurationValue(field, schema.default)) field.defaultValue = schema.default;
  return field;
}

function declaredFields(manifest: unknown): ExtensionConfigurationField[] {
  if (!isRecord(manifest) || !isRecord(manifest.uiHints)) return [];
  const hints = Object.entries(manifest.uiHints);
  const contracts = isRecord(manifest.configContracts) ? manifest.configContracts : {};
  const secretInputs = isRecord(contracts.secretInputs) ? contracts.secretInputs : {};
  const protectedPaths = protectedPathIndex([
    ...hints.flatMap(([path, hint]) => isRecord(hint) && protectedField(hint) ? [path] : []),
    ...[secretInputs.paths, contracts.dangerousFlags].flatMap(paths => Array.isArray(paths) ? paths.flatMap(
      entry => isRecord(entry) && typeof entry.path === 'string' ? [entry.path] : [],
    ) : []),
  ]);
  const fields: ExtensionConfigurationField[] = [];
  for (const [path, hint] of hints) {
    if (!isRecord(hint) || hint.configurable !== true || !safePath(path) ||
        matchesProtectedPath(protectedPaths, path.split('.'))) continue;
    const field = declaredField(manifest.configSchema, path, hint);
    if (field) fields.push(field);
    if (fields.length === maxFields) break;
  }
  return fields;
}

/** Project only opted-in, bounded primitive fields and accepted overrides into the desktop editor. */
export function extensionConfigurationFields(manifest: unknown, overrides?: Record<string, unknown>): ExtensionConfigurationField[] {
  return declaredFields(manifest).map(field => {
    const value = nestedValue(overrides, field.path);
    return acceptsExtensionConfigurationValue(field, value) ? { ...field, value } : field;
  });
}

/** Apply the submitted field edits while preserving other keys in the profile row. */
export function updateExtensionConfiguration(manifest: unknown, previous: Record<string, unknown>, changes: unknown): Record<string, unknown> {
  if (!Array.isArray(changes)) throw new Error('Invalid extension configuration');
  const fields = new Map(declaredFields(manifest).map(field => [field.path, field]));
  if (changes.length > fields.size) throw new Error('Invalid extension configuration');
  const next = structuredClone(previous);
  const changed = new Set<string>();
  for (const change of changes) {
    if (!isRecord(change) || typeof change.path !== 'string' || changed.has(change.path))
      throw new Error('Invalid extension configuration');
    const field = fields.get(change.path);
    const value = change.value;
    if (!field || (value === null && field.required && field.defaultValue === undefined) ||
        (value !== null && !acceptsExtensionConfigurationValue(field, value)))
      throw new Error('Invalid extension configuration');
    changed.add(change.path);
    setNestedValue(next, field.path, value);
  }
  return next;
}

/** Detach only currently admitted overrides and defaults for use by the runtime plugin. */
export function extensionConfigurationForMount(manifest: unknown, overrides: Record<string, unknown>): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const field of extensionConfigurationFields(manifest, overrides)) {
    const value = field.value ?? field.defaultValue;
    if (value !== undefined) setNestedValue(values, field.path, value);
  }
  return values;
}
