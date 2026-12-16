import type { Session } from 'electron';

type Usage = { mode: 'background' | 'clear'; count: number };
const usage = new WeakMap<Session, Usage>();

/** Shared background pages and an exclusive user storage clear cannot overlap on a profile. */
export function holdBrowserProfile(profile: Session, mode: Usage['mode']): (() => void) | undefined {
  const previous = usage.get(profile);
  if (previous && (mode === 'clear' || previous.mode === 'clear')) return;
  const current = previous ?? { mode, count: 0 };
  current.count++;
  usage.set(profile, current);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    if (--current.count === 0) usage.delete(profile);
  };
}
