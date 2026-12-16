import { parentPort, workerData } from 'node:worker_threads';

import quickjsVariant from '@jitl/quickjs-wasmfile-release-sync';
import { newQuickJSWASMModuleFromVariant, newVariant } from 'quickjs-emscripten-core';

export interface BrowserScriptRequest {
  source: string;
  input: string;
}

export type BrowserScriptReply = { status: 'ok'; json: string } |
  { status: 'timeout' | 'limit' | 'invalid' | 'unavailable' };

const executionLimitMs = 500;
const outputLimit = 32 * 1024;

const serializer = `(() => {
  const stringify = JSON.stringify;
  const finite = Number.isFinite;
  return value => {
    const json = stringify(value, (_, item) => {
      switch (typeof item) {
        case 'number': if (finite(item)) return item; break;
        case 'boolean': case 'object': case 'string': return item;
      }
      throw 'Expected a JSON value';
    });
    return json.length > ${outputLimit} ? null : json;
  };
})()`;

async function evaluate({ source, input }: BrowserScriptRequest): Promise<BrowserScriptReply> {
  // This context has ECMAScript built-ins and detached data, with no host functions or module loader.
  const variant = newVariant(quickjsVariant, {
    wasmMemory: new WebAssembly.Memory({ initial: 256, maximum: 512 }),
  });
  const wasm = await newQuickJSWASMModuleFromVariant(variant);
  using runtime = wasm.newRuntime({ memoryLimitBytes: 8 * 1024 * 1024, maxStackSizeBytes: 256 * 1024 });
  using vm = runtime.newContext();
  const expires = performance.now() + executionLimitMs;
  const expired = () => performance.now() >= expires;
  const invalid = (): BrowserScriptReply => ({ status: expired() ? 'timeout' : 'invalid' });
  runtime.setInterruptHandler(expired);

  using encode = vm.evalCode(serializer, 'browser-script-internal.js', { type: 'global' });
  if (encode.error) return { status: 'unavailable' };
  using data = vm.evalCode(`JSON.parse(${JSON.stringify(input)})`, 'browser-script-input.js', { type: 'global' });
  if (data.error) return invalid();
  using fn = vm.evalCode(`(${source}\n)`, 'browser-script.js', { type: 'global' });
  if (fn.error || vm.typeof(fn.value) !== 'function') return invalid();
  using value = vm.callFunction(fn.value, vm.undefined, data.value);
  if (value.error) return invalid();
  const state = vm.getPromiseState(value.value);
  if (state.type === 'rejected') state.error.dispose();
  if (state.type !== 'fulfilled') return invalid();
  if (!state.notAPromise) {
    state.value.dispose();
    return invalid();
  }
  using encoded = vm.callFunction(encode.value, vm.undefined, value.value);
  if (encoded.error || expired()) return invalid();
  if (vm.typeof(encoded.value) !== 'string') return { status: 'limit' };
  const json = vm.getString(encoded.value);
  if (expired()) return invalid();
  return Buffer.byteLength(json) > outputLimit ? { status: 'limit' } : { status: 'ok', json };
}

if (parentPort) {
  const reply = await evaluate(workerData as BrowserScriptRequest).catch((): BrowserScriptReply => ({ status: 'unavailable' }));
  parentPort.postMessage(reply);
}
