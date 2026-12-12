/** Resolve the SDK subpath in unit tests without admitting native session access. */
export async function captureSessionEntryCurrentCheckAsync(): Promise<never> {
  throw new Error('Native session entry authority requires an explicit test fixture.');
}

export function composeSessionEntryCommitGuards(): never {
  throw new Error('Native session commit authority requires an explicit test fixture.');
}
