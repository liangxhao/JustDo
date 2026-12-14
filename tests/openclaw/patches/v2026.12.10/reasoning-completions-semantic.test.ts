import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

import { build } from 'esbuild';
import ts from 'typescript';
import { beforeAll, describe, expect, it, type Mock, vi } from 'vitest';

import { normalizeAgentEvent } from '../../../../src/shared/openclaw/agentEvent';
import { createChatTranscriptState } from '../../../../src/renderer/libs/openclaw-chat/model/chat-transcript-state';
import { projectTurnItems } from '../../../../src/renderer/libs/openclaw-chat/model/timeline/project-turn-items';
import { reduceAgentEvent } from '../../../../src/renderer/libs/openclaw-chat/model/turn/agent-event-reducer';
import { resolveReasoningRuntime } from './reasoning-runtime';

type Message = {
  content: Array<{ type: string; text?: string; thinking?: string; textSignature?: string; arguments?: unknown }>;
  stopReason: string;
  openclawDelivery?: { textPhaseRequiresTerminal?: boolean; structuredTextStreaming?: boolean; messageScopeId?: string };
};
type Event = { type: string; delta?: string; partial?: Message; message?: Message; error?: Message };
type NativeApi = {
  createOpenAICompletionsTransportStreamFn: () => (
    model: object,
    context: object,
    options: object,
  ) => AsyncIterable<Event> & { result(): Promise<Message> };
  createAiTransportHost: (options: { buildModelFetch: () => typeof fetch }) => object;
  runWithAiTransportHost: <T>(host: object, run: () => T) => T;
  reasoningTagTextPolicy: { markStrict(options: object): void };
};
type SubscriberEvent = { stream: string; data: Record<string, unknown> & { text?: string; replace?: boolean; itemId?: string };
  preamble?: { retainedText: string } };
type SubscriberContext = {
  params: {
    onAgentEvent: Mock<(event: SubscriberEvent) => void>;
    onPartialReply: Mock<(reply: { text: string }) => void>;
    onBlockReply: Mock<(reply: { text: string }) => void>;
    [key: string]: unknown;
  };
  blockChunker: { hasBuffered(): boolean };
  emitAssistantStreamData(data: Record<string, unknown>, options?: Record<string, unknown>): void;
  [key: string]: unknown;
};
type SubscriberApi = {
  handleMessageStart(context: SubscriberContext, event: object): unknown;
  handleMessageUpdate(context: SubscriberContext, event: object): unknown;
  handleMessageEnd(context: SubscriberContext, event: object): unknown;
  EmbeddedAgentSubscribeState: new (params: object) => object;
  createReplyDelivery(context: SubscriberContext): Record<string, unknown>;
  createStreamRendering(context: object): object;
  extractAssistantCommentaryText(message: Message): string;
  EmbeddedBlockChunker: new () => SubscriberContext['blockChunker'];
};
const { transform, CONTRACT } = require('../../../../scripts/patches/v2026.12.10/028-reasoning-completions-streaming.cjs').__testing;
const commentary = require('../../../../scripts/patches/v2026.12.10/034-commentary-block-ownership.cjs');
const { functionRange } = require('../../../../scripts/patches/v2026.12.10/prepared-read-patch-shapes.js');
const runtime = resolveReasoningRuntime();
const runtimeNodeModules = path.join(process.env.OPENCLAW_RUNTIME_DIR ?? runtime, 'node_modules');
const ai = path.join(runtime, 'node_modules/@openclaw/ai/dist');
const transport = fs.readdirSync(ai).find(name => /^openai-completions-transport-.*\.mjs$/.test(name))!;
const host = fs.readdirSync(ai).find(name => /^host-.*\.mjs$/.test(name) &&
  fs.readFileSync(path.join(ai, name), 'utf8').includes('function createAiTransportHost('))!;
const sourceAlreadyPatched = fs.readFileSync(path.join(ai, transport), 'utf8').includes(CONTRACT);
const model = {
  id: 'arbitrary-reasoner', name: 'Synthetic fixture', api: 'openai-completions', provider: 'arbitrary-provider',
  baseUrl: 'https://fixture.invalid/v1', reasoning: true, input: ['text'],
  contextWindow: 8192, maxTokens: 1024,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};
