import { AsyncLocalStorage } from 'node:async_hooks';

const restrictedNames = [
  '.*', 'id_rsa', 'id_rsa.*', 'id_dsa', 'id_dsa.*', 'id_ecdsa', 'id_ecdsa.*', 'id_ed25519', 'id_ed25519.*',
  'credentials', 'credentials.*', 'secret', 'secret.*', 'secrets', 'secrets.*', '*.env', '*.pem', '*.key', '*.pfx', '*.p12',
];
const restricted = new RegExp('^(?:' + restrictedNames.map(name => name.replaceAll('.', '\\.').replaceAll('*', '.*')).join('|') + ')$', 'i');

export function privateWorkspacePath(path: string) {
  return path.split(/[\\/]/).some(name => restricted.test(name));
}

export const workspaceSearch = new AsyncLocalStorage<{ root: string; target?: string }>();

export function workspaceSearchCommand(argv: readonly string[], target: string | undefined) {
  const separator = argv.indexOf('--');
  const options = separator === -1 ? argv : argv.slice(0, separator);
  const exclusions = restrictedNames.flatMap(name => ['--iglob=!**/' + name, '--iglob=!**/' + name + '/**']);
  return target === undefined ? [...options, ...exclusions] : [...options, ...exclusions, '--', target];
}
