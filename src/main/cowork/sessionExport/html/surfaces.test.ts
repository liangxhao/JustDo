// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';

import { OPENCLAW_NESTED_TOOL_CUSTOM_TYPE } from '../../../../shared/openclaw/constants';
import { NativeWidgetToolIdentity } from '../../../../shared/plugins/nativeIds';
import { markSessionExportAppReference } from './appReference';
import { renderSessionExportHtml } from './document';
import type { SessionExportHostedPreviewRender } from './hostedPagePreview';
import type { SessionExportHtmlPreviewRender } from './htmlPreview';

async function render(
  rows: readonly unknown[],
  previews: Pick<Parameters<typeof renderSessionExportHtml>[0], 'renderHtmlPreview' | 'renderHostedPreview'> = {},
) {
  async function* messages() { yield* rows; }
  const output = await Array.fromAsync(renderSessionExportHtml({
    title: 'Surfaces', createdAt: 1_736_218_400_000, language: 'en', ...previews,
  }, messages()));
  return new DOMParser().parseFromString(output.join(''), 'text/html');
}

const content = (text: string) => [{ type: 'text', text }];
const nativeInput = (id: string, name: string, args: unknown, runId = 'run-a') =>
  ({ role: 'toolUse', id, name, arguments: args, runId });
const nativeResult = (toolCallId: string, toolName: string, extra: object, runId = 'run-a') =>
  ({ role: 'toolResult', toolCallId, toolName, runId, ...extra });

function appDetails(id: string, viewId: string, title: string) {
  const mcpApp = { viewId, serverName: 'demo', toolName: 'show', toolCallId: id, uiResourceUri: 'ui://hidden-resource' };
  return {
    mcpServer: 'demo',
    mcpTool: 'show',
    mcpAppPreview: {
      kind: 'canvas', mcpApp,
      view: { id: viewId, title },
      presentation: { target: 'assistant_message', sandbox: 'scripts' },
    },
  };
}

test('shows Widget parameters as typed values and nested disclosures while keeping source inert', async () => {
  const source = '<script>privateState = true</script>';
  const publicLink = 'https://weather.example/report';
  const doc = await render([
    nativeInput('widget-call', 'show_widget', {
      title: '<em>Weather</em>',
      widget_code: source,
      pin: false,
      choices: [1, null, { theme: 'dark' }],
      ticket: 'hidden-ticket',
      capabilities: { netOrigins: ['https://private.example'] },
      presentation: { target: 'assistant_message', frame: 'card', url: 'https://private.example' },
      options: { resourceUrl: publicLink, caption: 'Report' },
    }),
    nativeResult('widget-call', 'show_widget', { content: content('Weather output') }),
  ]);
  const card = doc.querySelector('[aria-label="Widget"]')!;
  expect(card.closest('.process-item')?.querySelector('.process-item-title')?.textContent).toBe('<em>Weather</em>');
  expect(card.querySelectorAll('details')).toHaveLength(4);
  expect([...card.querySelectorAll('dt')].map(item => item.textContent)).toEqual([
    'title', 'pin', 'choices', 'theme', 'presentation', 'target', 'frame', 'options', 'resourceUrl', 'caption',
  ]);
  expect(card.textContent).not.toContain('privateState');
  expect(card.textContent).toContain(publicLink);
  expect(card.textContent).toContain('assistant_message');
  expect(card.textContent).toContain('false');
  expect(card.textContent).toContain('null');
  expect(card.textContent).not.toContain('Weather output');
  expect(card.textContent).not.toContain('hidden-ticket');
  expect(card.textContent).not.toContain('private.example');
  expect(card.querySelector('script, em, iframe, form, a')).toBeNull();
});

