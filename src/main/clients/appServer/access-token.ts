import { timingSafeEqual } from 'node:crypto';

export function sameSecret(expected: string, offered: string | null | undefined) {
  return typeof offered === 'string' && offered.length === expected.length && /^[0-9a-f]{64}$/.test(offered)
    && timingSafeEqual(Buffer.from(expected), Buffer.from(offered));
}
