import { isAbsolute, resolve } from 'node:path';
import { setImmediate as yieldThread } from 'node:timers/promises';
import { stripTypeScriptTypes } from 'node:module';

import { type Context, Service } from '@deepseek-ai/cordis';
import LocalFiles from '@deepseek-ai/dsh-fs-local';
import {
  PtcImage, PtcInspectableValue, PtcRuntime, PtcRuntimeError, type PtcBindingFunction, type PtcJsonValue,
  type PtcOutput, type PtcRunRequest, type PtcRunResult, type PtcRunSpec,
} from '@deepseek-ai/dsh-ptc-runtime';
import { PtcToolRegistry } from '@deepseek-ai/dsh-tool-registry-ptc';
import { RUN_CODE_NAME } from '@deepseek-ai/dsh-tools';
import WorkingDirectory from '@deepseek-ai/dsh-working-directory';
import quickjsVariant from '@jitl/quickjs-wasmfile-release-sync';
import {
  newQuickJSWASMModuleFromVariant, type QuickJSDeferredPromise, type QuickJSWASMModule,
} from 'quickjs-emscripten-core';

const codeLimit = 64 * 1024;
const dataLimit = 1024 * 1024;
const textLimit = 32 * 1024;
const heapLimit = 32 * 1024 * 1024;
const pendingLimit = 64;
const cpuSliceMs = 1000;
const defaultTimeoutMs = 120_000;
const maxTimeoutMs = 600_000;

let quickjs: Promise<QuickJSWASMModule> | undefined;
const getQuickJS = () => quickjs ??= newQuickJSWASMModuleFromVariant(quickjsVariant).catch(error => {
  quickjs = undefined;
  throw error;
});

const bridge = String.raw`(invoke, emit, spec) => {
  const parse = JSON.parse;
  const stringify = JSON.stringify;
  const string = String;
  const inspect = new WeakMap();
  const call = (value) => stringify(value, (_, item) => {
    if (typeof item === 'number' && !Number.isFinite(item)) throw new TypeError('Expected a finite JSON number');
    if (typeof item === 'bigint' || typeof item === 'function' || typeof item === 'symbol')
      throw new TypeError('Expected a JSON value');
    return item;
  });
  const write = (...args) => {
    let text = [];
    function flush() {
      if (text.length) emit(text.splice(0).join(' ') + '\n', -1);
    }
    for (const value of args) {
      const metadata = typeof value === 'object' && value !== null ? inspect.get(value) : undefined;
      const formatted = metadata && call(value) === metadata.json ? metadata.display : undefined;
      if (typeof formatted === 'number') {
        flush();
        emit('', formatted);
      } else {
        text.push(formatted ?? (typeof value === 'string' ? value : call(value) ?? string(value)));
      }
    }
    flush();
  };
  Object.defineProperties(globalThis, {
    console: { value: Object.freeze({ log: write, info: write, warn: write, error: write }) },
    inspect: { value: write },
  });
  for (const { global, members, errorClass } of parse(spec)) {
    const namespace = Object.create(null);
    let BindingError = Error;
    if (errorClass) {
      BindingError = class extends Error {
        constructor(message, member) {
          super(message);
          this.name = errorClass.name;
          Object.defineProperty(this, errorClass.memberNameProperty, { value: member, enumerable: true });
        }
      };
      Object.defineProperty(globalThis, errorClass.name, { value: BindingError });
    }
    for (const member of members) {
      Object.defineProperty(namespace, member, { enumerable: true, value: async (input) => {
        const result = parse(await invoke(global, member, input === undefined ? undefined : call(input)));
        if (result.error !== undefined) throw new BindingError(result.error, member);
        if (result.inspection !== undefined && result.value !== null && typeof result.value === 'object')
          inspect.set(result.value, { json: call(result.value), display: result.inspection });
        return result.value;
      } });
    }
    Object.defineProperty(globalThis, global, { value: Object.freeze(namespace) });
  }
  return (value) => value === undefined ? undefined : call(value);
}`;

interface ActiveRun {
  abort: AbortController;
  done: Promise<void>;
}

/** PTC programs run inside a fresh WASM interpreter with structured tool bindings. */
class DesktopPtcRuntime extends PtcRuntime {
  readonly language = 'typescript';
  readonly isolation = 'wasm';
  private readonly active = new Set<ActiveRun>();

  constructor(ctx: Context) {
    super(ctx);
    ctx.effect(() => async () => {
      const active = [...this.active];
      for (const run of active) run.abort.abort();
      await Promise.all(active.map(run => run.done));
    }, 'Desktop PTC cleanup');
  }

  override get executionInstructions() {
    return 'Write the body of an async function using erasable TypeScript syntax. Use await for tool calls and console.log or inspect to show results. The program has ECMAScript built-ins and the supplied tools. Each call starts a fresh environment.';
  }

