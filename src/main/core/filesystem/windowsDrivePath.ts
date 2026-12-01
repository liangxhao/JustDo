/** Normalize the Windows drive-path forms used by the system open actions. */
export function normalizeWindowsDrivePath(value: string): string {
  const unixDrive = /^[/\\]([A-Za-z])[/\\](.+)$/u.exec(value);
  if (unixDrive) {
    return `${unixDrive[1].toUpperCase()}:\\${unixDrive[2].replace(/[/\\]+/gu, '\\')}`;
  }
  const drivePath = /^\/(?=[A-Za-z]:)/u.test(value) ? value.slice(1) : value;
  return /^[A-Za-z]:[/\\]/u.test(drivePath)
    ? drivePath[0].toUpperCase() + drivePath.slice(1).replace(/\//gu, '\\')
    : drivePath;
}