test.each([false, true])('prints only the exact Widget dispatcher content with separate media %s', async separateMedia => {
  const dispatcher = 'tool_call';
  const nativeTool = {
    id: NativeWidgetToolIdentity.catalogId,
    name: NativeWidgetToolIdentity.directName,
    source: NativeWidgetToolIdentity.catalogSource,
  };
  const result = {
    tool: nativeTool,
    result: { content: content('Converted'), details: {
      kind: 'canvas',
      view: { id: 'widget-view-private' },
      presentation: { target: 'assistant_message', sandbox: 'scripts', title: 'Conversion' },
    } },
  };
  const payload = separateMedia
    ? { result: content(JSON.stringify(result)), content: [{ type: 'file', path: 'C:/workspace/report.txt' }] }
    : { result, content: content('outer transport mirror') };
  const doc = await render([
    nativeInput('wrapped-widget', dispatcher, { id: nativeTool.id, args: { title: 'Conversion', kind: 'html' } }),
    nativeResult('wrapped-widget', dispatcher, payload),
  ]);
  const card = doc.querySelector('[aria-label="Widget"]')!;
  expect(card.closest('.process')).toBeNull();
  expect(card.querySelector('.surface-card-title strong')?.textContent).toBe('Conversion');
  expect(card.textContent).toContain('Converted');
  expect(card.textContent).not.toMatch(/openclaw:core|outer transport mirror/u);
  expect(card.textContent).not.toContain('widget-view-private');
});

test('exports the current Widget dispatcher envelope without exposing its view receipt', async () => {
  const dispatcher = 'dispatch_action';
  const widget = {
    id: NativeWidgetToolIdentity.catalogId,
    name: NativeWidgetToolIdentity.directName,
    source: NativeWidgetToolIdentity.catalogSource,
  };
  const result = {
    tool: widget,
    result: { content: content(JSON.stringify({
      kind: 'canvas',
      view: { id: 'widget-view-private' },
      presentation: { target: 'assistant_message', sandbox: 'scripts', title: 'Current Widget' },
    })) },
  };
  const doc = await render([
    nativeInput('widget', dispatcher, { id: widget.id, args: { title: 'Current Widget' } }),
    nativeResult('widget', dispatcher, { result }),
  ]);

  const card = doc.querySelector('[aria-label="Widget"]')!;
  expect(card.closest('.process')).toBeNull();
  expect(card.querySelector('.surface-card-title strong')?.textContent).toBe('Current Widget');
  expect(doc.body.textContent).not.toContain('widget-view-private');
});

test('exports a projected Widget result only with its exact native dispatcher call', async () => {
  const dispatcher = 'dispatch_action';
  const widgetContent = content(JSON.stringify({
    kind: 'canvas',
    view: { id: 'widget-view-private' },
    presentation: { target: 'assistant_message', sandbox: 'scripts', title: 'Projected Widget' },
  }));
  const widgetInput = (id: string) => ({
    role: 'assistant', runId: 'run-a', content: [{
      type: 'toolCall', id, name: dispatcher,
      arguments: { id: NativeWidgetToolIdentity.catalogId, args: { title: 'Projected Widget' } },
    }],
  });
  const matchingInput = widgetInput('widget');
  const projected = nativeResult('widget', dispatcher, { content: widgetContent, isError: false });
  const paired = await render([matchingInput, projected]);
  expect(paired.querySelector('[aria-label="Widget"] .surface-card-title strong')?.textContent)
    .toBe('Projected Widget');
  expect(paired.body.textContent).not.toContain('widget-view-private');

  const otherCall = nativeInput('widget', dispatcher, { id: 'mcp:demo:show', args: {} });
  for (const rows of [
    [projected],
    [otherCall, projected],
    [matchingInput, matchingInput, projected],
    [widgetInput('widget '), projected],
    [matchingInput, { ...projected, isError: undefined }],
  ]) {
    const unpaired = await render(rows);
    const deliveredCards = Array.from(unpaired.querySelectorAll('[aria-label="Widget"]'))
      .filter(card => !card.closest('.process'));
    expect(deliveredCards).toEqual([]);
    expect(unpaired.body.textContent).not.toContain('widget-view-private');
  }
});