const context = { messages: [{ role: 'user', content: 'Synthetic fixture', timestamp: 0 }] };
let patched: NativeApi;
let pristine: NativeApi;
let subscriber: SubscriberApi;
let pristineSubscriber: SubscriberApi;
let wireProjection: (payload: object, session: string, agent: string, visible: boolean) => {
  snapshot: boolean; delta(payload: object): SubscriberEvent;
};
type ProgressEvent = SubscriberEvent & { runId: string; seq: number; ts: number };
type ProgressSnapshot = { entries: unknown[]; lastSeq: number; byteLength: number };
let updateProgress: (snapshot: ProgressSnapshot | undefined, event: ProgressEvent, mode?: string) => ProgressSnapshot;
let readProgress: (snapshot: ProgressSnapshot) => ProgressEvent[];
const subscriberOwner = 'dist/embedded-agent-subscribe-D-UjNTCF.mjs';
const progressOwner = 'dist/server-chat-progress-snapshot-HtLzY02m.mjs';
let structuredSubscriber: string;
let structuredProgress: string;

function loadStructuredOwners() {
  const subscriberFile = path.join(runtime, subscriberOwner);
  const progressFile = path.join(runtime, progressOwner);
  const prepared = fs.mkdtempSync(path.join(os.tmpdir(), 'native-reasoning-owners-'));
  try {
    fs.mkdirSync(path.join(prepared, 'dist'));
    fs.writeFileSync(path.join(prepared, subscriberOwner), transform(fs.readFileSync(subscriberFile, 'utf8'), subscriberFile, ['subscriber']));
    fs.writeFileSync(path.join(prepared, progressOwner), transform(fs.readFileSync(progressFile, 'utf8'), progressFile, ['snapshot']));
    commentary.applyPatch(prepared);
    structuredSubscriber = fs.readFileSync(path.join(prepared, subscriberOwner), 'utf8');
    structuredProgress = fs.readFileSync(path.join(prepared, progressOwner), 'utf8');
  } finally {
    fs.rmSync(prepared, { recursive: true, force: true });
  }
}

// Select real native declarations and their lexical dependencies, excluding
// unrelated top-level initialization from the large built-in agent bundle.
function nativeDeclarationClosure(source: string, file: string, names: string[]) {
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const declarations = new Map<string, ts.Statement>();
  const register = (binding: ts.BindingName, statement: ts.Statement) => {
    if (ts.isIdentifier(binding)) declarations.set(binding.text, statement);
    else for (const element of binding.elements)
      if (ts.isBindingElement(element)) register(element.name, statement);
  };
  for (const statement of sourceFile.statements) {
    if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name)
      declarations.set(statement.name.text, statement);
    else if (ts.isVariableStatement(statement))
      for (const declaration of statement.declarationList.declarations) register(declaration.name, statement);
    else if (ts.isImportDeclaration(statement)) {
      if (statement.importClause?.name) declarations.set(statement.importClause.name.text, statement);
      const bindings = statement.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings))
        for (const element of bindings.elements) declarations.set(element.name.text, statement);
      else if (bindings) declarations.set(bindings.name.text, statement);
    }
  }
  const selected = new Set<ts.Statement>();
  const add = (statement: ts.Statement) => {
    if (selected.has(statement)) return;
    selected.add(statement);
    const visit = (node: ts.Node) => {
      if (ts.isIdentifier(node)) {
        const declaration = declarations.get(node.text);
        if (declaration) add(declaration);
      }
      ts.forEachChild(node, visit);
    };
    visit(statement);
  };
  for (const name of names) {
    const declaration = declarations.get(name);
    if (!declaration) throw new Error(`Native fixture declaration missing: ${name}`);
    add(declaration);
  }
  return [...selected].sort((left, right) => left.pos - right.pos)
    .map(statement => statement.getText(sourceFile)).join('\n') + `\nexport { ${names.join(', ')} };`;
}