  override get timeout() { return { defaultMs: defaultTimeoutMs, maxMs: maxTimeoutMs }; }

  override resolve(request: PtcRunRequest): PtcRunSpec {
    const cwd = request.cwd ?? resolve('.');
    const timeoutMs = request.timeoutMs ?? defaultTimeoutMs;
    if (request.sandboxPolicy || !isAbsolute(cwd) || !Number.isFinite(timeoutMs) || timeoutMs < 1) {
      throw new PtcRuntimeError('Invalid program execution options.', 'PTC_RUNTIME_INVALID_ARGUMENT');
    }
    return { ...request, cwd, timeoutMs: Math.min(timeoutMs, maxTimeoutMs) };
  }

  override async run(spec: PtcRunSpec): Promise<PtcRunResult> {
    const completion = deferredSignal();
    const run = { abort: new AbortController(), done: completion.promise };
    this.active.add(run);
    const signal = spec.signal ? AbortSignal.any([run.abort.signal, spec.signal]) : run.abort.signal;
    try {
      return await evaluate(spec, signal);
    } finally {
      run.abort.abort();
      this.active.delete(run);
      completion.resolve();
    }
  }
}

function deferredSignal() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function errorMessage(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).slice(0, 2048);
}

function encode(value: unknown) {
  const json = JSON.stringify(value, (_, item) => {
    if (item instanceof PtcImage) return Object.create(null);
    if (item instanceof PtcInspectableValue) return item.value;
    if (typeof item === 'number' && !Number.isFinite(item) || ['undefined', 'function', 'symbol', 'bigint'].includes(typeof item))
      throw new TypeError('Tool returned an unsupported JSON value.');
    return item;
  });
  if (Buffer.byteLength(json) > dataLimit) throw new Error('Tool result exceeds the program input limit.');
  return json;
}