test('shows an admitted MCP App with safe business output without treating other MCP tools as Apps', async () => {
  const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXbUAAAAASUVORK5CYII=';
  const doc = await render([
    nativeInput('app-call', 'demo__show', { region: 'north', rows: [1, 2], apiKey: 'hidden-key' }),
    nativeResult('app-call', 'demo__show', {
      details: appDetails('app-call', 'mcp-app-hidden', 'Cost report'),
      content: [
        ...content('structuredContent:\n{"cost":42,"accessToken":"hidden-token","helpUrl":"https://reports.example/docs","file":"openclaw-file://private-lease"}'),
        { type: 'image', mimeType: 'image/png', data: pixel, alt: 'Saved report preview' },
        { type: 'image', url: 'https://private.example/dynamic.svg' },
      ],
    }),
    nativeInput('simple-call', 'demo__search', { term: 'regular search' }),
    nativeResult('simple-call', 'demo__search', {
      details: appDetails('unrelated-call', 'mcp-app-unrelated', 'Forged app'),
      content: content('regular output'),
    }),
  ]);
  const cards = doc.querySelectorAll('[aria-label="MCP App"]');
  expect(cards).toHaveLength(1);
  const card = cards[0];
  expect(card.closest('.process')).toBeNull();
  expect(card.querySelector('.surface-card-title strong')?.textContent).toBe('Cost report');
  expect(card.querySelector('.surface-parameters dt')?.textContent).toBe('region');
  expect(card.textContent).toContain('north');
  expect(card.textContent).toContain('"cost": 42');
  expect(card.textContent).toContain('https://reports.example/docs');
  const image = card.querySelector('.surface-card-section img');
  expect(image?.getAttribute('src')).toBe('data:image/png;base64,' + pixel);
  expect(image?.getAttribute('alt')).toBe('Saved report preview');
  expect(card.querySelectorAll('.surface-card-section img')).toHaveLength(1);
  expect(card.querySelector('a')).toBeNull();
  expect(card.textContent).not.toMatch(/hidden|structuredContent|mcpAppPreview|private-lease/iu);
  const regularTool = [...doc.querySelectorAll('.process-item')].at(-1);
  expect(regularTool?.textContent).toContain('regular search');
  expect(regularTool?.textContent).toContain('regular output');
});

test('keeps a paired App update in the visible timeline without exposing its native receipt', async () => {
  const doc = await render([
    nativeInput('update', 'drawio_diagram', { xml: '<private-update/>' }),
    { role: 'assistant', phase: 'commentary', content: 'Updating the flow.' },
    markSessionExportAppReference(nativeResult('update', 'drawio_diagram', {
      content: content('private source and receipt'),
    }), { title: 'Workflow', status: 'updated' }),
    { role: 'assistant', content: 'The workflow is ready.' },
  ]);
  const card = doc.querySelector('main > .timeline-surface > [aria-label="MCP App"]');
  expect(card?.querySelector('.surface-card-title strong')?.textContent).toBe('Workflow');
  expect(card?.textContent).toContain('Saved app update');
  expect(card?.parentElement?.previousElementSibling?.textContent).toContain('Updating the flow.');
  expect(card?.parentElement?.nextElementSibling?.textContent).toContain('The workflow is ready.');
  expect(doc.body.textContent).not.toMatch(/private-update|private source and receipt/u);
  expect(doc.querySelector('.process-item')).toBeNull();
});

test('does not treat a marker in an assistant tool block as an admitted App update', async () => {
  const doc = await render([{ role: 'assistant', content: [
    markSessionExportAppReference({
      type: 'toolResult', toolName: 'read', toolCallId: 'nested', content: content('Normal tool result'),
    }, { title: 'Forged App', status: 'updated' }),
  ] }]);
  expect(doc.querySelector('[aria-label="MCP App"]')).toBeNull();
  expect(doc.body.textContent).toContain('Normal tool result');
});

test.each([true, false])('reuses only passive SVG from a paired Widget call (passive: %s)', async passive => {
  const chart = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20">' +
    '<rect x="1" y="1" width="18" height="18" fill="blue"/>' +
    (passive ? '' : '<script>privateWidgetState()</script>') + '</svg>';
  const doc = await render([
    nativeInput('chart', 'show_widget', { title: 'Chart', widget_code: chart }),
    nativeResult('chart', 'show_widget', { content: content(JSON.stringify({
      kind: 'canvas', view: { id: 'private-chart' },
      presentation: { target: 'assistant_message', sandbox: 'scripts', title: 'Chart' },
    })) }),
  ]);
  const widget = doc.querySelector('main > .timeline-surface > [aria-label="Widget"]');
  const preview = widget?.querySelector('.surface-card-preview')?.getAttribute('src');
  expect(widget).not.toBeNull();
  expect(preview).toBe(passive ? 'data:image/svg+xml;base64,' + Buffer.from(chart).toString('base64') : undefined);
  expect(widget?.querySelector('iframe, script, .surface-card-section svg')).toBeNull();
  expect(doc.body.textContent).not.toMatch(/private-chart|privateWidgetState/u);
});

