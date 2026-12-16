import { defaultBrowserProfile } from '../../../shared/browser/browser.js';
import type { DeviceJob } from '../../../shared/protocol.js';
import type { browserTools } from './browser-tools.js';

type Driver = ReturnType<typeof browserTools>;
const unavailable = () => Object.assign(new Error('The browser profile is unavailable. Use profiles to list available profiles.'),
  { code: 'BROWSER_NOT_DISPATCHED' });

export function browserProfileTools(prepareProfile: (profile: string) => Promise<unknown>,
  ownsTarget: (profile: string, id: string) => boolean, create: (profile: string) => Driver) {
  const drivers = new Map<string, Driver>();
  const tickets = new Map<string, { driver: Driver; runId: string }>();

  return {
    async prepare(value: unknown, job: DeviceJob) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw unavailable();
      const { profile: name = defaultBrowserProfile, ...input } = value as Record<string, unknown>;
      if (typeof name !== 'string' || (typeof input.targetId === 'string' && !ownsTarget(name, input.targetId))) throw unavailable();
      let driver = drivers.get(name);
      if (!driver) {
        try { await prepareProfile(name); }
        catch { throw unavailable(); }
        driver = drivers.get(name) ?? create(name);
        drivers.set(name, driver);
      }
      const proposal = await driver.prepare(input, job);
      tickets.set(proposal.id, { driver, runId: job.runId });
      return proposal;
    },
    async execute(id: string) {
      const owner = tickets.get(id);
      if (!owner) throw unavailable();
      tickets.delete(id);
      return owner.driver.execute(id);
    },
    cancel(id: string) {
      tickets.get(id)?.driver.cancel(id);
      tickets.delete(id);
    },
    invalidate(keepEmulation = false, sameDocument = false) {
      tickets.clear();
      for (const driver of drivers.values()) driver.invalidate(keepEmulation, sameDocument);
    },
    finishRun(runId: string) {
      for (const [id, ticket] of tickets) if (ticket.runId === runId) tickets.delete(id);
      for (const driver of drivers.values()) driver.finishRun(runId);
    },
    automating: () => [...drivers.values()].some(driver => driver.automating()),
  };
}
