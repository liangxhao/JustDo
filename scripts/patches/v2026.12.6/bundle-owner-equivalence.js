'use strict';

const esbuild = require('esbuild');
const ts = require('typescript');
const { editNativeSource } = require('../../openclaw/native-support-contract.cjs');
const { collect, functionRange, parse } = require('./prepared-read-patch-shapes.js');

function canonicalOwner(source, externalAliases) {
  const normalize = (code, minifyWhitespace) => esbuild.transformSync(code, {
    target: 'node24', format: 'esm', minifySyntax: true, minifyWhitespace,
  }).code;
  const original = normalize(source, false);
  const ast = parse(original);
  const identifiers = collect(ast, ts.isIdentifier);
  const names = new Set(identifiers.map(node => node.text));
  const options = { allowJs: true, noLib: true, noResolve: true };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = file => file === ast.fileName ? ast : undefined;
  const checker = ts.createProgram([ast.fileName], options, host).getTypeChecker();
  const bindings = new Map();
  for (const node of identifiers) {
    const symbol = checker.getSymbolAtLocation(node);
    if (!symbol || bindings.has(symbol)) continue;
    if (symbol.declarations?.some(decl => decl.name === node && (
      ts.isParameter(decl) || ts.isVariableDeclaration(decl) || ts.isBindingElement(decl) ||
      ts.isFunctionDeclaration(decl) || ts.isFunctionExpression(decl) || ts.isClassDeclaration(decl)
    ))) {
      let name = `__nativeOwnerLocal${bindings.size}`;
      while (names.has(name)) name += '_';
      bindings.set(symbol, name);
    }
  }
  const actualAliases = new Map();
  const changes = [];
  for (const node of identifiers) {
    const parent = node.parent;
    const shorthand = ts.isShorthandPropertyAssignment(parent) && parent.name === node;
    const symbol = shorthand
      ? checker.getShorthandAssignmentValueSymbol(parent)
      : checker.getSymbolAtLocation(node);
    let replacement = bindings.get(symbol);
    if (!replacement && !symbol && !(ts.isPropertyAccessExpression(parent) && parent.name === node) &&
      !(ts.isPropertyAssignment(parent) && parent.name === node) &&
      !(ts.isBindingElement(parent) && parent.propertyName === node)) {
      const alias = externalAliases.find(([name, emitted]) => name === node.text || emitted.test(node.text));
      if (alias) {
        [replacement] = alias;
        const previous = actualAliases.get(replacement);
        if (previous && previous !== node.text) throw new Error(`Mixed bundle owner binding: ${replacement}`);
        actualAliases.set(replacement, node.text);
      }
    }
    if (!replacement || replacement === node.text) continue;
    if (shorthand || (ts.isBindingElement(parent) && !parent.propertyName && !parent.dotDotDotToken &&
      ts.isObjectBindingPattern(parent.parent))) replacement = `${node.text}: ${replacement}`;
    changes.push({ start: node.getStart(ast), end: node.end, text: replacement });
  }
  return normalize(editNativeSource(original, changes), true);
}

// Source selectors validate the injected shape before this comparison. Compare
// the complete bundled owner, including surrounding admission and replay guards.
// Esbuild can rename both shadowed locals and imported module-level helpers.
function verifyBundledOwner(source, bundle, name, externalAliases = []) {
  const ownerText = input => {
    const owner = functionRange(input, name);
    return input.slice(owner.start - 6, owner.start) === 'async ' ? `async ${owner.text}` : owner.text;
  };
  const expected = canonicalOwner(ownerText(source), []);
  const actual = canonicalOwner(ownerText(bundle), externalAliases);
  if (actual !== expected) throw new Error(`Bundled native owner changed: ${name}`);
}

module.exports = { verifyBundledOwner };