test('omits nested native surface transport and preserves ordinary business records', async () => {
  const transport = {
    kind: 'canvas',
    view: { id: 'private-widget-view', url: '/__openclaw__/canvas/private-widget-view' },
    presentation: { target: 'assistant_message', sandbox: 'scripts', receipt: { ticket: 'private-widget-ticket' } },
    widget_code: '<script>privateWidgetSource</script>',
  };
  const ordinary = { kind: 'canvas', view: { title: 'Projection' }, presentation: { sandbox: 'scripts' } };
  const output = { items: [ordinary, transport, null], totals: { cost: 42, preview: transport } };
  const doc = await render([nativeResult('app-call', 'demo__show', {
    details: appDetails('app-call', 'app-view', 'Cost report'),
    content: content(`structuredContent:\n${JSON.stringify(output)}`),
  })]);

  const result = doc.querySelector('[aria-label="MCP App"] pre code');
  expect(JSON.parse(result?.textContent ?? '')).toEqual({
    items: [ordinary, null], totals: { cost: 42 },
  });
  expect(doc.body.textContent).not.toMatch(/private-widget|privateWidgetSource/u);
});

test('preserves business fields beside a native MCP preview while omitting its transport envelopes', async () => {
  const detail = appDetails('app-call', 'private-app-view', 'Cost report');
  const output = {
    summary: 'Quarterly totals',
    count: 42,
    mcpAppPreview: detail.mcpAppPreview,
    details: { currency: 'USD', mcpAppPreview: detail.mcpAppPreview },
    ordinary: { mcpAppPreview: { type: 'report', note: 'Public catalog' } },
    mirroredResult: {
      content: content('private-mirrored-output'),
      details: { ...detail, extraTransportField: 'private-native-transport' },
    },
  };
  const doc = await render([nativeResult('app-call', 'demo__show', {
    details: detail,
    content: content(`structuredContent:\n${JSON.stringify(output)}`),
  })]);

  const result = doc.querySelector('[aria-label="MCP App"] pre code');
  expect(JSON.parse(result?.textContent ?? '')).toEqual({
    summary: 'Quarterly totals', count: 42, details: { currency: 'USD' },
    ordinary: { mcpAppPreview: { type: 'report', note: 'Public catalog' } },
  });
  expect(doc.body.textContent).not.toMatch(/private-(?:app-view|mirrored-output|native-transport)/u);
});

test('retains the exact nested MCP App and ignores a non-matching child result', async () => {
  const nestedCall = {
    type: 'toolCall', id: 'nested-call', name: 'demo__show', runId: 'run-a', parentToolCallId: 'outer-call',
    arguments: { zoom: 0, legend: false },
  };
  const result = {
    type: 'toolResult', role: 'toolResult', toolCallId: 'nested-call', toolName: 'demo__show',
    runId: 'run-a', parentToolCallId: 'outer-call', details: appDetails('nested-call', 'mcp-app-nested', 'Nested app'),
    content: content('Nested report'),
  };
  const doc = await render([{
    role: 'custom',
    customType: OPENCLAW_NESTED_TOOL_CUSTOM_TYPE,
    display: true,
    excludeFromContext: true,
    runId: 'run-a',
    content: [nestedCall, { ...result, parentToolCallId: 'foreign-call' }, result],
  }]);
  const cards = doc.querySelectorAll('[aria-label="MCP App"]');
  expect(cards).toHaveLength(1);
  expect(cards[0].querySelector('.surface-parameters')?.textContent).toContain('zoom0');
  expect(cards[0].querySelector('.surface-parameters')?.textContent).toContain('legendfalse');
  expect(cards[0].textContent).toContain('Nested report');
  expect(cards[0].textContent).not.toMatch(/nested-call|outer-call|foreign-call|mcp-app-nested/u);
});

