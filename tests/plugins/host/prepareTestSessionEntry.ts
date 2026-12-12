export function prepareTestSessionEntry<Entry extends { sessionId?: string; lifecycleRevision?: string }>(
  read: () => Entry | undefined,
) {
  const entry = read();
  let active = true;
  return {
    entry,
    source() {
      const current = read();
      if (!active || current?.sessionId !== entry?.sessionId ||
          current?.lifecycleRevision !== entry?.lifecycleRevision)
        throw new Error('Native session changed.');
    },
    release() {
      active = false;
    },
  };
}