function loadNativeClosure(source: string, relative: string, names: string[]) {
  const nativeFile = path.join(runtime, relative);
  const installedFile = path.join(runtimeNodeModules, 'openclaw', relative);
  const entry = fs.existsSync(installedFile) ? installedFile : nativeFile;
  const resolution = createRequire(entry);
  const declarations = nativeDeclarationClosure(source, nativeFile, names)
    .replace(/((?:from|import\s*\()\s*["'`])([^"'`]+)(["'`])/gu,
      (value, before: string, specifier: string, after: string) => {
        if (specifier.startsWith('node:')) return value;
        const absolute = specifier.startsWith('.')
          ? path.resolve(path.dirname(entry), specifier)
          : resolution.resolve(specifier);
        return before + pathToFileURL(absolute).href + after;
      });
  const url = `data:text/javascript;base64,${Buffer.from(declarations).toString('base64')}`;
  return import(/* @vite-ignore */ url).catch(error => {
    const message = error instanceof Error ? error.message.replaceAll(url, relative) : String(error);
    throw new Error(message);
  });
}

async function loadSubscriber(applyPatch = true) {
  const file = path.join(runtime, subscriberOwner);
  const nativeSource = fs.readFileSync(file, 'utf8');
  if (!applyPatch && nativeSource.includes(CONTRACT))
    throw new Error('Pristine subscriber control requires an unpatched source');
  return loadNativeClosure(applyPatch ? structuredSubscriber : nativeSource, subscriberOwner, [
    'handleMessageStart', 'handleMessageUpdate', 'handleMessageEnd', 'EmbeddedAgentSubscribeState',
    'createReplyDelivery', 'createStreamRendering', 'EmbeddedBlockChunker', 'extractAssistantCommentaryText',
  ]) as Promise<SubscriberApi>;
}

async function loadProgressSnapshot() {
  const module = await loadNativeClosure(structuredProgress, progressOwner,
    ['updateChatRunProgressSnapshot', 'readChatRunProgressEvents']);
  updateProgress = module.updateChatRunProgressSnapshot;
  readProgress = module.readChatRunProgressEvents;
}

function subscriberContext(paramsOverride: object = {}, api = subscriber) {
  const params = { runId: 'reasoning-stream-fixture', session: { id: 'fixture-session' },
    onPartialReply: vi.fn<(reply: { text: string }) => void>(),
    onAgentEvent: vi.fn<(event: SubscriberEvent) => void>(),
    onBlockReply: vi.fn<(reply: { text: string }) => void>(),
    blockReplyBreak: 'message_end', blockReplyChunking: { minChars: 1, maxChars: 100 },
    ...paramsOverride };
  const state = new api.EmbeddedAgentSubscribeState(params);
  const context: SubscriberContext = { params, state, log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
    captureModelEvent: vi.fn(), blockChunker: new api.EmbeddedBlockChunker(),
    blockChunking: params.blockReplyChunking };
  const delivery = api.createReplyDelivery(context);
  Object.assign(context, delivery);
  Object.assign(context, api.createStreamRendering({ ...context,
    pendingBlockReplyTasks: delivery.pendingBlockReplyTasks,
    pushAssistantText: delivery.pushAssistantText,
    shouldSkipAssistantText: delivery.shouldSkipAssistantText }));
  return context;
}

async function loadTransport(applyPatch: boolean): Promise<NativeApi> {
  const entry = [
    `export { t as createOpenAICompletionsTransportStreamFn } from ${JSON.stringify(path.join(ai, transport))};`,
    `export { n as createAiTransportHost, o as runWithAiTransportHost } from ${JSON.stringify(path.join(ai, host))};`,
    `export { reasoningTagTextPolicy } from ${JSON.stringify(path.join(ai, 'internal/openai.mjs'))};`,
  ].join('\n');
  const result = await build({
    stdin: { contents: entry, resolveDir: process.cwd(), sourcefile: 'synthetic-transport.mjs' },
    bundle: true, write: false, platform: 'node', format: 'cjs', target: 'node24', logLevel: 'silent',
    nodePaths: [path.join(runtime, 'node_modules'), runtimeNodeModules],
    define: { 'import.meta.url': JSON.stringify(pathToFileURL(path.join(ai, transport)).href) },
    plugins: applyPatch ? [{
      name: 'structured-reasoning-fixture',
      setup(builder) {
        builder.onLoad({ filter: /(?:openai-completions-transport-.*|reasoning-tag-text-partitioner)\.mjs$/ }, async args => {
          const source = await fs.promises.readFile(args.path, 'utf8');
          const kind = path.basename(args.path).startsWith('openai-completions-transport-') ? 'transport' : 'parser';
          return { contents: transform(source, args.path, [kind]), loader: 'js' };
        });
      },
    }] : [],
  });
  const loaded = { exports: {} as NativeApi };
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(
    createRequire(path.join(ai, transport)), loaded, loaded.exports,
  );
  return loaded.exports;
}

async function fixture(api: NativeApi, override: object = {}, signal?: AbortSignal, strict = false,
  subscriberContext?: SubscriberContext, subscriberApi = subscriber) {
  let controller: ReadableStreamDefaultController<Uint8Array>;
  let requestStarted!: () => void;
  const requested = new Promise<void>(resolve => { requestStarted = resolve; });
  const requests: object[] = [];
  const encoder = new TextEncoder();
  const response = new ReadableStream<Uint8Array>({ start(value) { controller = value; } });
  const fetchFixture: typeof fetch = async (input, options) => {
    const request = new Request(input, options);
    requests.push(await request.json());
    request.signal.addEventListener('abort', () => controller.error(request.signal.reason), { once: true });
    requestStarted();
    return new Response(response, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  const events: Event[] = [];
  const done = api.runWithAiTransportHost(api.createAiTransportHost({ buildModelFetch: () => fetchFixture }), async () => {
    const options = {
      apiKey: 'synthetic-fixture', reasoning: 'high', timeoutMs: 5000, signal,
    };
    if (strict) api.reasoningTagTextPolicy.markStrict(options);
    const stream = api.createOpenAICompletionsTransportStreamFn()({ ...model, ...override }, context, options);
    let latestPartial: Message | undefined;
    for await (const event of stream) {
      events.push(structuredClone(event));
      latestPartial = event.partial ?? latestPartial;
      if (subscriberContext) {
        if (event.type === 'done' || event.type === 'error') {
          await subscriberApi.handleMessageEnd(subscriberContext, { type: 'message_end',
            message: structuredClone(event.message ?? event.error) });
        } else if (event.type !== 'start' && latestPartial) {
          const partial = structuredClone(latestPartial);
          await subscriberApi.handleMessageUpdate(subscriberContext, { type: 'message_update',
            message: partial, assistantMessageEvent: { ...structuredClone(event), partial } });
        }
      }
    }
    return stream.result();
  });
  await Promise.race([requested, done.then(result => {
    throw new Error(`Synthetic fetch was not reached: ${JSON.stringify(result)}`);
  })]);
  const send = async (delta: object, finishReason: string | null = null) => {
    controller.enqueue(encoder.encode(`data: ${JSON.stringify({
      id: 'synthetic-response', object: 'chat.completion.chunk', created: 0, model: model.id,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    })}\n\n`));
    await nextTurn();
    await nextTurn();
  };
  return {
    events, requests, send, done,
    async finish(reason = 'stop') {
      await send({}, reason);
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
      return done;
    },
    fail(error: Error) { controller.error(error); return done; },
    eof() { controller.close(); return done; },
  };
}
const deltas = (events: Event[]) => events.filter(event => event.type === 'text_delta').map(event => event.delta);
const text = (message: Message) => message.content.filter(block => block.type === 'text').map(block => block.text).join('');

function visibleContent(events: SubscriberEvent[]) {
  const transcript = createChatTranscriptState('fixture-session-key', null);
  let nextId = 0;
  for (const [index, event] of events.entries()) {
    const { event: normalized } = normalizeAgentEvent({
      deliveryEvent: 'agent',
      payload: { runId: 'reasoning-stream-fixture', sessionKey: 'fixture-session-key', seq: index + 1, ...event },
      now: index + 1,
    });
    reduceAgentEvent(transcript, normalized!, { now: () => index + 1, createId: prefix => `${prefix}-${++nextId}` });
  }
  return projectTurnItems(transcript.activeTurn).flatMap(item =>
    item.kind === 'content' ? [item.item.text] : []);
}

beforeAll(async () => {
  loadStructuredOwners();
  if (sourceAlreadyPatched) {
    pristine = patched = await loadTransport(true);
  } else {
    [pristine, patched] = await Promise.all([loadTransport(false), loadTransport(true)]);
  }
  subscriber = await loadSubscriber();
  if (!sourceAlreadyPatched) pristineSubscriber = await loadSubscriber(false);
  await loadProgressSnapshot();
  const wireSource = fs.readFileSync(path.join(runtime, 'dist/server-chat-D36i7tXd.mjs'), 'utf8');
  wireProjection = new Function(
    functionRange(wireSource, 'projectAssistantWireDelta').text + '\n' +
    functionRange(wireSource, 'assistantWireProjection').text + '\nreturn assistantWireProjection;',
  )();
}, 30_000);

it('preserves the preview prefix through the actual native delta-only final wire projection', () => {
  const final = { stream: 'assistant', data: { itemId: 'body-1', text: 'Checking. More.', delta: ' More.',
    assistantTextScope: { id: 'source-1', commentaryItemIds: [] } } };
  const wire = wireProjection(final, 'session', 'main', true);
  expect(wire.snapshot).toBe(false);
  const delivered = wire.delta(final);
  expect(delivered.data.text).toBeUndefined();
  expect(visibleContent([
    { stream: 'assistant', data: { itemId: 'body-1', text: 'Checking.', assistantTextScope: { id: 'source-1' } } },
    { stream: 'item', data: { kind: 'preamble', phase: 'update', itemId: 'commentary-1',
      progressText: 'Checking.', assistantTextScope: { id: 'source-1' } } },
    delivered,
  ])).toEqual(['Checking. More.']);
});

it.each(['full', 'summary'])('retains exact preamble replacement in the native %s snapshot', mode => {
  const packet = (seq: number, stream: string, data: SubscriberEvent['data'], preamble?: SubscriberEvent['preamble']) =>
    ({ runId: 'reasoning-stream-fixture', seq, ts: seq, stream, data, ...(preamble ? { preamble } : {}) });
  let captured = updateProgress(undefined, packet(1, 'assistant', { itemId: 'preview', text: 'Checking.' }), mode);
  captured = updateProgress(captured, packet(2, 'assistant', { itemId: 'other', text: 'Independent.' }), mode);
  captured = updateProgress(captured, packet(3, 'item', {
    kind: 'preamble', itemId: 'commentary', phase: 'end', progressText: 'Checking.', retainedAssistantItemId: 'preview',
  }, { retainedText: '' }), mode);
  const events = readProgress(captured);
  expect(events.map(event => event.seq)).toEqual([1, 2, 3]);
  expect(events[0].data).toMatchObject({ itemId: 'preview', text: '', assistantTextSnapshot: true });
  expect(events[2].preamble?.retainedText).toBe('');
  expect(visibleContent(events)).toEqual(['Independent.', 'Checking.']);

  captured = updateProgress(captured, packet(4, 'assistant', { itemId: 'preview', text: 'Restored.' }), mode);
  captured = updateProgress(captured, packet(5, 'item', {
    kind: 'preamble', itemId: 'commentary', phase: 'end', progressText: '', replace: true, retainedAssistantItemId: 'preview',
  }, { retainedText: 'Restored.' }), mode);
  expect(visibleContent(readProgress(captured))).toEqual(['Restored.', 'Independent.']);

  captured = updateProgress(captured, packet(6, 'assistant', { itemId: 'overflow', text: 'x'.repeat(90_000) }), mode);
  expect(readProgress(captured).find(event => event.data.itemId === 'overflow')?.data.text).toBeUndefined();
  expect(captured.byteLength).toBeLessThan(65_536);
});

describe('actual completions transport structured reasoning semantics', () => {

  it('retains ordinary plain-text streaming', async () => {
    const run = await fixture(patched, { reasoning: false });
    await run.send({ content: 'Alpha ' });
    await run.send({ content: 'Beta' });
    expect(deltas(run.events)).toEqual(['Alpha ', 'Beta']);
    expect(text(await run.finish())).toBe('Alpha Beta');
  });

  it.each([
    { baseUrl: 'http://127.0.0.1:9988/custom/api' },
    { id: 'previously-unknown-model', provider: 'different-provider' },
  ])('streams protocol lanes independently of model or endpoint %j', async override => {
    const run = await fixture(patched, override);
    await run.send({ reasoning_content: 'Private thought.' });
    await run.send({ content: 'Public answer.' });
    expect(deltas(run.events)).toEqual(['Public answer.']);
    expect(text(await run.finish())).toBe('Public answer.');
  });

  it('allows coalesced dedicated reasoning and public content', async () => {
    const run = await fixture(patched);
    await run.send({ reasoning_content: 'Private thought.', content: 'Public answer.' });
    expect(deltas(run.events)).toEqual(['Public answer.']);
    expect(text(await run.finish())).toBe('Public answer.');
  });

  it('streams public content when native reasoning emission is disabled', async () => {
    const run = await fixture(patched, { reasoning: false });
    await run.send({ reasoning_content: 'Private thought.' });
    await run.send({ content: 'Public answer.' });
    expect(run.events.some(event => event.type === 'thinking_delta')).toBe(false);
    expect(deltas(run.events)).toEqual(['Public answer.']);
    const result = await run.finish();
    expect(text(result)).toBe('Public answer.');
    expect(result.content.some(block => block.type === 'thinking')).toBe(false);
  });

  it('retains explicit strict policy and retroactive private-prefix filtering', async () => {
    const run = await fixture(patched, {}, undefined, true);
    await run.send({ reasoning_content: 'Private thought.' });
    await run.send({ content: 'PRIVATE PREFIX' });
    await run.send({ content: '</think>PUBLIC' });
    expect(deltas(run.events)).toEqual([]);
    const result = await run.finish();
    expect(text(result)).toBe('PUBLIC');
    expect(result.openclawDelivery?.structuredTextStreaming).not.toBe(true);
  });

  it.each(['reasoning_content', 'reasoning', 'reasoning_text', 'reasoning_details'])
  ('streams every native recognized dedicated reasoning field %s', async field => {
    const run = await fixture(patched);
    await run.send(field === 'reasoning_details'
      ? { reasoning_details: [{ type: 'reasoning.text', text: 'Private thought.' }] }
      : { [field]: 'Private thought.' });
    await run.send({ content: 'Public answer.' });
    expect(deltas(run.events)).toEqual(['Public answer.']);
    const result = await run.finish();
    expect(text(result)).toBe('Public answer.');
    expect(result.openclawDelivery?.structuredTextStreaming).toBe(true);
  });

  it('streams normalized typed thinking and typed public text', async () => {
    const run = await fixture(patched);
    await run.send({ content: [{ type: 'reasoning', text: 'Structured private thought.' },
      { type: 'output_text', text: 'Public answer.' }] });
    expect(deltas(run.events)).toEqual(['Public answer.']);
    const result = await run.finish();
    expect(text(result)).toBe('Public answer.');
    expect(result.content.filter(block => block.type === 'thinking').map(block => block.thinking).join(''))
      .toBe('Structured private thought.');
    expect(result.openclawDelivery?.structuredTextStreaming).toBe(true);
  });

  it('preserves native pending-syntax phase boundaries when reasoning resumes inside a split tag', async () => {
    const run = await fixture(patched);
    await run.send({ reasoning_content: 'First thought.' });
    await run.send({ content: 'Interim. <thi' });
    await run.send({ reasoning_content: 'Second thought.', content: 'nk>SECRET</think>Final.' });
    const result = await run.finish();
    expect(text(result)).toBe('Interim. Final.');
    expect(result.content.filter(block => block.type === 'text').map(block => block.textSignature))
      .toEqual([undefined, undefined]);
    expect(deltas(run.events).join('')).not.toContain('SECRET');
  });

  it('keeps a split inline tag private when structured reasoning starts later', async () => {
    const run = await fixture(patched);
    await run.send({ content: '<thi' });
    await run.send({ reasoning_content: 'Private thought.', content: 'nk>SECRET</think>SAFE' });
    const result = await run.finish();
    expect(text(result)).toBe('SAFE');
    expect(deltas(run.events).join('')).not.toContain('SECRET');
    expect(result.openclawDelivery?.structuredTextStreaming).toBe(true);
  });

  const reasoningTagSplits = [
    { open: '<think>', close: '</think>' },
    { open: '<mm:think>', close: '</mm:think>' },
    { open: '<think mode="private">', close: '</think>' },
    { open: "<think data-note='quoted > attr'>", close: '</think>' },
  ].flatMap(tag => Array.from({ length: tag.open.length - 1 }, (_, index) => ({
    ...tag, split: index + 1,
  })));

  const assertPrivateTextAbsent = (events: Event[], subscriberContext: SubscriberContext) => {
    expect(deltas(events).join('')).not.toContain('SECRET');
    expect(subscriberContext.params.onAgentEvent.mock.calls
      .filter(([event]) => event.stream === 'assistant')
      .map(([event]) => event.data.text ?? '').join('')).not.toContain('SECRET');
    expect(subscriberContext.params.onPartialReply.mock.calls
      .map(([reply]) => reply.text).join('')).not.toContain('SECRET');
    expect(subscriberContext.params.onBlockReply.mock.calls
      .map(([reply]) => reply.text).join('')).not.toContain('SECRET');
  };

  it.each(reasoningTagSplits)
  ('preserves split $open at $split across a separate reasoning-only packet and same-packet stop', async ({ open, close, split }) => {
    const context = subscriberContext();
    const run = await fixture(patched, {}, undefined, false, context);
    await run.send({ content: open.slice(0, split) });
    await run.send({ reasoning_content: 'Dedicated thought.' });
    assertPrivateTextAbsent(run.events, context);
    await run.send({ content: `${open.slice(split)}SECRET${close}SAFE` }, 'stop');
    assertPrivateTextAbsent(run.events, context);
    const result = await run.eof();
    expect(text(result)).toBe('SAFE');
    assertPrivateTextAbsent(run.events, context);
  });

  it.each(reasoningTagSplits)
  ('preserves split $open at $split across a separate native tool packet and same-packet stop', async ({ open, close, split }) => {
    const context = subscriberContext();
    const run = await fixture(patched, {}, undefined, false, context);
    await run.send({ reasoning_content: 'Dedicated thought.' });
    await run.send({ content: open.slice(0, split) });
    await run.send({ tool_calls: [{ index: 0, id: 'interrupted_tag_tool', type: 'function',
      function: { name: 'read_file', arguments: '{"path":"fixture"}' } }] });
    assertPrivateTextAbsent(run.events, context);
    await run.send({ content: `${open.slice(split)}SECRET${close}SAFE` }, 'stop');
    assertPrivateTextAbsent(run.events, context);
    const result = await run.eof();
    expect(text(result)).toBe('SAFE');
    // A native stop intentionally does not promote the interrupted tool call.
    assertPrivateTextAbsent(run.events, context);
  });

  it.each(['<think>', '<mm:think>'])('hides split inline reasoning %s while public text remains separate', async open => {
    const close = open.replace('<', '</');
    const run = await fixture(patched);
    await run.send({ reasoning_content: 'Structured private thought.' });
    await run.send({ content: open.slice(0, 3) });
    await run.send({ content: `${open.slice(3)}SECRET${close}SAFE` });
    expect(deltas(run.events).join('')).not.toContain('SECRET');
    const result = await run.finish();
    expect(text(result)).toBe('SAFE');
    expect(result.openclawDelivery?.structuredTextStreaming).toBe(true);
  });

  it('preserves literal reasoning tags inside closed Markdown code', async () => {
    const run = await fixture(patched);
    await run.send({ reasoning_content: 'Private thought.' });
    await run.send({ content: 'Use `<think>example</think>` as code.' });
    expect(text(await run.finish())).toBe('Use `<think>example</think>` as code.');
  });

  it('keeps incomplete EOF as failure and hides any unfinished private tag', async () => {
    const run = await fixture(patched);
    await run.send({ reasoning_content: 'Private thought.' });
    await run.send({ content: '<think>SECRET' });
    const result = await run.eof();
    expect(result.stopReason).toBe('error');
    expect(text(result)).toBe('');
    expect(deltas(run.events).join('')).not.toContain('SECRET');
  });

  it('does not recover unclosed hidden content coalesced with reasoning and stop', async () => {
    const context = subscriberContext();
    const run = await fixture(patched, {}, undefined, false, context);
    await run.send({ reasoning_content: 'Dedicated thought.', content: '<think>SECRET' }, 'stop');
    const result = await run.eof();
    expect(result.stopReason).toBe('stop');
    expect(text(result)).toBe('');
    expect(deltas(run.events).join('')).not.toContain('SECRET');
    expect(context.params.onAgentEvent.mock.calls.filter(([event]) => event.stream === 'assistant' && event.data.text)).toEqual([]);
    expect(context.params.onPartialReply).not.toHaveBeenCalled();
    expect(context.params.onBlockReply).not.toHaveBeenCalled();
  });

  it('does not recover unclosed hidden content before a same-packet native tool', async () => {
    const context = subscriberContext();
    const run = await fixture(patched, {}, undefined, false, context);
    await run.send({ reasoning_content: 'Dedicated thought.', content: '<think>SECRET',
      tool_calls: [{ index: 0, id: 'same_packet_tool', type: 'function', function: {
        name: 'read_file', arguments: '{"path":"fixture"}',
      } }] });
    expect(deltas(run.events).join('')).not.toContain('SECRET');
    const result = await run.finish('tool_calls');
    expect(result.stopReason).toBe('toolUse');
    expect(text(result)).toBe('');
    expect(result.content.find(block => block.type === 'toolCall')?.arguments)
      .toEqual({ path: 'fixture' });
    expect(context.params.onAgentEvent.mock.calls.filter(([event]) => event.stream === 'assistant' && event.data.text)).toEqual([]);
    expect(context.params.onPartialReply).not.toHaveBeenCalled();
    expect(context.params.onBlockReply).not.toHaveBeenCalled();
  });

  it.each(['error', 'abort', 'EOF'])
  ('keeps inline-only tool commentary single across native %s', async failure => {
    const context = subscriberContext();
    const cancellation = new AbortController();
    const run = await fixture(patched, {}, cancellation.signal, false, context);
    await run.send({ content: '<think>Inline private thought.</think>Checking a file.' });
    await run.send({ tool_calls: [{ index: 0, id: 'inline-failure-tool', type: 'function',
      function: { name: 'read', arguments: '{"path":' } }] });
    expect(visibleContent(context.params.onAgentEvent.mock.calls.map(([event]) => event)))
      .toEqual(['Checking a file.']);
    const result = failure === 'error'
      ? await run.fail(new Error('Synthetic transport failure'))
      : failure === 'EOF'
        ? await run.eof()
        : await (() => { cancellation.abort(new Error('Synthetic cancellation')); return run.done; })();
    const events = context.params.onAgentEvent.mock.calls.map(([event]) => event);
    expect(result.stopReason).toBe(failure === 'abort' ? 'aborted' : 'error');
    expect(visibleContent(events)).toEqual(['Checking a file.']);
    expect(result.openclawDelivery?.structuredTextStreaming).not.toBe(true);
    expect(JSON.stringify(events)).not.toContain('Inline private thought');
  });

  it.skipIf(sourceAlreadyPatched).each(['error', 'abort', 'EOF'])
  ('audits pristine inline-only partial text retention after %s', async failure => {
    const context = subscriberContext({}, pristineSubscriber);
    const cancellation = new AbortController();
    const run = await fixture(pristine, {}, cancellation.signal, false, context, pristineSubscriber);
    await run.send({ content: '<think>Inline private thought.</think>Unresolved answer.' });
    const result = failure === 'error'
      ? await run.fail(new Error('Synthetic transport failure'))
      : failure === 'EOF'
        ? await run.eof()
        : await (() => { cancellation.abort(new Error('Synthetic cancellation')); return run.done; })();
    const events = context.params.onAgentEvent.mock.calls.map(([event]) => event);
    expect(result.stopReason).toBe(failure === 'abort' ? 'aborted' : 'error');
    expect(visibleContent(events)).toEqual(['Unresolved answer.']);
    expect(events.some(event => event.stream === 'item' && event.data.kind === 'preamble')).toBe(false);
    expect(events.filter(event => event.stream === 'assistant' && event.data.replace && event.data.text === ''))
      .toEqual([]);
    expect(JSON.stringify(events)).not.toContain('Inline private thought');
  });

});

describe('real native subscriber and Renderer ownership', () => {
  function message(value: string, scope = 'native-message-1', allowed = true) {
    return { role: 'assistant', api: 'openai-completions', provider: model.provider, model: model.id,
      stopReason: 'stop', timestamp: 0,
      usage: { input: 0, output: 0, totalTokens: 0, cacheRead: 0, cacheWrite: 0,
        cost: { input: 0, output: 0, total: 0, cacheRead: 0, cacheWrite: 0 } },
      content: [{ type: 'text', text: value }] as Message['content'],
      openclawDelivery: { textPhaseRequiresTerminal: true, structuredTextStreaming: allowed, messageScopeId: scope } };
  }
  function update(context: SubscriberContext, value: string, delta: string, scope = 'native-message-1', type = 'text_delta') {
    const partial = message(value, scope);
    subscriber.handleMessageUpdate(context, { type: 'message_update', message: partial,
      assistantMessageEvent: { type, contentIndex: 0, delta, partial } });
  }
  function commentary(context: SubscriberContext, value: string, scope = 'native-message-1', owner = 'native-commentary') {
    const partial = message(value, scope);
    partial.content[0].textSignature = JSON.stringify({ v: 1, id: owner, phase: 'commentary' });
    subscriber.handleMessageUpdate(context, { type: 'message_update', message: partial,
      assistantMessageEvent: { type: 'toolcall_delta' } });
    return partial;
  }
  // Content-free progress is independent of protected text publication and source ownership.
  const events = (context: SubscriberContext) => context.params.onAgentEvent.mock.calls
    .map(([event]) => event)
    .filter(event => !(event.stream === 'item' && event.data.kind === 'status' &&
      event.data.itemId === 'run-stream-progress'));

  it('keeps multiple commentary blocks sharing the same native item ID in one complete snapshot', async () => {
    const context = subscriberContext();
    const partial = message('First.');
    partial.content = ['First.', 'Second.'].map(value => ({ type: 'text', text: value,
      textSignature: JSON.stringify({ v: 1, id: 'native-caption', phase: 'commentary' }) }));
    await subscriber.handleMessageEnd(context, { type: 'message_end', message: partial });
    expect(visibleContent(events(context))).toEqual(['First.\nSecond.']);
  });

  it('keeps identical text in two independent native messages', async () => {
    const context = subscriberContext();
    const partial = commentary(context, 'Same on purpose.');
    await subscriber.handleMessageEnd(context, { type: 'message_end', message: partial });
    subscriber.handleMessageStart(context, { type: 'message_start', message: message('', 'native-message-2') });
    await subscriber.handleMessageEnd(context, { type: 'message_end', message: message('Same on purpose.', 'native-message-2') });
    expect(visibleContent(events(context))).toEqual(['Same on purpose.', 'Same on purpose.']);
  });

  it('stops publication after native unsubscribe without a new publication queue', async () => {
    const context = subscriberContext();
    update(context, 'Checking.', 'Checking.');
    const partial = commentary(context, 'Checking.');
    (context.state as { unsubscribed: boolean }).unsubscribed = true;
    const count = events(context).length;
    await subscriber.handleMessageEnd(context, { type: 'message_end', message: partial });
    expect(events(context)).toHaveLength(count);
  });

  it('retains native callback failure handling and publishes subsequent snapshots', () => {
    const context = subscriberContext();
    context.params.onAgentEvent.mockImplementationOnce(() => { throw new Error('Synthetic callback failure'); });
    expect(() => update(context, 'First.', 'First.')).not.toThrow();
    update(context, 'First. Second.', ' Second.');
    expect(visibleContent(events(context))).toEqual(['First. Second.']);
  });

  it('preserves explicit finalization admission deferral', () => {
    const context = subscriberContext({ onBeforeTerminalDelivery: vi.fn() });
    update(context, 'Protected final answer.', 'Protected final answer.');
    expect(events(context)).toEqual([]);
    expect(JSON.stringify(context.params.onAgentEvent.mock.calls)).not.toContain('Protected final answer.');
    expect(context.params.onPartialReply).not.toHaveBeenCalled();
    expect(context.params.onBlockReply).not.toHaveBeenCalled();
  });
});