test.each([
  { phase: 'failed', label: 'Failed' },
  { phase: 'cancelled', label: 'Cancelled' },
])('keeps the parameters and $phase status of an exact nested App', async ({ phase, label }) => {
  const nested = 'failed-nested';
  const doc = await render([{
    role: 'custom', customType: OPENCLAW_NESTED_TOOL_CUSTOM_TYPE, display: true, excludeFromContext: true,
    runId: 'run-a',
    content: [{
      type: 'toolCall', id: nested, name: 'demo__show', runId: 'run-a', parentToolCallId: 'outer',
      arguments: { region: 'north' },
    }, {
      type: 'toolResult', role: 'toolResult', toolCallId: nested, toolName: 'demo__show',
      runId: 'run-a', parentToolCallId: 'outer', details: appDetails(nested, 'private-view', 'Failed report'),
      phase, isError: true, content: content('private failed result'),
    }],
  }]);
  const card = doc.querySelector('main > .timeline-surface > [aria-label="MCP App"]');
  expect(card?.querySelector('.surface-card-title strong')?.textContent).toBe('Failed report');
  expect(card?.querySelector('.surface-card-status')?.textContent).toBe(label);
  expect(card?.querySelector('.surface-parameters')?.textContent).toContain('regionnorth');
  expect(doc.body.textContent).not.toMatch(/private-view|private failed result/u);
});

test.each([false, true])('keeps an App call and result together at a batch boundary with commentary %s', async commentary => {
  const priorTools = Array.from({ length: commentary ? 126 : 127 }, (_, index) =>
    nativeInput(`earlier-${index}`, 'read', { part: index }));
  const doc = await render([
    ...priorTools,
    nativeInput('app-at-limit', 'demo__show', { section: 'overview' }),
    ...(commentary ? [{ role: 'assistant', phase: 'commentary', content: 'Formatting the report' }] : []),
    nativeResult('app-at-limit', 'demo__show', {
      details: appDetails('app-at-limit', 'app-view', 'Overview report'),
      content: content('Overview details'),
    }),
  ]);
  expect(doc.querySelectorAll('.process-item')).toHaveLength(priorTools.length);
  const card = doc.querySelector('main > .timeline-surface > [aria-label="MCP App"]');
  expect(card?.querySelector('.surface-card-title strong')?.textContent).toBe('Overview report');
  expect(card?.querySelector('.surface-parameters')?.textContent).toContain('sectionoverview');
  expect(card?.textContent).toContain('Overview details');
});

test('attaches dispatcher App parameters only for the resolved catalog identity', async () => {
  const dispatcher = 'tool_call';
  const result = (id: string, title: string) => nativeResult(id, dispatcher, {
    result: {
      tool: { source: 'mcp', id: 'mcp:demo:show', mcp: { serverName: 'demo', toolName: 'show' } },
      result: { details: appDetails('resolved-call', `mcp-app-${id}`, title), content: content('Verified result') },
    },
  });
  const doc = await render([
    nativeInput('matched', dispatcher, { id: 'mcp:demo:show', args: { label: 'Matched parameters' } }),
    result('matched', 'Matched app'),
    nativeInput('mismatched', dispatcher, {
      id: 'mcp:demo:other', args: { label: 'Other parameters', apiKey: 'private-credential' },
    }),
    result('mismatched', 'Mismatched app'),
  ]);
  const [matched, mismatched] = doc.querySelectorAll('[aria-label="MCP App"]');
  expect(matched?.textContent).toContain('Matched parameters');
  expect(matched?.textContent).toContain('Verified result');
  expect(mismatched?.textContent).toContain('No parameters are available');
  expect(mismatched?.textContent).not.toContain('Other parameters');
  expect(doc.body.textContent).toContain('Other parameters');
  expect(doc.body.textContent).not.toContain('private-credential');
});

