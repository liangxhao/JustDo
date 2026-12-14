import type { AcpxRuntime as UpstreamRuntime } from 'acpx/runtime';
import { createLazyRuntimeMethodBinder } from 'openclaw/plugin-sdk/lazy-runtime';

import type {
  AcpRuntime,
  AcpRuntimeDoctorReport,
  AcpRuntimeEvent,
  AcpRuntimeHandle,
  AcpRuntimeTurn,
  AcpRuntimeTurnInput,
} from '../runtime-api.js';

export type CompleteAcpRuntimeTurn = AcpRuntimeTurn &
  Required<Pick<AcpRuntimeTurn, 'promptStarted'>>;

/**
 * Contract for runtimes this extension resolves behind the lazy proxy. The
 * SDK keeps these hooks optional for third-party backends, but every ACPX
 * runtime (the extension's AcpxRuntime and the upstream acpx runtime)
 * implements the full surface. Requiring them here turns an absent hook into
 * a compile error instead of a silently fabricated success at runtime.
 */
export type CompleteAcpRuntime = Omit<
  AcpRuntime,
  'startTurn' | 'getStatus' | 'prepareFreshSession'
> &
  Required<Pick<AcpRuntime, 'getCapabilities' | 'setMode' | 'setConfigOption' | 'doctor'>> & {
    startTurn(input: AcpRuntimeTurnInput): CompleteAcpRuntimeTurn;
    getStatus: UpstreamRuntime['getStatus'];
    setModel: UpstreamRuntime['setModel'];
    prepareFreshSession(
      input:
        | Parameters<NonNullable<AcpRuntime['prepareFreshSession']>>[0]
        | Parameters<UpstreamRuntime['prepareFreshSession']>[0],
    ): Promise<void>;
    findSession(input: {
      sessionKey: string;
      agent: string;
      agentId?: string;
    }): ReturnType<UpstreamRuntime['findSession']>;
    shutdown(): Promise<void>;
  };

export interface HarnessRuntimeInput {
  target: import('./harness/managed-targets.js').ManagedAcpTarget;
  modelId?: string;
  cwd?: string;
  /** A missing conversation scope denotes an isolated catalog probe. */
  scopeKey?: string;
  mcpServer: import('./harness/managed-targets.js').HarnessMcpServer;
}

/** Product diagnostics retain the managed catalog's individual agent probe. */
export type CompleteAcpxRuntime = CompleteAcpRuntime & {
  readonly managedHarnessPolicy?: import('./harness/managed-targets.js').ManagedHarnessPolicy;
  /** Native ACP config discovery stays in a private workspace; host tools retain the project cwd. */
  readonly managedHarnessCwd?: string;
  doctorAgent(agentName: string): Promise<AcpRuntimeDoctorReport>;
  readProgressAgent?(handle: AcpRuntimeHandle): string | undefined;
  createHarnessRuntime?(input: HarnessRuntimeInput): Promise<CompleteAcpxRuntime>;
};

interface AcpTurnProgressObservation {
  observe(event: AcpRuntimeEvent): void;
  close(): void | Promise<void>;
}

export type CaptureAcpTurnProgress = (
  owner: object,
  input: AcpRuntimeTurnInput,
  agent: string | undefined,
) => AcpTurnProgressObservation | undefined;

async function* observeTurnEvents(
  events: AsyncIterable<AcpRuntimeEvent>,
  observation: AcpTurnProgressObservation | undefined,
): AsyncIterable<AcpRuntimeEvent> {
  if (!observation) {
    yield* events;
    return;
  }
  try {
    for await (const event of events) {
      try {
        observation.observe(event);
      } catch {
        // Display observations must not change ACP event delivery.
      }
      yield event;
    }
  } finally {
    try {
      await observation.close();
    } catch {
      // Closing the observation must preserve the transport's own result.
    }
  }
}

/** Start an ACP turn through a lazy runtime resolver without awaiting resolution up front. */
function lazyStartRuntimeTurn(
  resolveRuntime: () => Promise<CompleteAcpxRuntime>,
  input: AcpRuntimeTurnInput,
  capture: (runtime: CompleteAcpxRuntime, input: AcpRuntimeTurnInput) => AcpTurnProgressObservation | undefined,
): CompleteAcpRuntimeTurn {
  let observation: AcpTurnProgressObservation | undefined;
  const turnPromise = resolveRuntime().then(runtime => {
    observation = capture(runtime, input);
    return runtime.startTurn(input);
  });
  return {
    requestId: input.requestId,
    get promptStarted() {
      return turnPromise.then(turn => turn.promptStarted);
    },
    events: {
      async *[Symbol.asyncIterator]() {
        yield* observeTurnEvents((await turnPromise).events, observation);
      },
    },
    result: turnPromise.then(turn => turn.result),
    cancel(inputArgs) {
      return turnPromise.then(turn => turn.cancel(inputArgs));
    },
    closeStream(inputArgs) {
      return turnPromise.then(turn => turn.closeStream(inputArgs));
    },
  };
}

/** Create an ACP runtime facade backed by an async runtime resolver. */
export function createLazyAcpRuntimeProxy(
  resolveRuntime: () => Promise<CompleteAcpxRuntime>,
  captureProgress?: CaptureAcpTurnProgress,
): CompleteAcpxRuntime {
  const bind = createLazyRuntimeMethodBinder(resolveRuntime);
  const capture = (runtime: CompleteAcpxRuntime, input: AcpRuntimeTurnInput) => {
    try {
      return captureProgress?.(proxy, input, runtime.readProgressAgent?.(input.handle));
    } catch {
      return undefined;
    }
  };
  const proxy: CompleteAcpxRuntime = {
    ownerAwareSessions: 1,
    findSession: bind(runtime => runtime.findSession.bind(runtime)),
    shutdown: bind(runtime => runtime.shutdown.bind(runtime)),
    ensureSession: bind(runtime => runtime.ensureSession.bind(runtime)),
    startTurn(input) {
      return lazyStartRuntimeTurn(resolveRuntime, input, capture);
    },
    async *runTurn(input) {
      const runtime = await resolveRuntime();
      const observation = capture(runtime, input);
      yield* observeTurnEvents(runtime.runTurn(input), observation);
    },
    getCapabilities: bind(runtime => runtime.getCapabilities.bind(runtime)),
    getStatus: bind(runtime => runtime.getStatus.bind(runtime)),
    setMode: bind(runtime => runtime.setMode.bind(runtime)),
    setModel: bind(runtime => runtime.setModel.bind(runtime)),
    setConfigOption: bind(runtime => runtime.setConfigOption.bind(runtime)),
    doctor: bind(runtime => runtime.doctor.bind(runtime)),
    doctorAgent(agentName) {
      return resolveRuntime().then(runtime => runtime.doctorAgent(agentName));
    },
    createHarnessRuntime: bind(runtime => async input => {
      if (!runtime.createHarnessRuntime)
        throw new Error('ACP run-scoped transport is unavailable.');
      return runtime.createHarnessRuntime(input);
    }),
    prepareFreshSession: bind(runtime => runtime.prepareFreshSession.bind(runtime)),
    cancel: bind(runtime => runtime.cancel.bind(runtime)),
    close: bind(runtime => runtime.close.bind(runtime)),
  };
  return proxy;
}