async function evaluate(spec: PtcRunSpec, signal: AbortSignal): Promise<PtcRunResult> {
  const output: PtcOutput[] = [];
  const expires = performance.now() + (spec.timeoutMs ?? maxTimeoutMs);
  const bindings = new Map<string, Map<string, PtcBindingFunction>>();
  const emissions = new Map<number, PtcOutput>();
  let outputBytes = 0;
  let outputTruncated = false;
  let cpuExpires = 0;
  let cpuInterrupted = false;
  let nextImage = 0;

  const stop: PtcRunResult['error'] = { kind: 'abort', message: 'The program was cancelled.' };
  const expired: PtcRunResult['error'] = { kind: 'timeout', message: 'The program exceeded its execution time.' };
  const deadline = AbortSignal.timeout(Math.ceil(spec.timeoutMs ?? maxTimeoutMs));
  const interrupted = AbortSignal.any([signal, deadline]);
  const status = (): PtcRunResult['error'] => signal.aborted ? stop
    : deadline.aborted || cpuInterrupted || performance.now() >= expires ? expired : undefined;
  const pending = new Set<QuickJSDeferredPromise>();
  const result = (error?: PtcRunResult['error'], value?: PtcJsonValue): PtcRunResult => ({
    output, ...(outputTruncated && { outputTruncated }), ...(error && { error }), ...(value !== undefined && { value }),
  });
  const failure = (kind: NonNullable<PtcRunResult['error']>['kind'], message: string) => result({ kind, message });

  if (Buffer.byteLength(spec.program) > codeLimit) return failure('protocol', 'Program source exceeds the size limit.');
  if (status()) return result(status());
  const roster = spec.bindings.map(({ global, functions, errorClass }) => {
    bindings.set(global, new Map(Object.entries(functions)));
    return { global, members: Object.keys(functions), errorClass };
  });
  let wasm: QuickJSWASMModule;
  try { wasm = await getQuickJS(); }
  catch { return failure('worker-exit', 'The program runtime could not be loaded.'); }
  if (status()) return result(status());

  using runtime = wasm.newRuntime({ memoryLimitBytes: heapLimit, maxStackSizeBytes: 512 * 1024 });
  runtime.setInterruptHandler(() => {
    if (interrupted.aborted || performance.now() >= expires) return true;
    if (performance.now() < cpuExpires) return false;
    cpuInterrupted = true;
    return true;
  });
  using vm = runtime.newContext();
  let wake = deferredSignal();
  const onInterrupt = () => wake.resolve();
  interrupted.addEventListener('abort', onInterrupt, { once: true });
  const slice = <T>(action: () => T) => {
    cpuExpires = performance.now() + cpuSliceMs;
    return action();
  };
  const emit = (item: PtcOutput, bytes: number) => {
    if (output.length >= 256 || outputBytes + bytes > textLimit) { outputTruncated = true; return; }
    output.push(item);
    outputBytes += bytes;
  };

  try {
    using input = vm.newFunction((namespace, member, inputJson) => {
      const name = vm.getString(namespace);
      const method = vm.getString(member);
      const binding = bindings.get(name)?.get(method);
      const raw = vm.typeof(inputJson) === 'undefined' ? undefined : vm.getString(inputJson);
      if (!binding || pending.size >= pendingLimit || (raw !== undefined && Buffer.byteLength(raw) > dataLimit) ||
          interrupted.aborted) {
        return vm.newString(JSON.stringify({ error: 'The program tool call is unavailable or exceeds a limit.' }));
      }
      const signal = interrupted;
      const deferred = vm.newPromise();
      pending.add(deferred);
      void Promise.resolve().then(async () => {
        signal.throwIfAborted();
        const value = await binding(raw === undefined ? undefined : JSON.parse(raw) as unknown, signal);
        if (value instanceof PtcImage) {
          if (emissions.size >= 32) throw new Error('Program image limit reached.');
          const id = nextImage++;
          emissions.set(id, { type: 'image', attachment: value.attachment });
          return encode({ value: {}, inspection: id });
        }
        return encode(value instanceof PtcInspectableValue ? { value: value.value, inspection: value.text } : { value });
      }).catch(error => JSON.stringify({ error: errorMessage(error) })).then(text => {
        if (!pending.delete(deferred)) return;
        try {
          using value = vm.newString(text);
          slice(() => deferred.resolve(value));
        } catch {
          deferred.dispose();
        } finally { wake.resolve(); }
      });
      return deferred.handle;
    });
    using write = vm.newFunction((text, imageId) => {
      const image = emissions.get(vm.getNumber(imageId));
      if (image) emit(image, 1);
      else {
        const value = vm.getString(text);
        emit({ type: 'text', text: value }, Buffer.byteLength(value));
      }
    });
    using init = vm.unwrapResult(slice(() => vm.evalCode(bridge)));
    using descriptors = vm.newString(JSON.stringify(roster));
    using serialize = vm.unwrapResult(slice(() => vm.callFunction(init, vm.undefined, input, write, descriptors)));
    const source = stripTypeScriptTypes(spec.program, { mode: 'strip' });
    using program = vm.unwrapResult(slice(() => vm.evalCode('(async () => {\n' + source + '\n})()')));

    for (;;) {
      if (status()) return result(status());
      const state = vm.getPromiseState(program);
      if (state.type === 'rejected') {
        using error = state.error;
        const reason = slice(() => vm.dump(error)) as { message?: unknown } | string;
        return failure('exception', errorMessage(typeof reason === 'object' && reason ? reason.message : reason));
      }
      if (state.type === 'fulfilled') {
        using value = state.value;
        if (spec.discardCompletion || vm.typeof(value) === 'undefined') return result();
        try {
          using serialized = vm.unwrapResult(slice(() => vm.callFunction(serialize, vm.undefined, value)));
          const json = vm.getString(serialized);
          if (Buffer.byteLength(json) > textLimit) return failure('output-limit', 'The program result exceeds the size limit.');
          return result(undefined, JSON.parse(json) as PtcJsonValue);
        } catch {
          return result(status() ?? { kind: 'invalid-output', message: 'The program did not return a JSON value.' });
        }
      }
      if (runtime.hasPendingJob()) {
        vm.unwrapResult(slice(() => runtime.executePendingJobs(32)));
        await yieldThread();
      } else if (!pending.size) return failure('exception', 'The program is waiting for an unresolved promise.');
      else {
        await wake.promise;
        wake = deferredSignal();
      }
    }
  } catch (error) {
    return result(status() ?? { kind: 'exception', message: errorMessage(error) });
  } finally {
    interrupted.removeEventListener('abort', onInterrupt);
    for (const deferred of pending) deferred.dispose();
    pending.clear();
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    desktopPtcRegistry: DesktopPtcRegistry;
  }
}

class DesktopPtcRegistry extends Service {
  readonly registry: PtcToolRegistry;

  constructor(ctx: Context) {
    super(ctx, 'desktopPtcRegistry');
    this.registry = new PtcToolRegistry(ctx, { name: RUN_CODE_NAME, host: 'bound' });
    this.registry.mountRoot();
  }
}

export const ptcRegistryPlugin = {
  inject: ['tools', 'systemPrompt', 'ptcRuntime'],
  async apply(ctx: Context) {
    // The official transport resolves its starting directory even for pure programs.
    // Supply the fallback only to this preset when the desktop has no workspace.
    if (!ctx.get('fs')) await ctx.plugin(LocalFiles);
    if (!ctx.get('workingDirectory')) await ctx.plugin(WorkingDirectory);
    await ctx.plugin(DesktopPtcRegistry);
  },
};

export async function mountPtcRuntime(ctx: Context) {
  await ctx.plugin(DesktopPtcRuntime);
}