test('hides the native outer MCP dispatcher transport while keeping the nested App card', async () => {
  const parentToolCallId = 'outer';
  const toolCallId = 'tool_call:outer:demo__show:1';
  const toolName = 'demo__show';
  const dispatcher = 'tool_call';
  const catalogId = 'mcp:demo:demo__show';
  const details = appDetails(toolCallId, 'private-result-view', 'Nested report');
  const resultContent = content('Recorded result');
  const envelope = JSON.stringify({
    tool: { id: catalogId, name: toolName, source: 'mcp' },
    result: { details, content: resultContent },
  });
  const outerContent = [
    '<<<EXTERNAL_UNTRUSTED_CONTENT id="0123456789abcdef">>>',
    'Source: API', '---', envelope,
    '<<<END_EXTERNAL_UNTRUSTED_CONTENT id="0123456789abcdef">>>',
  ].join('\n');
  const doc = await render([
    nativeInput(parentToolCallId, dispatcher, { id: catalogId, args: { region: 'north' } }),
    {
      role: 'custom', customType: OPENCLAW_NESTED_TOOL_CUSTOM_TYPE, display: true, excludeFromContext: true,
      runId: 'run-a',
      content: [{
        type: 'toolCall', id: toolCallId, name: toolName, runId: 'run-a', parentToolCallId,
        arguments: { region: 'north' },
      }, {
        type: 'toolResult', role: 'toolResult', toolCallId, toolName, runId: 'run-a', parentToolCallId,
        details, content: resultContent,
      }],
    },
    nativeResult(parentToolCallId, dispatcher, { content: content(outerContent) }),
  ]);

  const cards = doc.querySelectorAll('[aria-label="MCP App"]');
  expect(cards).toHaveLength(1);
  expect(cards[0].textContent).toContain('regionnorth');
  expect(cards[0].textContent).toContain('Recorded result');
  expect(doc.body.textContent).not.toMatch(/private-result-view|ui:\/\/hidden-resource|EXTERNAL_UNTRUSTED_CONTENT/u);
});

test('keeps native preview transport out of failed surface records', async () => {
  const widget = {
    id: NativeWidgetToolIdentity.catalogId,
    name: NativeWidgetToolIdentity.directName,
    source: NativeWidgetToolIdentity.catalogSource,
  };
  const doc = await render([
    nativeInput('failed-app', 'demo__show', { region: 'east' }),
    nativeResult('failed-app', 'demo__show', {
      isError: true,
      details: appDetails('failed-app', 'private-app-view', 'Failed report'),
      content: content('Native envelope private-app-ticket'),
    }),
    nativeResult('failed-widget', 'tool_call', {
      result: {
        tool: widget,
        result: {
          isError: true,
          content: content('Native envelope private-widget-ticket'),
          details: {
            kind: 'canvas',
            view: { id: 'private-widget-view' },
            presentation: { target: 'assistant_message', sandbox: 'scripts', title: 'Failed widget' },
          },
        },
      },
    }),
  ]);
  expect(doc.querySelector('[aria-label="MCP App"] .surface-parameters')?.textContent).toContain('regioneast');
  expect(doc.querySelector('[aria-label="Widget"]')?.textContent).toContain('No parameters are available');
  expect(doc.querySelectorAll('.surface-card-status.failed')).toHaveLength(2);
  expect(doc.body.textContent).not.toMatch(/private-[\w-]+/u);
});

test('labels unbound content blocks without inferring parameters or opening references', async () => {
  const doc = await render([{
    role: 'assistant', content: [
      { type: 'mcpApp', title: 'Report', url: 'https://private.example' },
      { type: 'canvas', title: 'Drawing' },
    ],
  }]);
  const card = doc.querySelector('[aria-label="MCP App"]')!;
  expect(card.textContent).toContain('Report');
  expect(card.textContent).toContain('No parameters are available in this history.');
  expect(card.textContent).not.toContain('private.example');
  expect(card.querySelector('a, iframe, form')).toBeNull();
  expect(doc.querySelector('[aria-label="Interactive content"]')?.textContent).toContain('Drawing');
});

