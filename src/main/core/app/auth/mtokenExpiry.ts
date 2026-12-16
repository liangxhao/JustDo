const ISO_DEADLINE = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

/** Normalize the supported timestamp formats to epoch milliseconds. */
export function parseMtokenExpiry(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value)) {
    if (value >= 1_000_000_000 && value <= 9_999_999_999) return value * 1_000;
    if (value >= 1_000_000_000_000 && value <= 8_640_000_000_000_000) return value;
  }
  if (typeof value !== 'string') return undefined;
  const match = ISO_DEADLINE.exec(value);
  if (!match) return undefined;
  const date = new Date(`${match[1]}T00:00:00Z`);
  // Date.parse can normalize invalid calendar dates such as February 30.
  if (!Number.isFinite(date.getTime()) || !date.toISOString().startsWith(`${match[1]}T`)) return undefined;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : undefined;
}

export function isMtokenExpired(expiresAt: number | undefined): boolean {
  return expiresAt !== undefined && expiresAt <= Date.now();
}
