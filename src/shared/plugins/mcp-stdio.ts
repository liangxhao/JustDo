export type McpStdioPlatform = 'win32' | 'posix';

const windowsQualifiedPath = /^(?:[a-z]:[\\/]|[\\/]{2}(?![?.][\\/])[^\\/]+[\\/][^\\/]+(?:[\\/]|$))/i;

export function isMcpStdioCommand(command: string, args: readonly string[], cwd: string | undefined, platform: McpStdioPlatform) {
  // A Windows drive-relative path can resolve to a different program on another drive.
  const qualified = (path: string) => platform === 'win32' ? windowsQualifiedPath.test(path) : path.startsWith('/');
  if (cwd !== undefined && !qualified(cwd)) return false;
  const extension = command === 'node' ? /\.[cm]?js$/i : command === 'python' ? /\.py$/i : undefined;
  if (extension) return !!args[0] && qualified(args[0]) && extension.test(args[0]);
  return qualified(command) && (platform !== 'win32' || /\.exe$/i.test(command));
}
