type CatalogPage<Item> = { items: readonly Item[]; nextCursor?: string };

export async function listMcpCatalog<Item>(read: (cursor?: string) => Promise<CatalogPage<Item>>, keyOf?: (item: Item) => string) {
  const items: Item[] = [];
  const seenCursors = new Set<string>();
  const seenItems = new Set<string>();
  let cursor: string | undefined;
  let remainingBytes = 65_536;
  for (let page = 0; page < 16; page++) {
    const response = await read(cursor);
    for (const item of response.items) {
      if (keyOf) {
        const key = keyOf(item);
        if (seenItems.has(key)) continue;
        seenItems.add(key);
      }
      remainingBytes -= Buffer.byteLength(JSON.stringify(item));
      if (remainingBytes < 0 || items.length >= 64) return { items, truncated: true };
      items.push(item);
    }
    cursor = response.nextCursor;
    if (!cursor) return { items, truncated: false };
    if (seenCursors.has(cursor)) break;
    seenCursors.add(cursor);
  }
  return { items, truncated: true };
}
