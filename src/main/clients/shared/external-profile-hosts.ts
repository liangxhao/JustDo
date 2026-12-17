import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { HostStartupPhase, type HostStartupMessage } from '../../../shared/agents/host-startup.js';
import { type ExternalConversationBinding, sameConversationBinding } from '../../../shared/external-conversations.js';
import { Status, type Command, type SessionView } from '../../../shared/protocol.js';
import type { ModelProfile } from '../../providers/profile.js';

type ActiveBinding = Extract<ExternalConversationBinding, { generation: string }>;
type ScopedLaunch = NonNullable<ReturnType<ModelProfile['launchForScope']>>;

type Owner = {
  binding: ActiveBinding;
  child: ChildProcess;
  ready: Promise<boolean>;
  exited: Promise<void>;
  models: ScopedLaunch['externalModels'];
  replacement: boolean;
  users: number;
  idle?: ReturnType<typeof setTimeout>;
  retiring?: Promise<void>;
  retireAgain?: true;
  stopping?: true;
};

export function externalProfileHosts(options: {
  enabled(): boolean;
  load(scope: string, allowReplacement: boolean): Promise<ScopedLaunch | undefined>;
  spawn(launch: ScopedLaunch): ChildProcess;
  barrier(child: ChildProcess): Promise<boolean>;
  message(child: ChildProcess, binding: ActiveBinding, message: unknown): void;
  changed(scope: string): void;
  disconnected?(child: ChildProcess): void;
  startupTimeout: number;
  idleGraceMs?: number;
}) {
  const owners = new Map<string, Owner>();
  const opening = new Map<string, { allowReplacement: boolean; operation: Promise<ActiveBinding | undefined> }>();
  let draining: Promise<void> | undefined;
  const enabled = () => !draining && options.enabled();

  function binding(scope: string) {
    const owner = owners.get(scope);
    return owner?.child.connected && !owner.stopping && !owner.retiring ? owner.binding : undefined;
  }

  function owner(expected: ActiveBinding) {
    const value = owners.get(expected.scope);
    return value?.child.connected && !value.stopping && sameConversationBinding(value.binding, expected) ? value : undefined;
  }

  function stop(value: Owner) {
    clearTimeout(value.idle);
    value.idle = undefined;
    if (!value.stopping) {
      value.stopping = true;
      const deadline = setTimeout(() => { value.child.kill(); }, 5000);
      void value.exited.then(() => clearTimeout(deadline));
      if (value.child.connected) value.child.send({ type: 'close' } satisfies Command, () => {});
      else value.child.kill();
    }
    return value.exited;
  }

  async function retire(value: Owner) {
    if (value.users || value.stopping || !value.child.connected) return;
    if (!enabled() || value.retiring) {
      value.retireAgain = true;
      return;
    }
    const operation = (async () => {
      if (!await options.barrier(value.child)) return;
      await stop(value);
    })();
    value.retiring = operation;
    try { await operation; }
    finally {
      value.retiring = undefined;
      if (value.retireAgain) {
        value.retireAgain = undefined;
        void retire(value);
      }
    }
  }

  function retain(expected: ActiveBinding) {
    const value = owner(expected);
    if (!value || value.retiring) return () => {};
    value.users++;
    clearTimeout(value.idle);
    value.idle = undefined;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      value.users--;
      void retire(value);
    };
  }

  async function start(scope: string, allowReplacement: boolean) {
    const current = owners.get(scope);
    if (current) {
      await current.retiring;
      if (current.stopping) await current.exited;
      else if (await current.ready) return binding(scope);
      else await stop(current);
    }
    if (!enabled()) return;
    const launch = await options.load(scope, allowReplacement);
    if (!launch || !enabled()) return;

    const child = options.spawn(launch);
    const identity = { scope, generation: randomUUID() };
    let startup!: (ready: boolean) => void;
    let exit!: () => void;
    const ready = new Promise<boolean>(resolve => { startup = resolve; });
    const exited = new Promise<void>(resolve => { exit = resolve; });
    const value: Owner = { binding: identity, child, ready, exited, replacement: launch.env.HARNESS_REPLACEMENT_PROFILE === '1',
      models: launch.externalModels, users: 0 };
    owners.set(scope, value);
    const deadline = setTimeout(() => {
      startup(false);
      void stop(value);
    }, options.startupTimeout);
    child.once('error', () => startup(false));
    child.once('disconnect', () => {
      startup(false);
      options.disconnected?.(child);
    });
    child.once('close', () => {
      clearTimeout(deadline);
      clearTimeout(value.idle);
      startup(false);
      exit();
      if (owners.get(scope) === value) owners.delete(scope);
      options.changed(scope);
    });
    let backgroundBusy = false;
    child.on('message', (message: unknown) => {
      if (owners.get(scope) !== value || value.stopping || !message || typeof message !== 'object') return;
      if ('startupPhase' in message) {
        const startupMessage = message as HostStartupMessage;
        if (startupMessage.startupPhase === HostStartupPhase.Complete) {
          clearTimeout(deadline);
          startup(startupMessage.initialStatus === Status.Ready);
          options.changed(scope);
        }
        return;
      }
      const wasBusy = backgroundBusy;
      if ('status' in message) {
        const view = message as SessionView;
        backgroundBusy = Boolean(view.hasRunningAgentTerminals || view.continuingSubtask ||
          view.jobs?.some(job => job.status === 'running' || job.status === 'stopping'));
      }
      options.message(child, identity, message);
      if (!value.idle && (wasBusy && !backgroundBusy || 'executionSettled' in message && message.executionSettled === true))
        void retire(value);
    });
    if (await value.ready) {
      value.idle = setTimeout(() => { value.idle = undefined; void retire(value); }, options.idleGraceMs ?? 60000);
      return binding(scope);
    }
    await stop(value);
  }

  function open(scope: string, allowReplacement = false): Promise<ActiveBinding | undefined> {
    if (!enabled()) return Promise.resolve(undefined);
    const previous = opening.get(scope);
    if (previous) return allowReplacement && !previous.allowReplacement
      ? previous.operation.then(owner => owner ?? open(scope, true)) : previous.operation;
    const operation = start(scope, allowReplacement).finally(() => opening.delete(scope));
    opening.set(scope, { allowReplacement, operation });
    return operation;
  }

  return {
    binding, owner, open, retain,
    owns: (child: ChildProcess) => [...owners.values()].some(value => value.child === child && !value.stopping),
    async childrenForConfiguration() {
      await Promise.allSettled([...opening.values()].map(value => value.operation));
      await Promise.allSettled([...owners.values()].flatMap(value => value.retiring ? [value.retiring] : []));
      return [...owners.values()].filter(value => value.child.connected && !value.stopping).map(value => value.child);
    },
    resumeRetirement() {
      for (const value of owners.values()) {
        if (!value.retireAgain) continue;
        value.retireAgain = undefined;
        void retire(value);
      }
    },
    close() {
      return draining ??= Promise.allSettled([...owners.values()].map(stop))
        .then(() => Promise.allSettled([...opening.values()].map(value => value.operation)))
        .then(() => undefined).finally(() => { draining = undefined; });
    },
  };
}