test('renders passive webpage cards without interpreting examples or exposing hosted routes', async () => {
  const example = '[embed url="https://example.test/example" title="Example" /]';
  const doc = await render([
    { role: 'user', content: example },
    { role: 'assistant', content: [
      { type: 'text', text: 'Before\n\n[embed url="https://example.test/report?q=1#group" title="Report"]**Read the report**[/embed]\n\nAfter' },
      { type: 'canvas', preview: { kind: 'canvas', render: 'url', ref: 'private-doc', title: 'Hosted summary', fallbackText: 'Stored explanation' } },
      { type: 'text', text: '[embed url="http://localhost:19200/private" title="Local report" /]' },
      { type: 'text', text: 'Literal: ' + String.fromCharCode(96) + example + String.fromCharCode(96) },
    ] },
  ]);
  const cards = [...doc.querySelectorAll('[aria-label="Embedded webpage"]')];
  expect(cards.map(card => card.querySelector('strong')?.textContent)).toEqual(['Report', 'Hosted summary', 'Local report']);
  expect(cards[0].querySelector('a')?.getAttribute('href')).toBe('https://example.test/report?q=1#group');
  expect(cards[0].querySelector('.surface-card-fallback strong')?.textContent).toBe('Read the report');
  expect(cards[1].textContent).toContain('Stored explanation');
  expect(cards[1].querySelector('a')).toBeNull();
  expect(cards[2].querySelector('a')).toBeNull();
  expect(doc.querySelector('.user .bubble')?.textContent).toContain(example);
  expect(doc.querySelector('.assistant code')?.textContent).toBe(example);
  expect(doc.body.innerHTML).not.toMatch(/private-doc|localhost:19200|<iframe/u);
});

test('embeds paired Widgets and hosted pages with fallbacks for unavailable and external pages', async () => {
  const widgetHtml = '<main><h2>Overview</h2></main><script>privateWidgetScript()</script>';
  const preview = vi.fn<SessionExportHtmlPreviewRender>().mockResolvedValue({
    htmlOpen: '<html>', body: '<body><h2>Offline content</h2></body>', head: '<style>h2 { color: blue; }</style>',
  });
  const hosted = vi.fn<SessionExportHostedPreviewRender>().mockResolvedValueOnce({
    htmlOpen: '<html>', body: '<body><p>Published report</p></body>', head: '',
  });
  const nativeWidgetResult = (id: string, fail = false) => nativeResult(id, 'show_widget', {
    isError: fail,
    content: content(JSON.stringify({
      kind: 'canvas', view: { id: 'native-widget-doc' },
      presentation: { target: 'assistant_message', sandbox: 'scripts' },
    })),
  });
  const doc = await render([
    nativeInput('saved', 'show_widget', { title: 'Widget report', widget_code: widgetHtml }),
    nativeWidgetResult('saved'),
    nativeInput('failed', 'show_widget', { title: 'Failed Widget', widget_code: '<p>Failed content</p>' }),
    nativeWidgetResult('failed', true),
    { role: 'assistant', content: '[embed ref="hosted-doc-private" title="Hosted report" height="540"]Unused fallback[/embed]\n\n' +
      '[embed ref="missing-doc" title="Unavailable report"]Fallback[/embed]\n\n' +
      '[embed url="https://example.test/public-report" title="External report" /]' },
    { role: 'user', content: '[embed ref="not-an-assistant" /]' },
  ], { renderHtmlPreview: preview, renderHostedPreview: hosted });

  expect(preview).toHaveBeenCalledExactlyOnceWith(widgetHtml);
  expect(hosted.mock.calls).toEqual([
    [{ url: '/__openclaw__/canvas/documents/hosted-doc-private/index.html' }],
    [{ url: '/__openclaw__/canvas/documents/missing-doc/index.html' }],
  ]);
  const frames = [...doc.querySelectorAll('iframe')];
  expect(frames.map(frame => frame.title)).toEqual(['Widget report', 'Hosted report']);
  expect(frames.every(frame => frame.getAttribute('sandbox') === '' && !frame.hasAttribute('src'))).toBe(true);
  expect(frames[0].srcdoc).toContain('Offline content');
  expect(frames[1].srcdoc).toContain('Published report');
  expect(frames[1].height).toBe('540');
  expect(doc.querySelector('.surface-card-fallback')?.textContent?.trim()).toBe('Fallback');
  expect(doc.querySelector('a.surface-card-link')?.getAttribute('href')).toBe('https://example.test/public-report');
  expect(doc.body.innerHTML).not.toMatch(/hosted-doc-private|missing-doc|Unused fallback|privateWidgetScript|Failed content|native-widget-doc/u);
});
