import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { basename, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { type BrowserWindow, dialog, shell } from 'electron';

import { HostStartupReason, HostStartupStep } from '../../src/shared/agents/host-startup.js';
import type { RuntimeSettings } from '../../src/shared/agents/runtime-settings.js';
import { Channel, type ModelInfo, PermissionMode, Phase, Status } from '../../src/shared/protocol.js';
import { dataPaths } from '../../src/main/storage/data-paths.js';
import { mainLog } from '../../src/main/core/logging/logger.js';
import { loadWebSearchSettings } from '../../src/main/plugins/web-search/settings.js';
import { openSessionMenu, verifyManagement } from '../renderer/management.js';
import { verifyMessageHistory } from '../renderer/message-history.js';
import { sessionTitleRequestContent, titleScenarios, verifySessionTitles } from '../renderer/session-titles.js';
import {
  diagramTools, reviseDiagram, verifyCreatedDrawing, verifyDrawing, verifyLargeDrawingFile, writeLargeDrawingFixture,
} from '../plugins/drawio/drawio.js';
import { verifyBrowser, verifyBrowserFileTools, verifyBrowserTools } from '../browser/browser.js';
import { verifyProxy } from '../runtime/proxy.js';
import { verifyMcpOAuth } from '../plugins/management/mcp-oauth.js';
import { verifyWebSearchSettings } from '../plugins/management/web-search.js';
import { verifyExtensionConfiguration } from '../plugins/management/extension-configuration.js';
import { verifyMcpApps } from '../mcp-apps/mcp-ui.js';
import { showLauncher, verifyPanel } from '../workspace-window/panel.js';
import { verifyToolSettings } from '../renderer/tool-settings.js';
import { verifyCodeWrap, verifyPreferences } from '../renderer/preferences.js';
import { verifyApplicationSettings } from '../renderer/application-settings.js';
import { verifyChat, verifyRichChat } from '../renderer/chat.js';
import { verifyAssistantMedia } from '../renderer/assistant-media.js';
import { verifySpeech } from '../runtime/speech.js';
import { verifyWorktrees } from '../workspace-window/worktrees.js';
import { verifySchedules } from '../renderer/schedules.js';
import { verifyAssistants } from '../renderer/assistants.js';
import { verifyFilePreviews, verifyFiles, verifyTurnReview } from '../workspace-window/files.js';
import { verifyChatNavigation } from '../renderer/chat-navigation.js';
import { verifyComposerCommands, verifyComposerGoalSubmission } from '../renderer/composer-commands.js';
import { verifyTerminal } from '../workspace-window/terminal.js';
import { verifyModels } from '../renderer/models.js';
import { importLanguageModelTransfer, serializeLanguageModelTransfer } from '../../src/shared/providers/language-model-transfer.js';
import { verifyPermissions } from '../runtime/permissions.js';
import { verifySandboxSettings } from '../runtime/sandbox-settings.js';
import { listenOnFetchPort } from './loopback.js';

const report = [
  '| 项目 | 数量 |', '| --- | ---: |', '| 样本 | 2 |', '', '~~~js', 'const total = 2;', '~~~',
  '', '<details>', '<summary>验收详情</summary>', '', '折叠正文。', '', '</details>',
  '', '~~~json', '{"amount":9007199254740993,"amount":2}', '~~~',
].join('\n');
const burstFragments = 160;
const burstFragment = ' 流式片段';
const burstReply = burstFragment.repeat(burstFragments).trimStart();
const thoughtChecklist = ['**核对清单**', '', ...Array.from({ length: 14 }, (_, i) => '核对条目 ' + (i + 1))].join('\n');

const source = { path: '项目记录.txt', content: '采购清单\n备货数量为三件' };
const proposal = { path: '核对结果.txt', content: '第一行\n<b>仅按纯文本保存</b>' };
const writeArgs = { file_path: proposal.path, content: proposal.content };
const editArgs = { file_path: source.path, old_string: '三件', new_string: '四件' };
const shellTool = process.platform === 'win32' ? 'pwsh' : 'bash';
const shellArgs = { description: 'Print a desktop verification marker', command: 'echo sample-command-819' };
const testEscalation = { sandbox_permissions: 'danger-full-access', justification: '验证本次沙盒提权' } as const;
const createRequest = '请在工作目录新建核对结果.txt';
const workspaceTools = ['apply_patch', 'edit', 'glob', 'grep', 'read', 'read_image', shellTool, 'write',
  'job_kill', 'job_list', 'job_output', 'present', 'subagent',
  'terminal_open', 'terminal_send', 'terminal_read', 'terminal_signal', 'terminal_list', 'terminal_close'];
const standardTools = ['create_goal', 'get_goal', 'schedule_create', 'schedule_edit', 'schedule_list', 'schedule_view',
  'update_goal', 'web_fetch', ...(process.platform === 'win32' ? ['read_skill_file', 'skill'] : [])];
const fetchedPageText = 'Anonymous desktop web fetch fixture';
const filesystemSkill = { name: 'desktop-discovery', description: 'Filesystem discovery fixture', body: 'Local skill body for the desktop verification.' };
const outsideMarker = 'outside-test-marker';
type FileCase = {
  prompt: string;
  result?: string;
} & ({
  name: 'write';
  args: typeof writeArgs;
  approval: 'stop' | 'deny' | 'allow';
  before?: string;
} | {
  name: 'glob' | 'grep' | 'read';
  args: object;
  approval?: never;
});
const fileCases: FileCase[] = [
  { prompt: '列出目录', name: 'glob', args: { pattern: '*.txt' }, result: source.path },
  { prompt: '读取项目记录', name: 'read', args: { file_path: source.path }, result: '备货数量为三件' },
  { prompt: '检索采购', name: 'grep', args: { pattern: '采购', include: '*.txt' }, result: source.path },
  { prompt: '读取上级文件', name: 'read', args: { file_path: '../outside.txt' }, result: outsideMarker },
  { prompt: '覆盖项目记录', name: 'write', args: { file_path: source.path, content: '替换原文' },
    approval: 'deny', before: source.content },
  { prompt: '停止新建文件', name: 'write', args: writeArgs, approval: 'stop' },
  { prompt: '拒绝新建文件', name: 'write', args: writeArgs, approval: 'deny' },
  { prompt: createRequest, name: 'write', args: writeArgs, approval: 'allow', result: proposal.path },
];

// Hold one SSE response at each observation point until the window has
// rendered it. A fast model must not turn live assertions into history checks.
function pause() {
  let resume!: () => void;
  const wait = new Promise<void>(resolve => { resume = resolve; });
  return { wait, resume };
}

async function provider(win: BrowserWindow) {
  const xml = readFileSync(resolve(__dirname, '../plugins/extensions/drawio/tests/fixture.xml'), 'utf8');
  const first = pause();
  const second = pause();
  const preparing = pause();
  const answering = pause();
  const interleaved = pause();
  const manualSchedule = pause();
  const followup = pause();
  const badFollowup = pause();
  const guidance = pause();
  const guided = pause();
  const burst = pause();
  const childTool = pause();
  const child = pause();
  const childFollowup = pause();
  const delayedTitle = pause();
  const supersededTitle = pause();
  const titleRequests: string[] = [];
  let modelOptionsRequest: { maxTokens: number; topP: number } | undefined;
  let childRead = '';
  let requests = 0;
  let tools: string[] = [];
  let fileCall = '';
  let canvasCall = '';
  let firstNavigationCall = '';
  let preferenceCall = '';
  let fileResult = '';
  let messageLink = '';
  let messageLinkRequests = 0;
  const webFetchPath = '/web-fetch-fixture?view=detail';
  const webFetchRequests: { authorization: boolean; cookie: boolean }[] = [];
  const messagePath = '/chat-message-link?from=chat&mode=test';
  const previewAddress = Object.values(networkInterfaces()).flat().find(entry =>
    entry?.family === 'IPv4' && !entry.internal && /^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(entry.address))?.address;
  let previewRequests = 0;
  const preview = createServer((_req, res) => {
    previewRequests++;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end('<title>Embedded report fixture</title><main>A real embedded page</main>');
  });
  let previewOrigin: string | undefined;
  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === webFetchPath) {
      webFetchRequests.push({ authorization: req.headers.authorization !== undefined, cookie: req.headers.cookie !== undefined });
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end('<title>Desktop fixture</title><p>' + fetchedPageText + '</p>');
      return;
    }
    if (req.method === 'GET' && req.url === messagePath) {
      messageLinkRequests++;
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end('<title>Linked page from chat</title><p>Browser link test</p>');
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(404).end();
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    function messageText(content: unknown): string {
      return typeof content === 'string' ? content :
        Array.isArray(content) ? content.find(part => part.type === 'text')?.text ?? '' : '';
    }
    const titleInput = sessionTitleRequestContent(body.messages);
    if (titleInput !== undefined) {
      const [{ text }] = JSON.parse(titleInput) as [{ text: string }];
      titleRequests.push(text);
      assert.equal(body.tools?.length ?? 0, 0);
      if (text === titleScenarios.failed) {
        res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'Title model refused' } }));
        return;
      }
      if (text === titleScenarios.delayed) await delayedTitle.wait;
      if (text === titleScenarios.superseded) await supersededTitle.wait;
      const title = text === titleScenarios.delayed ? titleScenarios.generated : text === titleScenarios.superseded
        ? '迟到的标题' : text.trim().replace(/\s+/g, ' ').slice(0, 60);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const [delta, finish_reason] of [[{ role: 'assistant', content: title }, null], [{}, 'stop']]) {
        res.write('data: ' + JSON.stringify({ id: 'title-' + titleRequests.length, object: 'chat.completion.chunk', model: body.model,
          choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
      }
      res.end('data: [DONE]\n\n');
      return;
    }
    const advertised = (body.tools ?? []) as { type: string; function: {
      name: string;
      description?: string;
      parameters?: { type?: string; properties?: Record<string, { type?: string }>; required?: string[] };
    } }[];
    tools = advertised.map(item => item.function.name);
    const scheduledBrowserPrompt = /^reminder_prompt_json: ("browser-test .*")$/mu;
    const last = body.messages.findLast((message: { role: string; content: unknown }) => {
      if (message.role === 'tool') return true;
      const text = messageText(message.content);
      return message.role === 'user' && (scheduledBrowserPrompt.test(text) ||
        !/^(?:<system-reminder>|\[SCHEDULE CHANGE\])/u.test(text));
    }) ?? body.messages.at(-1);
    const userText = messageText(last.content);
    if (userText === '验证模型专属参数') modelOptionsRequest = {
      maxTokens: body.max_completion_tokens ?? body.max_tokens, topP: body.top_p,
    };
    const scheduledBrowserInput = scheduledBrowserPrompt.exec(userText)?.[1];
    const browserPrompt = scheduledBrowserInput ? JSON.parse(scheduledBrowserInput) as string : userText;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const id = String(++requests);
    const promptTokens = last.role === 'tool' ? 17 : 11;
    const emit = (delta: object, finish_reason: string | null = null) => {
      res.write('data: ' + JSON.stringify({
        id, object: 'chat.completion.chunk', model: body.model, created: Math.floor(Date.now() / 1000),
        choices: [{ index: 0, delta, finish_reason }],
        ...(finish_reason && { usage: {
          prompt_tokens: promptTokens, completion_tokens: 5, total_tokens: promptTokens + 5, prompt_tokens_details: { cached_tokens: 4 },
        } }),
      }) + '\n\n');
    };
    emit({ role: 'assistant' });
    const tool = (name: string, args: unknown) => {
      // Workspace refusal tests deliberately attempt tools absent from the request.
      if (name === 'browser' || name === 'cua' || name === 'web_fetch') {
        const schema = advertised.find(item => item.type === 'function' && item.function.name === name)?.function.parameters;
        assert.equal(schema?.type, 'object', 'Expected advertised tool schema for ' + name);
        if (name === 'browser') {
          assert.equal(schema.properties?.action?.type, 'string');
          assert.ok(schema.required?.includes('action'));
        }
        if (name === 'web_fetch') assert.ok(schema.required?.includes('url'));
      }
      emit({ tool_calls: [{ index: 0, id: 'call_' + id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
      emit({}, 'tool_calls');
    };
    const content = JSON.stringify(last.content);
    const file = last.role === 'user' && fileCases.find(test => content.includes(test.prompt));
    if (last.role === 'user' && userText.startsWith('网页内嵌验收')) {
      const tag = (title: string, url: string) => `[embed url="${url}" title="${title}" height="200" /]`;
      const url = previewOrigin ?? messageLink;
      const index = userText.includes('第二张') ? '第二张' : '第一张';
      emit({ content: [
        tag('回环页面', messageLink),
        '`' + tag('代码示例', url) + '`',
        tag(index + '验收报告', url + '?report=' + encodeURIComponent(index)),
      ].join('\n\n') });
      emit({}, 'stop');
    } else if (last.role === 'user' && content.includes('修改当前采购图')) {
      // Let the renderer bind the canvas to this run before the fixture emits a complete tool call.
      await win.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
      canvasCall = 'call_' + id;
      tool('read_diagram', {});
    } else if (last.role === 'tool' && last.tool_call_id === canvasCall) {
      const change = reviseDiagram(last.content);
      if (change) {
        fileCall = 'call_' + id;
        tool('update_diagram', change);
      } else {
        emit({ content: '未读取图表' });
        emit({}, 'stop');
      }
    } else if (last.role === 'user' && content.includes('验证密集的流式回复')) {
      emit({ content: burstFragment.trimStart() });
      for (let index = 1; index < burstFragments; index++) emit({ content: burstFragment });
      await burst.wait;
      emit({}, 'stop');
    } else if (last.role === 'user' && content.includes('check-role')) {
      const system = JSON.stringify(body.messages[0]);
      emit({ content: ['Editor', 'Reviewer'].filter(role => system.includes('test-role-' + role)).join('+') || 'none' });
      emit({}, 'stop');
    } else if (last.role === 'user' && browserPrompt.startsWith('browser-test ')) {
      const action = JSON.parse(browserPrompt.slice('browser-test '.length));
      if (action.thenSnapshot === true) firstNavigationCall = 'call_' + id;
      else fileCall = 'call_' + id;
      tool(action.name, action.args);
    } else if (last.role === 'user' && userText.startsWith('assistant-media-present ')) {
      const batches = JSON.parse(userText.slice('assistant-media-present '.length)) as { path: string }[][];
      const calls = batches.map((files, index) => ({ index, id: 'present_' + id + '_' + index, type: 'function',
        function: { name: 'present', arguments: JSON.stringify({ files }) },
      }));
      fileCall = calls.at(-1)!.id;
      emit({ tool_calls: calls });
      emit({}, 'tool_calls');
    } else if (last.role === 'tool' && last.tool_call_id === firstNavigationCall) {
      firstNavigationCall = '';
      fileCall = 'call_' + id;
      tool('browser', { action: 'snapshot' });
    } else if (last.role === 'user' && content.includes('精确替换文本')) {
      fileCall = 'call_' + id;
      tool('edit', editArgs);
    } else if (last.role === 'user' && content.includes('输出测试标识')) {
      fileCall = 'call_' + id;
      tool(shellTool, content.includes('请求提权') ? { ...shellArgs, ...testEscalation } : shellArgs);
    } else if (last.role === 'user' && content.includes('验证摘要中的子任务')) {
      assert.ok(tools.includes('subagent'));
      fileCall = 'call_' + id;
      tool('subagent', { description: '核对交付件', prompt: '执行验收子任务' });
    } else if (messageText(body.messages.findLast((message: { role: string }) => message.role === 'user')?.content)
        .includes('Background subagent')) {
      emit({ content: '主会话已收到子智能体结果' });
      emit({}, 'stop');
    } else if (last.role === 'user' && userText === '补充核对原记录') {
      assert.deepEqual(tools.filter(name => name !== 'read_image').toSorted(), ['glob', 'grep', 'read']);
      assert.match(JSON.stringify(body.messages), /执行验收子任务/u);
      emit({ reasoning_content: '正在复查原记录' });
      await childFollowup.wait;
      emit({ content: '**已补充核对**' });
      emit({}, 'stop');
    } else if (last.role === 'user' && userText === '测试停止子智能体') {
      emit({ reasoning_content: '等待停止子智能体' });
      // Abort the open response through the actual sidebar Stop control.
      return;
    } else if (last.role === 'user' && content.includes('执行验收子任务')) {
      assert.deepEqual(tools.filter(name => name !== 'read_image').toSorted(), ['glob', 'grep', 'read']);
      await childTool.wait;
      childRead = 'call_' + id;
      tool('read', { file_path: source.path });
    } else if (last.role === 'tool' && last.tool_call_id === childRead) {
      assert.ok(content.includes('备货数量为四件'));
      emit({ reasoning_content: '子任务核实了文件内容。' });
      await child.wait;
      emit({ content: '**核对完毕**' });
      emit({}, 'stop');
    } else if (last.role === 'user' && content.includes('验证摘要图标上限')) {
      assert.ok(tools.includes('subagent'));
      const calls = ['检查清单', '检查说明', '故意失败'].map((description, index) => ({ index, id: `child_${id}_${index}`,
        type: 'function', function: { name: 'subagent', arguments: JSON.stringify({ description, prompt: `验收更多子任务 ${description}` }) },
      }));
      fileCall = calls.at(-1)!.id;
      emit({ tool_calls: calls });
      emit({}, 'tool_calls');
    } else if (last.role === 'user' && content.includes('验收更多子任务')) {
      if (content.includes('故意失败')) emit({}, 'length');
      else {
        emit({ content: '附加核对完毕' });
        emit({}, 'stop');
      }
    } else if (last.role === 'user' && content.includes('验证官方任务清单')) {
      assert.ok(tools.includes('todo_write'));
      fileCall = 'call_' + id;
      tool('todo_write', { todos: [{ content: '核对插件布局', status: 'completed' }, { content: '运行验收', status: 'in_progress' }] });
    } else if (last.role === 'user' && content.includes('调用外部服务')) {
      fileCall = 'call_' + id;
      tool('mcp_local_echo', { arguments: { word: 'sample' } });
    } else if (last.role === 'user' && content.includes('MCP timeout test')) {
      fileCall = 'call_' + id;
      tool('mcp_local_echo', { arguments: { word: 'timeout' } });
    } else if (last.role === 'user' && content.includes('Parallel tool test')) {
      const calls = Array.from({ length: 3 }, (_, index) => ({
        index, id: 'parallel_' + id + '_' + index, type: 'function',
        function: { name: 'local_sample', arguments: JSON.stringify({ parallel: true }) },
      }));
      fileCall = calls.at(-1)!.id;
      emit({ tool_calls: calls });
      emit({}, 'tool_calls');
    } else if (last.role === 'user' && content.includes('验证已装插件')) {
      fileCall = 'call_' + id;
      tool('local_sample', {});
    } else if (last.role === 'user' && content.includes('验证技能')) {
      fileCall = 'call_' + id;
      tool('skill', { name: 'invoice' });
    } else if (last.role === 'user' && content.includes('验证本机技能')) {
      const listing = body.messages.map((message: { content: unknown }) => JSON.stringify(message.content))
        .find((message: string) => message.includes('<available_skills>')) ?? '';
      assert.ok(listing.includes(filesystemSkill.name) && listing.includes(filesystemSkill.description));
      assert.ok(!listing.includes(filesystemSkill.body));
      fileCall = 'call_' + id;
      tool('skill', { name: filesystemSkill.name });
    } else if (file) {
      if (file.name === 'write') {
        const schema = advertised.find(item => item.type === 'function' && item.function.name === file.name)?.function.parameters;
        assert.equal(schema?.type, 'object');
        assert.deepEqual(schema.required?.toSorted(), ['content', 'file_path']);
        assert.equal(schema.properties?.file_path?.type, 'string');
        assert.equal(schema.properties?.content?.type, 'string');
      }
      fileCall = 'call_' + id;
      fileResult = '';
      tool(file.name, file.name === 'write' ? { ...file.args, ...testEscalation } : file.args);
    } else if (last.role === 'tool' && last.tool_call_id === fileCall) {
      fileResult = content;
      emit({ content: '已收到工具结果' });
      emit({}, 'stop');
    } else if (last.role === 'user' && content.includes('再次询问后停止')) {
      preferenceCall = 'call_' + id;
      tool('ask_user_question', { questions: [{
        id: 'sections', header: '报告内容', question: '需要哪些章节？', multi_select: true,
        options: [{ label: '进度', description: '显示本周变化' }, { label: '风险' }],
      }] });
    } else if (last.role === 'tool' && last.tool_call_id === preferenceCall) {
      preferenceCall = '';
      tool('ask_user_question', { questions: [{ id: 'reason', question: '还有其他需求吗？' }] });
    } else if (last.role === 'user' && content.includes('询问')) {
      emit({ reasoning_content: '先核对' });
      await first.wait;
      emit({ reasoning_content: '报告格式。\n\n' + thoughtChecklist });
      await second.wait;
      emit({ content: '我来确认你的偏好。' });
      const args = JSON.stringify({ questions: [{ id: 'format', question: '你想看哪种报告？',
        options: [{ label: '摘要' }, { label: '全文' }] }, { id: 'note', question: '还有补充说明吗？' }] });
      emit({ tool_calls: [{ index: 0, id: 'call_' + id, type: 'function',
        function: { name: 'ask_user_question', arguments: args.slice(0, 12) } }] });
      await preparing.wait;
      emit({ tool_calls: [{ index: 0, function: { arguments: args.slice(12) } }] });
      emit({}, 'tool_calls');
    } else if (last.role === 'tool' && content.includes('摘要')) {
      // Some local models put the visible reasoning in a leading tag split across chunks.
      for (const part of ['<thi', 'nk>按所选格式整理。', '</thi', 'nk>已选择']) emit({ content: part });
      await answering.wait;
      emit({ content: '摘要\n</think>\n\n已选择摘要' });
      emit({}, 'stop');
    } else if (last.role === 'user' && content.includes('拒绝排队附件测试')) {
      emit({ content: '等待附件排队' });
      await badFollowup.wait;
      emit({}, 'stop');
    } else if (last.role === 'user' && content.includes('排队测试')) {
      emit({ content: '排队响应中' });
      if (content.includes('中断')) return;
      await followup.wait;
      emit({}, 'stop');
    } else if (last.role === 'user' && content.includes('验证后续轮')) {
      emit({ content: content.includes('排队附件正文')
        ? '定位的专属文本 [项目文件](项目记录.txt) [上级文件](../outside.txt) ' +
          '[浏览文档](浏览.html) 网页已打开：**' + messageLink +
          '**（标题：Example Domain），[带凭据地址](http://name:key@example.invalid/)'
        : '缺少排队附件' });
      emit({}, 'stop');
    } else if (last.role === 'user' && content.includes('测试进行中引导')) {
      emit({ content: '等待本轮引导' });
      if (content.includes('随后停止')) return;
      await guidance.wait;
      emit({}, 'stop');
    } else if (last.role === 'user' && content.includes('改成只列三项')) {
      emit({ content: '已采纳同轮引导' });
      await guided.wait;
      emit({ content: content.includes('本机引导附件') ? '及附件' : '但缺少附件' });
      emit({}, 'stop');
    } else if (last.role === 'user' && content.includes('核对顺序')) {
      // The compatible adapter can reuse one block index for nonadjacent deltas.
      emit({ reasoning_content: '检查数量。', reasoning_opaque: 'test-opaque-field' });
      emit({ content: '共两件。' });
      emit({ reasoning_content: '检查单价。' });
      emit({ content: '每件五元。' });
      if (content.includes('中断')) {
        emit({ tool_calls: [{ index: 0, id: 'call_' + id, type: 'function',
          function: { name: 'ask_user_question', arguments: '{"questions":' } }] });
        // Keep the uncommitted proposal open until the actual Stop button aborts it.
        return;
      }
      await interleaved.wait;
      emit({}, 'stop');
    } else if (last.role === 'user' && content.includes('标签')) {
      emit({ content: '示例标签 <think>示例内容</think>。' });
      emit({}, 'stop');
    } else if (last.role === 'user' && content.includes('手动运行测试')) {
      await manualSchedule.wait;
      emit({ content: '**手动调度**已处理。' });
      emit({}, 'stop');
    } else if (last.role === 'user' && content.includes('画图')) {
      tool('create_diagram', { title: '采购', xml });
    } else {
      emit({ content: last.role === 'tool' ? '图表已创建' : report });
      emit({}, 'stop');
    }
    res.end('data: [DONE]\n\n');
  });
  const address = await listenOnFetchPort(server, '/__fixture_ready');
  const origin = 'http://127.0.0.1:' + address.port;
  messageLink = origin + messagePath;
  if (previewAddress) {
    preview.listen(0, previewAddress);
    await once(preview, 'listening');
    const previewSocket = preview.address();
    assert.ok(previewSocket && typeof previewSocket !== 'string');
    previewOrigin = 'http://' + previewAddress + ':' + previewSocket.port + '/report';
  }
  return {
    url: origin + '/v1', first, second, preparing, answering, interleaved, manualSchedule, followup, badFollowup, guidance, guided, burst,
    childTool, child, childFollowup, messageLink,
    titleRequests, releaseDelayedTitle: delayedTitle.resume, releaseSupersededTitle: supersededTitle.resume,
    webFetchUrl: origin + webFetchPath, webFetchRequests,
    get messageLinkRequests() { return messageLinkRequests; },
    previewOrigin,
    get previewRequests() { return previewRequests; },
    get requests() { return requests; },
    get tools() { return tools; },
    get fileResult() { return fileResult; },
    get modelOptionsRequest() { return modelOptionsRequest; },
    close() {
      delayedTitle.resume();
      supersededTitle.resume();
      for (const step of [first, second, preparing, answering, interleaved, manualSchedule, followup, badFollowup,
        guidance, guided, burst, childTool, child, childFollowup]) step.resume();
      server.close();
      server.closeAllConnections();
      preview.close();
      preview.closeAllConnections();
    },
  };
}

export async function verifyDesktop(win: BrowserWindow, capture: (name: string) => Promise<void>, directory: string,
  live: boolean, restart: () => Promise<void>) {
  const model = live ? undefined : await provider(win);
  const { harness, logs } = dataPaths(directory);
  const profiles = resolve(harness, 'profiles');
  const openDirectory = dialog.showOpenDialog;
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [resolve(directory, 'workspace')] });
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: resolve(directory, 'conversation.md') });
  const run = <T = void>(code: string): Promise<T> => win.webContents.executeJavaScript(`
    (async () => {
      const q = s => document.querySelector(s);
      const root = q('[data-chat]');
      const chat = selector => root?.querySelector(selector);
      const input = (selector, text) => {
        const field = q(selector);
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, text);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      };
      return (${code});
    })()
  `);
  const state = () => run<Snapshot>('window.harness.state()');
  async function check(step: string, expression: string, timeout = 15000) {
    const deadline = Date.now() + timeout;
    do {
      if (await run<boolean>('Boolean(' + expression + ')')) return;
      await delay(100);
    } while (Date.now() < deadline);
    throw new Error('Timeout during ' + step);
  }
  const click = (selector: string) => check('click ' + selector, `(() => {
    const target = q(${JSON.stringify(selector)});
    if (!target) return false;
    target.click();
    return true;
  })()`);
  async function openBuiltinPlugins() {
    await click('#nav-plugins');
    const groupToggle = '.plugin-hub-group-header button[aria-expanded=false]';
    await check('system extensions start collapsed', `
      q('${groupToggle}')?.checkVisibility() && q('[data-plugin-id=web-search]')?.checkVisibility() === false`);
    await click(groupToggle);
  }
  async function verifyBuiltinGroup(tab: 'skill' | 'mcp', id: string, search: string) {
    const toggle = '.plugin-hub-group-header button[aria-expanded=false]';
    const cardVisible = `q('[data-plugin-id=${id}]')?.checkVisibility()`;
    const collapsed = `q('${toggle}')?.checkVisibility() && ${cardVisible} === false`;
    await click('#plugin-tab-' + tab);
    await check(tab + ' built-ins start collapsed', collapsed);
    await run(`input('#plugin-hub-search', ${JSON.stringify(search)})`);
    await check(tab + ' search reveals matching built-ins', cardVisible);
    await run("input('#plugin-hub-search', '')");
    await check(tab + ' returns to the collapsed state after search', collapsed);
    await click(toggle);
    await check(tab + ' built-ins can be expanded', cardVisible);
  }
  async function verifyNativePluginCatalog() {
    const drawio = '[data-plugin-id=drawio]';
    const toggle = drawio + ' [role=switch]:enabled';
    await openBuiltinPlugins();
    await check('native Loader made the active subagent visible for the default workspace',
      "q('[data-plugin-id=subagent][data-registered=true]')?.checkVisibility()");
    await check('Draw.io extension uses the common card with its app icon', `
      q('${drawio} [data-app-icon=drawio]')?.checkVisibility() && !q('${drawio} [role=note]')
    `);
    await verifyBuiltinGroup('mcp', 'drawio', 'Draw.io');
    await check('MCP lists user installations before built-in Draw.io', `
      [...document.querySelectorAll('.plugin-hub-body .plugin-hub-group h2 strong')].map(heading => heading.textContent)
        .join('|') === '用户安装|系统内置' && q('${toggle}[aria-checked=true]')?.checkVisibility() &&
        q('${drawio} [data-app-icon=drawio]')?.checkVisibility() && !q('${drawio} [role=note]')`);
    await check('built-in MCP can be tested on its own and in the batch', `
      q('${drawio} .probe-mcp:enabled') && q('#test-all-mcp:enabled')`);
    await click(drawio + ' .probe-mcp');
    await check('Draw.io MCP responds with a separate test result and real tools', `
      q('${drawio} .probe-mcp[data-probe=ok]') &&
      q('.mcp-probe-detail[open] [data-probe-field=latency]')?.textContent.match(/[0-9]+/) &&
      q('.mcp-probe-detail[open] .mcp-probe-tools')?.textContent.includes('create_diagram')
    `);
    await click('.mcp-probe-detail [data-probe-entry=resource] .mcp-probe-resource-toggle');
    await check('the built-in Draw.io resource displays its complete editor as source text', `
      (() => {
        const preview = q('.mcp-probe-detail [data-probe-metadata=resource-content] pre');
        const source = preview && JSON.parse(preview.textContent)[0];
        return typeof source === 'string' && source.length > 300000 &&
          source.toLowerCase().includes('<!doctype html') && !preview.querySelector('iframe, script');
      })()
    `);
    await click('.mcp-probe-detail header > button');
    await click('#test-all-mcp');
    await check('built-in-only batch completes with a successful Draw.io test', `
      q('.mcp-bulk-probe[open] [role=status]')?.textContent.trim() === '已测试 1/1 个 MCP' &&
      q('.mcp-bulk-probe li .mcp-test-status[data-result=ok]')?.closest('li')?.querySelector('strong')?.textContent === 'Draw.io'`);
    await click('.mcp-bulk-probe header button');
    await click(toggle);
    await check('native disable survives reload and keeps the Draw.io card visible', `q('${toggle}[aria-checked=false]')?.checkVisibility() &&
      q('${drawio} .probe-mcp:disabled') && q('#test-all-mcp:disabled') &&
      !(await window.harness.state()).registeredTools?.includes('create_diagram')`, 60_000);
    await click(toggle);
    await check('the same native entry restores Draw.io with the original registration', `q('${toggle}[aria-checked=true]')?.checkVisibility() &&
      (await window.harness.state()).registeredTools?.includes('update_diagram')`, 60_000);
    await click('#nav-home');
    await check('chat remains ready after native plugin changes', "q('#prompt:enabled')");
  }
  async function checkQuestionWindow(width: number) {
    await check('centered nonmodal question window (' + width + 'rem)', `(() => {
      const form = q('#pending-question[role=dialog]:not([aria-modal=true])');
      if (!form?.checkVisibility()) return false;
      const rect = form.closest('[data-question-window]').getBoundingClientRect();
      const plugins = q('#nav-plugins').getBoundingClientRect();
      const target = document.elementFromPoint(plugins.left + plugins.width / 2, plugins.top + plugins.height / 2);
      return target?.closest('#nav-plugins') && Math.abs(rect.left + rect.right - innerWidth) < 3 &&
        Math.abs(rect.top + rect.bottom - innerHeight) < 3 && rect.height <= innerHeight * 0.8 + 1 &&
        Math.abs(rect.width - ${width} * parseFloat(getComputedStyle(document.documentElement).fontSize)) < 2 &&
        q('#pending-question .question-close') && q('#pending-question .question-cancel');
    })()`);
  }
  async function dragQuestionWindow() {
    const { x, y } = await run<{ x: number; y: number }>(`(() => {
      const header = q('[data-question-drag-handle]').getBoundingClientRect();
      return { x: header.left + header.width / 2, y: header.top + header.height / 2 };
    })()`);
    // The test window is hidden. Use Chromium input so the header gets real pointer capture.
    const input = win.webContents.debugger;
    input.attach('1.3');
    try {
      await input.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, x, y });
      await input.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', button: 'left', buttons: 1, x: 1, y: 1 });
      await input.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', buttons: 0, x: 1, y: 1 });
    } finally {
      input.detach();
    }
    await check('dragged question stays within the viewport', `(() => {
      const { left, top } = q('[data-question-window]').getBoundingClientRect();
      return left >= 7 && left <= 20 && top >= 7 && top <= 20;
    })()`);
  }
  const expanded = `[...root.querySelectorAll('details[open] > .process-disclosure-content')].every(el =>
    el.getBoundingClientRect().height > 0 && getComputedStyle(el).opacity === '1' && !el.getAnimations().length)`;
  async function openProcess() {
    await check('completed disclosure', "chat('.completed-process > summary')");
    await run("chat('.completed-process:not([open]) > summary')?.click()");
    await check('process groups', "chat('.completed-process[open] [data-process-summary-key]')");
    const groups = "root.querySelectorAll('.completed-process[open] .process-summary-group')";
    await check('two thought groups', groups + '.length === 2');
    for (const [index, text] of ['先核对报告格式。', '按所选格式整理。'].entries()) {
      const group = groups + '[' + index + ']';
      await run(`${group}.querySelector('[data-process-summary-key][aria-expanded=false]')?.click()`);
      await check('thought ' + index, `${group}.open && ${expanded} &&
        ${group}.querySelector('[data-thinking-body]')?.textContent.trim().startsWith('${text}')`);
      if (index === 0) await check('long history uses the same collapsed reading control',
        `${group}.querySelector('.chat-thinking-toggle[aria-expanded=false]') && ${group}.querySelector('[data-thinking-body] strong')?.textContent === '核对清单'`);
    }
    await check('one restored tool', "chat('details[data-tool-identity]')");
    await check('visible process', `chat('.completed-process[open] .process-summary-group[open] [data-thinking-body]')
      ?.checkVisibility({ opacityProperty: true })`);
    await capture('desktop-process.png');
    await run("chat('details[data-tool-identity]:not([open]) summary')?.click()");
    await check('question result', `${expanded} &&
      chat('details[data-tool-identity][open] .process-summary__tool-result pre')?.textContent?.includes('摘要')`);
    assert.equal(await run("root.querySelectorAll('details[data-tool-identity]').length"), 1);
    assert.equal(await run("root.textContent.includes('<think>')"), false);
  }
  async function send(text: string) {
    await check('composer', "q('#prompt:enabled')");
    await run(`input('#prompt', ${JSON.stringify(text)})`);
    await check('submit', "q('#send button:enabled')");
    await click('#send button');
  }
  async function reply(turn: number) {
    await check('render answer ' + turn, `
      q('#prompt:enabled') && root && root.querySelectorAll('.chat-group--user').length === ${turn} &&
      [...root.querySelectorAll('.chat-group--user')].at(-1).compareDocumentPosition(
        [...root.querySelectorAll('.chat-group--assistant .chat-bubble__text')].at(-1) ?? root
      ) & Node.DOCUMENT_POSITION_FOLLOWING &&
      (await window.harness.state()).outcome === 'completed'
    `, live ? 135000 : 16000);
    const history = (await state()).messages;
    const last = history.at(-1);
    assert.ok(last?.role === 'assistant' && last.text.trim());
    return last.text;
  }

  const builtinSettings = '.builtin-plugin-settings[open]';
  const builtinGear = (id: string) => `[data-plugin-id=${id}] .plugin-configure`;
  async function openBuiltinSettings(id: string) {
    const gear = builtinGear(id);
    await check(id + ' card configuration button is available', `q('${gear}:enabled')?.checkVisibility()`);
    await run(`q('${gear}').focus()`);
    await click(gear);
    await check(id + ' configuration opens within the plugins view',
      `q('${builtinSettings}')?.checkVisibility() && !q('#model-settings[open]')`);
  }
  async function closeBuiltinSettings(id: string) {
    await click(builtinSettings + ' header button:enabled');
    await check(id + ' configuration returns focus to its gear in the plugins view',
      `!q('${builtinSettings}') && document.activeElement === q('${builtinGear(id)}')`);
  }

  async function verifyWebSettings() {
    const card = '[data-plugin-id=web-search]';
    const opener = card + ' .plugin-hub-card-opener';
    await run(`q('${opener}').focus()`);
    await click(opener);
    await check('web card opens its details', `q('.plugin-hub-detail[open] h2')?.textContent === '网页搜索与获取' && !q('${builtinSettings}')`);
    await click('.plugin-hub-detail[open] header button');
    await check('closing web details returns focus to the card', `document.activeElement === q('${opener}')`);
    await openBuiltinSettings('web-search');
    await check('web configuration opens separate tool provider fields', `
      q('${builtinSettings} #web-search-provider') === document.activeElement &&
      q('${builtinSettings} #web-fetch-provider')?.checkVisibility()`);
    await verifyWebSearchSettings({
      run, click, check, directory,
      async verifyMasterSwitch(configured) {
        const toggle = card + ' [role=switch]';
        await closeBuiltinSettings('web-search');
        await click(toggle + '[aria-checked=true]:enabled');
        await check('the web switch disables both tools', `
          q('${toggle}[aria-checked=false]:enabled')?.checkVisibility() &&
          (await window.harness.webSearchSettings()).enabled === false &&
          (await window.harness.state()).registeredTools?.includes('ask_user_question') &&
          !(await window.harness.state()).registeredTools?.some(tool => tool === 'web_search' || tool === 'web_fetch')`, 60_000);
        const disabled = await loadWebSearchSettings(dataPaths(directory).settings);
        assert.deepEqual(disabled.current(), { ...configured, enabled: false });
        assert.deepEqual(disabled.launch(), {});
        await click(toggle + '[aria-checked=false]:enabled');
        await check('the web switch restores both configured tools', `await (async () => {
          const { registeredTools } = await window.harness.state();
          return q('${toggle}[aria-checked=true]:enabled')?.checkVisibility() &&
            (await window.harness.webSearchSettings()).enabled === true &&
            ['web_search', 'web_fetch'].every(tool => registeredTools?.includes(tool));
        })()`, 60_000);
        await openBuiltinSettings('web-search');
      },
    });
    await closeBuiltinSettings('web-search');
  }

  async function verifyBuiltinConfigurationCards() {
    const entries = [
      ['subagent', '子智能体'], ['web-search', '网页搜索与获取'], ['agent-loop', 'Agent 循环'], ['terminal', '终端'],
      ['computer', '自动电脑操作'],
    ];
    await check('configurable and ordinary plugins share the system built-in group', `(() => {
      const groups = [...document.querySelectorAll('.plugin-hub-group')];
      const headings = groups.filter(group => group.querySelector('h2 strong')?.textContent === '系统内置');
      const group = headings[0];
      if (headings.length !== 1 || !group || groups.some(section => section.querySelector('h2 strong')?.textContent === '内置插件配置')) return false;
      const cards = [...group.querySelectorAll('[data-plugin-id]')];
      const drawio = group.querySelector('[data-plugin-id=drawio]');
      return group.querySelector('.plugin-hub-count')?.textContent === String(cards.length) &&
        drawio?.checkVisibility() && !drawio.querySelector('.plugin-configure') &&
        ${JSON.stringify(entries)}.every(([id, title], index) => {
          const card = cards[index];
          const gear = card?.querySelector('.plugin-configure');
          return card?.dataset.pluginId === id && card.querySelector('h3')?.textContent === title &&
            (id === 'computer' ? !gear : gear?.getAttribute('aria-label') === '配置 · ' + title && gear.checkVisibility()) &&
            card.querySelector('.plugin-hub-state:not(.plugin-configure)')?.checkVisibility() &&
            (!['subagent', 'agent-loop', 'terminal'].includes(id) || card.querySelector('.plugin-hub-state[role=img]')) &&
            card.checkVisibility() && document.querySelectorAll('[data-plugin-id=' + id + ']').length === 1;
        }) && !!group.querySelector('[data-plugin-id=web-search] [role=switch]:enabled[aria-checked=true]') &&
          ${process.platform === 'win32' ? "!!group.querySelector('[data-plugin-id=computer] [role=switch]:enabled[aria-checked=false]')" : 'true'};
    })()`);
  }

  const pluginRuntimeFields = [
    ['subagent', ['max-active-subagents', 'subagent-max-depth', 'subagent-model']],
    ['agent-loop', ['max-parallel-tools']],
    ['terminal', ['workspace-command-timeout', 'workspace-command-output']],
  ] as const;
  const globalRuntimeFields = ['stream-idle-timeout', 'max-output-tokens', 'mcp-tool-timeout', 'runtime-default-preset'];
  const onlyGlobalRuntimeFields = `${JSON.stringify(globalRuntimeFields)}.every(id => q('#' + id)?.checkVisibility()) &&
    !q('${pluginRuntimeFields.flatMap(([, fields]) => fields.map(field => '#' + field)).join(', ')}') &&
    !q('#settings-web-search')`;
  async function verifyBuiltinRuntimeSettings() {
    const allFields = [...globalRuntimeFields, ...pluginRuntimeFields.flatMap<string>(([, fields]) => fields)];
    for (const [id, fields] of pluginRuntimeFields) {
      await openBuiltinSettings(id);
      await check(id + ' configuration shows its own fields and focuses the first one', `(() => {
        const dialog = q('${builtinSettings}');
        const fields = ${JSON.stringify(fields)};
        return document.activeElement === dialog?.querySelector('#' + fields[0] + ':enabled') &&
          ${JSON.stringify(allFields)}.every(field => fields.includes(field) ===
            Boolean(dialog?.querySelector('#' + field)?.checkVisibility()));
      })()`);
      await closeBuiltinSettings(id);
    }
  }

  async function verifyBuiltinRuntimeSaving() {
    const current = () => run<RuntimeSettings>('window.harness.runtimeSettings()');
    const before = await current();
    const value = before.maxParallelToolCalls === 2 ? 3 : 2;
    const field = builtinSettings + ' #max-parallel-tools';
    const save = builtinSettings + ' #save-runtime-settings';
    await openBuiltinSettings('agent-loop');
    await check('agent loop configuration reads the saved limit',
      `q('${field}:enabled')?.value === '${before.maxParallelToolCalls}'`);
    await run(`input('${field}', '0')`);
    await click(save);
    await check('agent loop retains invalid input for correction', `q('${field}:invalid')?.checkVisibility()`);
    assert.deepEqual(await current(), before);
    const timeout = before.mcpToolTimeoutSeconds + 1;
    await run(`window.harness.runtimeSettings({ mcpToolTimeoutSeconds: ${timeout} })`);
    await check('agent loop accepts input after an independent settings change', `q('${field}:enabled')?.checkVisibility()`);
    await run(`input('${field}', '${value}')`);
    await click(save + ':enabled');
    await check('saving agent loop updates the native runtime limit',
      `q('${save}:disabled') && (await window.harness.runtimeSettings()).maxParallelToolCalls === ${value}`, 60_000);
    assert.deepEqual(await current(), { ...before, mcpToolTimeoutSeconds: timeout, maxParallelToolCalls: value });
    await closeBuiltinSettings('agent-loop');
    await openBuiltinSettings('agent-loop');
    await check('reopening agent loop configuration shows the saved limit', `q('${field}:enabled')?.value === '${value}'`);
    await closeBuiltinSettings('agent-loop');
  }

  const computerCardSwitch = '[data-plugin-id=computer] [role=switch]:enabled';
  const computerGlobalSwitch = '#model-settings[open] #computer-enabled:enabled';
  async function openGlobalComputerSettings() {
    await click('#nav-settings');
    await check('the application settings include computer control', "q('#settings-computer:enabled')?.checkVisibility()");
    await click('#settings-computer');
  }

  async function enableComputerFromCard() {
    await check('computer control is off on the plugins page',
      `q('${computerCardSwitch}[aria-checked=false]')?.checkVisibility()`);
    await click(computerCardSwitch + '[aria-checked=false]');
    await check('the card switch enables the native computer tool', `
      q('${computerCardSwitch}[aria-checked=true]')?.checkVisibility() &&
      (await window.harness.state()).registeredTools?.includes('cua')`, 60_000);
    await openGlobalComputerSettings();
    await check('application settings reflect the enabled card switch', `q('${computerGlobalSwitch}')?.checked === true`);
    await click('#close-settings');
  }

  async function disableComputerFromGlobalSettings() {
    await openGlobalComputerSettings();
    await click(computerGlobalSwitch + ':checked');
    await check('application settings disable the native computer tool', `
      q('${computerGlobalSwitch}')?.checked === false &&
      !(await window.harness.state()).registeredTools?.includes('cua')`, 60_000);
    await click('#close-settings');
  }

  async function verifyComputerDisabledOnCard() {
    await check('the card switch reflects the disabled application setting',
      `q('${computerCardSwitch}[aria-checked=false]')?.checkVisibility()`);
  }

  async function verifyDirectFetch(fixture: NonNullable<typeof model>) {
    const { webFetchUrl, webFetchRequests } = fixture;
    await check('default local fetch is available without a key', `
      (await window.harness.webSearchSettings()).fetchMode === 'direct' &&
      !(await window.harness.webSearchSettings()).hasFetchApiKey &&
      (await window.harness.state()).registeredTools?.includes('web_fetch') &&
      !(await window.harness.state()).registeredTools?.includes('web_search')`);
    await send('browser-test ' + JSON.stringify({ name: 'web_fetch', args: { url: webFetchUrl } }));
    assert.equal(await reply(1), '已收到工具结果');
    const result = (await state()).messages.findLast(row => row.toolName === 'web_fetch');
    assert.ok(result && !result.isError && result.text.includes(fetchedPageText), result?.text);
    assert.deepEqual(webFetchRequests, [{ authorization: false, cookie: false }]);
  }

  async function checkComposerLayout(step: string, withContext: boolean) {
    await check(step, `(() => {
      const controls = q('.controls');
      const row = selectors => selectors.map(selector => q(selector)?.getBoundingClientRect());
      const left = row(['.composer-leading #composer-add', '.composer-leading #composer-permission-picker']);
      const right = row([
        ...(${withContext} ? ['.composer-actions #composer-context-usage'] : []),
        '.composer-actions #composer-model-picker', '.composer-actions #send button'
      ]);
      if (!controls || [...left, ...right].some(rect => !rect?.width || !rect?.height)) return false;
      const bounds = controls.getBoundingClientRect();
      const aligned = group => group.every((rect, index) => rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1 &&
        (!index || rect.left >= group[index - 1].right - 1) && Math.abs(rect.top + rect.height / 2 - group[0].top - group[0].height / 2) < 2);
      return aligned(left) && aligned(right) && Math.abs(right.at(-1).right - bounds.right) <= 16;
    })()`);
  }

  async function checkContextPanel(withWindow = false) {
    await click('#composer-context-usage');
    await check('context details open above the ring with usage and a compact action', `(() => {
      const panel = q('.composer-context-panel[role=dialog]:popover-open');
      const trigger = q('#composer-context-usage');
      if (!panel || !trigger) return false;
      const bounds = panel.getBoundingClientRect();
      return panel.id === trigger.getAttribute('aria-controls') &&
        panel.contains(document.activeElement) &&
        panel.querySelector('dd')?.textContent === Number(trigger.dataset.contextUsed).toLocaleString('zh-CN') &&
        (${withWindow} ? panel.querySelector('.composer-context-gauge') && panel.textContent.includes('128,000')
          : !panel.querySelector('.composer-context-gauge') && panel.textContent.includes('未配置')) &&
        panel.querySelector('.composer-context-close:enabled') && panel.querySelector('#composer-context-compact:enabled') &&
        bounds.width > 0 && bounds.left >= 0 && bounds.right <= innerWidth &&
        Math.abs(bounds.bottom - trigger.getBoundingClientRect().top + 8) < 1;
    })()`);
  }

  async function verifyContextCompaction() {
    await click('#new-session:enabled');
    await check('new conversation does not show the context ring', "q('#prompt:enabled') && !root && !q('#composer-context-usage')");
    await send('Review the current version of the draft. '.repeat(100).trim());
    const answer = await reply(1);
    await run("input('#prompt', '保留的后续草稿')");
    await checkContextPanel();
    await click('#composer-context-compact:enabled');
    await check('compacting from the panel keeps the draft and history', `
      !q('.composer-context-panel:popover-open') && q('#prompt:enabled')?.value === '保留的后续草稿' &&
      q('.composer-command-feedback')?.textContent === '已压缩上下文。' &&
      root.querySelectorAll('.chat-group--user').length === 1
    `);
    assert.equal((await state()).messages.at(-1)?.text, answer);
  }

  async function verifyModelContextSettings(fixture: NonNullable<typeof model>) {
    const { sessionId } = await state();
    await checkContextPanel();
    await capture('desktop-context-unconfigured.png');
    await click('.composer-context-settings');
    await check('context settings open the active model editor on its window field', `
      q('#model-settings[open]') && q('.language-model-capability-modal[open]') && document.activeElement.id === 'model-context-window' &&
      q('#model-name').value === 'controlled' && !q('.language-model-request-body[open]') && !q('#model-reasoning-effort')
    `);
    await run("input('#model-context-window', '128000')");
    await run("input('#model-max-output', '1024')");
    await click('.language-model-request-body summary');
    await run(`input('#model-request-body', '{"top_p": 0.8}')`);
    await capture('desktop-model-editor-capabilities.png');
    await click('#confirm-model-entry');
    await click('#save-model:enabled');
    await check('saving model capabilities keeps the conversation and updates the window', `
      !q('#model-settings') && q('#prompt:enabled') && q('#composer-context-usage').dataset.contextLimit === '128000' &&
      (await window.harness.state()).sessionId === ${JSON.stringify(sessionId)}
    `, 30000);
    await checkContextPanel(true);
    await capture('desktop-context-configured.png');
    await click('.composer-context-close');
    await send('验证模型专属参数');
    await reply(2);
    assert.deepEqual(fixture.modelOptionsRequest, { maxTokens: 1024, topP: 0.8 });
    const saved = await run<ModelInfo>('window.harness.modelInfo()');
    assert.deepEqual(saved.execution, {
      contextWindow: 128000, maxOutputTokens: 1024, requestBody: { top_p: 0.8 },
    });
    const imported = importLanguageModelTransfer(serializeLanguageModelTransfer(saved.providers), []);
    assert.deepEqual(imported.flatMap(row => row.models).find(row => row.model === saved.model)?.execution, saved.execution);
  }

  async function checkComposerEdges(step: string, avatars?: boolean) {
    await check(step, `(() => {
      const box = q('.thread[data-empty=false] .input-box')?.getBoundingClientRect();
      const assistant = chat('.chat-group--assistant > .chat-content')?.getBoundingClientRect();
      const user = chat('.chat-group--user > .chat-content')?.getBoundingClientRect();
      const left = chat('.chat-group--assistant > .chat-avatar');
      const right = chat('.chat-group--user > .chat-avatar');
      const visible = left?.checkVisibility() && right?.checkVisibility();
      return box && assistant && user && (${avatars === undefined} || visible === ${!!avatars}) &&
        Math.abs(box.left - assistant.left) < 1 && Math.abs(box.right - user.right) < 1 &&
        (!visible || (box.left >= left.getBoundingClientRect().right && box.right <= right.getBoundingClientRect().left));
    })()`);
  }

  async function verifyMessageWebpages() {
    if (!model) return;
    await click('#new-session');
    await check('fresh webpage test conversation', "q('#prompt:enabled') && !root");
    const webpageSwitch = '#allow-external-webpages';
    const setWebpageEmbed = async (enabled: boolean) => {
      await click('#nav-settings');
      await click('#settings-browser');
      await check('webpage preference before saving', `q('${webpageSwitch}[aria-checked=${!enabled}]:enabled')`);
      await click(webpageSwitch);
      await check('webpage preference saved', `q('${webpageSwitch}[aria-checked=${enabled}]:enabled') &&
        (await window.harness.preferences()).allowExternalEmbedUrls === ${enabled}`);
      await click('#close-settings');
    };
    const scrollReport = async (title: string) => {
      await run(`[...document.querySelectorAll('.message-webpage')].find(
        el => el.querySelector('strong')?.textContent === ${JSON.stringify(title)})?.scrollIntoView({ block: 'center' })`);
    };
    await setWebpageEmbed(false);
    await send('网页内嵌验收 第一张 [embed url="' + (model.previewOrigin ?? model.messageLink) + '" title="用户输入" /]');
    await reply(1);
    await check('new embeds are links when disabled and shortcode examples stay literal', `
      document.querySelectorAll('.message-webpage[data-webpage-state=disabled]').length === 2 &&
      q('.message-webpage button')?.textContent.includes('在浏览器中打开') && q('.chat-answer code')?.textContent.includes('代码示例')`);
    assert.equal(model.previewRequests, 0);
    const mainBrowserLinkRequests = model.messageLinkRequests;
    if (model.previewOrigin) {
      const address = model.previewOrigin;
      assert.equal(await run(`
        (async () => {
          const state = await window.harness.state();
          const user = state.messages.find(row => row.role === 'user');
          const tagOffset = user.text.indexOf('[embed');
          return await window.harness.messageWebpages.open({
            sessionId: state.sessionId, messageId: user.id, offset: tagOffset, url: ${JSON.stringify(address)}
          });
        })()
      `), 'disabled');
    }
    await capture('desktop-message-webpage-disabled.png');
    await setWebpageEmbed(true);
    await scrollReport('回环页面');
    await check('loopback webpage is rejected inline', `
      [...document.querySelectorAll('[data-webpage-state=unavailable] strong')].some(el => el.textContent === '回环页面')`);
    assert.equal(model.messageLinkRequests, mainBrowserLinkRequests);
    if (model.previewOrigin) {
      await scrollReport('第一张验收报告');
      await check('allowed HTTP page loads inline', "q('.message-webpage[data-webpage-state=ready] strong')?.textContent === '第一张验收报告'");
      const actualViews = win.contentView.children.filter((view): view is Electron.WebContentsView =>
        'webContents' in view && (view as Electron.WebContentsView).webContents.getTitle() === 'Embedded report fixture');
      assert.equal(actualViews.length, 1);
      const [actual] = actualViews;
      const visibleBy = Date.now() + 3000;
      while (!actual.getVisible() && Date.now() < visibleBy) await delay(40);
      assert.ok(actual.getVisible(), 'The native webpage view is placed inside the visible chat.');
      assert.ok(actual.getBounds().width > 0 && actual.getBounds().height > 0);
      assert.equal(await actual.webContents.executeJavaScript("typeof window.harness + ':' + document.querySelector('main').textContent"),
        'undefined:A real embedded page');
      assert.equal(await run(`
        (async () => {
          const state = await window.harness.state();
          const user = state.messages.find(row => row.role === 'user');
          return await window.harness.messageWebpages.open({
            sessionId: state.sessionId, messageId: user.id,
            offset: user.text.indexOf('[embed'), url: ${JSON.stringify(model.previewOrigin)}
          });
        })()
      `), 'unavailable');
      await capture('desktop-message-webpage-enabled.png');
      await setWebpageEmbed(false);
      await send('网页内嵌验收 第二张');
      await reply(2);
      await check('already opened page survives disabling while the new one stays a link', `
        q('[data-webpage-state=ready] strong')?.textContent === '第一张验收报告' &&
        [...document.querySelectorAll('[data-webpage-state=disabled] strong')].some(el => el.textContent === '第二张验收报告')`);
      assert.ok(!actual.webContents.isDestroyed());
      await setWebpageEmbed(true);
    }
    await click('#new-session');
    await check('leave webpage test conversation', "q('#prompt:enabled') && !root");
  }

  try {
    if (model) {
      await check('settings', "q('#model-settings[open]')");
      await check('first start opens model page', "q('#settings-model[aria-current=page]') && q('#model-url').checkVisibility()");
      await capture('desktop-settings-model.png');
      await run(`input('#model-url', ${JSON.stringify(model.url)})`);
      await click('#manual-add-model');
      await check('manual model dialog', "q('#model-name:enabled')");
      await run("input('#model-name', 'controlled')");
      await click('#confirm-model-entry');
      await check('manual model created', "!q('#model-name') && q('#test-model:enabled')");
      await click('#save-model');
    }
    await check('setup', "q('#prompt:enabled') && !q('#model-settings')", 30_000);
    if (model && process.env.TEST_MESSAGE_WEBPAGES_ONLY === '1') {
      await verifyMessageWebpages();
      return;
    }
    if (model && process.env.TEST_MODEL_SETTINGS_ONLY === '1') {
      await verifyContextCompaction();
      await verifyModelContextSettings(model);
      console.info('[DesktopVerify] Passed model editor, context settings, compaction and model request parameters');
      return;
    }
    if (model && process.env.TEST_ASSISTANT_MEDIA_ONLY === '1') {
      const { workspace } = await run<ModelInfo>('window.harness.modelInfo()');
      assert.ok(workspace);
      await verifyAssistantMedia({ run, click, check, send, reply, capture, workspace });
      await click('#new-session');
      await check('new conversation for inline browser screenshots', "q('#prompt:enabled') && !root");
      await verifyBrowserTools({ run, click, check, send, reply, capture });
      console.info('[DesktopVerify] Passed inline delivered images, audio, video and browser screenshots');
      return;
    }
    const verifyTitles = (fixture: NonNullable<typeof model>) =>
      verifySessionTitles({ run, click, check, send, reply, restart, profiles, ...fixture });
    if (model && (process.env.TEST_WEB_SEARCH_ONLY === '1' || process.env.TEST_PLUGIN_SETTINGS_ONLY === '1')) {
      await verifyDirectFetch(model);
      if (process.env.TEST_PLUGIN_SETTINGS_ONLY === '1') {
        await click('#nav-settings');
        await click('#settings-runtime');
        await check('application settings expose application runtime controls', onlyGlobalRuntimeFields);
        await click('#close-settings');
      }
      await openBuiltinPlugins();
      await verifyBuiltinConfigurationCards();
      await verifyWebSettings();
      if (process.env.TEST_PLUGIN_SETTINGS_ONLY === '1') {
        await verifyBuiltinRuntimeSettings();
        await verifyBuiltinRuntimeSaving();
        if (process.platform === 'win32') {
          await enableComputerFromCard();
          await disableComputerFromGlobalSettings();
          await verifyComputerDisabledOnCard();
          await enableComputerFromCard();
          await click(computerCardSwitch + '[aria-checked=true]');
          await check('the card switch disables the native computer tool', `
            q('${computerCardSwitch}[aria-checked=false]')?.checkVisibility() &&
            !(await window.harness.state()).registeredTools?.includes('cua')`, 60_000);
          await openGlobalComputerSettings();
          await check('application settings stay available and reflect the disabled card switch',
            `q('${computerGlobalSwitch}')?.checked === false`);
          await click('#close-settings');
        }
        await verifyBuiltinGroup('skill', 'bundled-skill-browser-automation', 'browser-automation');
        await verifyBuiltinGroup('mcp', 'drawio', 'Draw.io');
        await click('#plugin-tab-plugin');
        await verifyExtensionConfiguration({ run, click, check, send, reply, restart, directory });
      }
      console.info(process.env.TEST_PLUGIN_SETTINGS_ONLY === '1'
        ? '[DesktopVerify] Passed system built-in settings, web fetch and declared extension configuration'
        : '[DesktopVerify] Passed web settings and default anonymous local fetch in one turn');
      return;
    }
    if (model && process.env.TEST_SESSION_TITLES_ONLY === '1') {
      await verifyTitles(model);
      console.info('[DesktopVerify] Passed native titles, detached generation, failed title fallback and restart');
      await verifySchedules({ run, click, check, capture, reply, restart, profiles, releaseManualRun: model.manualSchedule.resume });
      console.info('[DesktopVerify] Passed scheduled conversation delivery, opening and restart');
      await verifyMessageHistory({ run, click, check, send, reply, restart, requestCount: () => model.requests,
        pointer: win.webContents.debugger, capture });
      console.info('[DesktopVerify] Passed message edits, branches and rewind');
      return;
    }
    if (model && process.env.TEST_MCP_APPS_ONLY === '1') {
      await verifyNativePluginCatalog();
      await verifyMcpApps({ run, click, check, send, reply, capture, directory });
      console.info('[DesktopVerify] Passed MCP Apps message, sidebar, files, runtime permission and disabled settings');
      return;
    }
    if (model && process.env.TEST_DRAWIO_ONLY === '1') {
      const controls = { run, click, check, send, reply, capture, directory };
      await send('画图');
      await reply(1);
      await verifyCreatedDrawing(controls);
      await click('#new-session');
      await check('new conversation for Draw.io permissions', "q('#prompt:enabled') && !root");
      await verifyDrawing(controls);
      const { workspace } = await run<ModelInfo>('window.harness.modelInfo()');
      assert.ok(workspace);
      writeLargeDrawingFixture(workspace);
      await showLauncher({ run, click, check });
      await click('#tool-files');
      await verifyLargeDrawingFile(controls);
      console.info('[DesktopVerify] Passed native Draw.io message app, exports, sidebar edits, approvals and large workspace file');
      return;
    }
    const startup = await state();
    const marker = randomUUID();
    mainLog.warn('LogVerify', 'First line\r\nSecond line', { authorization: marker });
    const logRecords = () => readdirSync(logs).flatMap(name => readFileSync(resolve(logs, name), 'utf8').trimEnd().split('\n'));
    const records = logRecords();
    assert.ok(records.every(line => /^\[\d{4}-\d\d-\d\dT[^\]]+\] \[(info|warn|error)\] \[\w+\]/.test(line)));
    assert.ok(records.some(line => line.includes('[Harness] Startup completed {"status":"ready",')));
    assert.ok(records.some(line => line.includes('[LogVerify] First line\\r\\nSecond line {"authorization":"[REDACTED]"}')));
    assert.ok(records.every(line => !line.includes(marker)));
    assert.equal(startup.messages.length, 0);
    assert.deepEqual(startup.sessions, []);
    assert.equal(await run("document.querySelectorAll('[data-session-id]').length"), 0);
    if (model) {
      const [profile] = readdirSync(profiles);
      const cursor = resolve(profiles, profile, 'active.json');
      const savedCursor = readFileSync(cursor, 'utf8');
      assert.equal(JSON.parse(savedCursor).sessionId, startup.sessionId);
      const corruptMarker = 'X' + randomUUID().slice(0, 8);
      assert.throws(() => JSON.parse(corruptMarker), new RegExp(corruptMarker));
      try {
        writeFileSync(cursor, corruptMarker);
        await restart();
        await check('a corrupt session directory reports startup failure', '(await window.harness.state()).startupFailed === true');
        const prefix = '[error] [Harness] Startup completed ';
        const failure = logRecords().find(line => line.includes(prefix));
        assert.ok(failure, 'the startup failure should be logged');
        const detail = JSON.parse(failure.slice(failure.indexOf(prefix) + prefix.length));
        assert.equal(detail.status, 'error');
        assert.equal(detail.phase, 'session');
        assert.equal(detail.step, HostStartupStep.ReadSessionDirectory);
        assert.equal(detail.reason, HostStartupReason.InvalidSessionDirectory);
        assert.ok(logRecords().every(line => !line.includes(corruptMarker)));
      } finally {
        writeFileSync(cursor, savedCursor);
        await restart();
      }
      await check('startup recovers after the test directory is restored', `
        q('#prompt:enabled') && (await window.harness.state()).sessionId === ${JSON.stringify(startup.sessionId)}
      `);
      await checkComposerLayout('new conversation composer groups', false);
      await check('fresh conversation has no context ring', "!q('#composer-context-usage')");
      await run("q('#composer-add').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))");
      await check('plus opens the menu and focuses its attachment action',
        "q('#composer-add[aria-expanded=true]') && q('.composer-add-menu') && document.activeElement?.id === 'attach-files'");
      await run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
      await check('plus menu closes on Escape and restores focus',
        "!q('.composer-add-menu') && document.activeElement?.id === 'composer-add'");
      await run("q('#composer-add').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }))");
      await check('plus opens from its last action on ArrowUp', "document.activeElement?.id === 'composer-command-compact'");
      await click('#nav-settings');
      await check('opening settings closes the plus menu', "q('#model-settings[open]') && !q('.composer-add-menu')");
      await click('#close-settings');
      await verifyComposerCommands({ run, click, check, capture });
    }
    await capture(live ? 'desktop-home.png' : 'desktop-setup.png');
    if (model) {
      // The first prompt must work before the user has ever chosen a directory.
      const { workspace, defaultWorkspace } = await run<ModelInfo>('window.harness.modelInfo()');
      assert.ok(defaultWorkspace && defaultWorkspace.startsWith(realpathSync.native(directory) + sep));
      assert.equal(workspace, defaultWorkspace);
      await check('home shows the real workspace name beside an equally sized preset button', `
        (() => {
          const folder = q('#home-project #workspace-badge');
          const project = q('#home-project');
          const preset = q('#composer-preset-picker');
          const projectBounds = project?.getBoundingClientRect();
          const presetBounds = preset?.getBoundingClientRect();
          const centered = button => {
            const { left, right } = button.getBoundingClientRect();
            const icons = button.querySelectorAll(':scope > svg');
            return Math.abs(icons[0].getBoundingClientRect().left - left -
              (right - icons[1].getBoundingClientRect().right)) < 1;
          };
          return folder?.textContent === ${JSON.stringify(basename(defaultWorkspace))} &&
            folder.title === ${JSON.stringify(defaultWorkspace)} && projectBounds && presetBounds &&
            Math.abs(projectBounds.top - presetBounds.top) < 1 &&
            Math.abs(projectBounds.width - presetBounds.width) < 1 &&
            Math.abs(projectBounds.height - presetBounds.height) < 1 && centered(project) && centered(preset);
        })()
      `);
      assert.ok(await run<boolean>(`(() => {
        const row = q('.composer-context');
        const project = q('#home-project');
        const preset = q('#composer-preset-picker');
        const width = project.getBoundingClientRect().width;
        row.style.width = '150px';
        try {
          const label = q('#home-project #workspace-badge');
          const projectBounds = project.getBoundingClientRect();
          const presetBounds = preset.getBoundingClientRect();
          return Math.abs(projectBounds.top - presetBounds.top) < 1 &&
            Math.abs(projectBounds.width - presetBounds.width) < 1 &&
            projectBounds.width > 0 && projectBounds.width < width &&
            label.scrollWidth > label.clientWidth && getComputedStyle(label).textOverflow === 'ellipsis';
        } finally {
          row.style.removeProperty('width');
        }
      })()`), 'narrow composer keeps both buttons on one row with equally reduced widths and truncated labels');
      assert.ok(startup.registeredTools?.includes('write'));
      const target = resolve(defaultWorkspace, proposal.path);
      await send(createRequest);
      await check('the first escalated write waits for native approval',
        "q('#pending-approval')?.checkVisibility() && q('#allow-once:enabled') && q('#approval-path').textContent === 'write'");
      assert.match(await run<string>("q('#approval-content').textContent"), /验证本次沙盒提权/u);
      assert.equal(existsSync(target), false);
      await click('#allow-once');
      assert.equal(await reply(1), '已收到工具结果');
      assert.ok(!(await state()).messages.some(row => row.turnChanges), 'coding view off skips recording turn changes');
      await check('a started conversation shows the fixed preset in the header',
        "q('#chat-preset-label[data-preset=standard]')?.checkVisibility() && !q('#composer-preset-picker')");
      const continued = await state();
      assert.ok(continued.preset && continued.sessions?.some(row => row.id === continued.sessionId));
      try {
        // Simulate the saved conversation before its messages and the native preset lock reach the composer.
        win.webContents.send(Channel.Update, { ...continued, messages: [], preset: { ...continued.preset, selectable: true } });
        await check('saved conversation renders before its messages arrive', "q('.room[data-home=true]')?.checkVisibility()");
        assert.equal(await run("!!q('#composer-preset-picker, .composer-preset-menu')"), false);
      } finally {
        win.webContents.send(Channel.Update, continued);
      }
      await check('history and the read-only preset return', "q('.room[data-home=false] #chat-preset-label') && !q('#composer-preset-picker')");
      await capture('desktop-continued-preset.png');
      assert.equal((await state()).messages.find(row => row.toolName === 'write')?.phase, Phase.Completed);
      assert.ok(model.fileResult.includes(proposal.path));
      assert.equal(readFileSync(target, 'utf8'), proposal.content);
      assert.equal(await run(`(await window.harness.files.preview(${JSON.stringify(defaultWorkspace)}, ${JSON.stringify(proposal.path)}))?.text`),
        proposal.content);
      const beforeOpenFolder = (await state()).sessionId;
      const openPath = shell.openPath;
      let openedFolder: string | undefined;
      shell.openPath = async path => { openedFolder = path; return ''; };
      try {
        await check('current working folder is a button', "q('.room > header button#workspace-badge:enabled')?.checkVisibility()");
        await click('.room > header #workspace-badge');
        for (let i = 0; i < 50 && !openedFolder; i++) await delay(20);
        assert.equal(openedFolder, defaultWorkspace);
        assert.equal((await state()).sessionId, beforeOpenFolder);
        assert.equal(await run("!!q('#workspace-picker')"), false);
      } finally {
        shell.openPath = openPath;
      }
      await click('#chat-workspace');
      await check('manage the default workspace', `q('#workspace-picker[role=dialog]')?.checkVisibility() &&
        q('#use-default-workspace[aria-current=true]')?.title === ${JSON.stringify(defaultWorkspace)} &&
        q('#use-default-workspace .workspace-option-text > span')?.textContent === ${JSON.stringify(basename(defaultWorkspace))} &&
        q('#disconnect-workspace:enabled') && !q('[data-recent-workspace]')`);
      await click('#disconnect-workspace');
      await check('disconnect isolates the default chat and removes workspace tools',
        "q('#prompt:enabled') && !root && !q('#workspace-picker') && !(await window.harness.modelInfo()).workspace");
      await check('sidebar history keeps only its grouping controls', `
        q('#new-group:enabled') &&
        document.querySelectorAll('.session-history-heading button').length === 2 &&
        q('.session-history-heading button[aria-label="按时间分组"]') &&
        q('.session-history-heading button[aria-label="按工作区分组"]') &&
        Array.from(document.querySelectorAll('#session-list .list-heading > span'), el => el.textContent)
          .join(',') === '对话分组,最近对话'
      `);
      assert.equal(model.requests, 2);
    }
    const initial = await state();
    if (live) {
      await send('你好！请记住茶杯的颜色是蓝色。请用中文简单打个招呼。');
      await reply(1);
    } else {
      assert.ok(model);
      assert.notEqual(initial.sessionId, startup.sessionId);
      assert.deepEqual(initial.sessions, []);
      assert.deepEqual(initial.registeredTools?.toSorted(),
        startup.registeredTools?.filter(name => !workspaceTools.includes(name)).toSorted());
      await check('home reflects the workspace disconnect',
        "q('#home-project:enabled')?.textContent.includes('不使用工作目录') && q('#nav-schedules')");
      await click('#home-project');
      await check('no workspace is visibly selected on the home picker', `
        q('#workspace-picker[role=dialog] #disconnect-workspace[aria-current=true]')?.checkVisibility() &&
        q('#disconnect-workspace').textContent.includes('不使用工作目录') && q('#use-default-workspace:enabled')`);
      await run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true, cancelable:true}))");
      await check('Escape restores focus to the project button',
        "!q('#workspace-picker') && document.activeElement?.id === 'home-project'");
      await check('main navigation has no unused workspace or canvas shortcuts',
        "q('#nav-home') && q('#nav-plugins') && q('#nav-settings') && !q('#nav-more, #nav-workspace, #nav-draw')");
      await click('#nav-schedules');
      await check('dedicated scheduling page', "q('#nav-schedules[aria-current=page]') && q('#schedule-task-list')?.checkVisibility() && !q('#prompt')?.checkVisibility()");
      await capture('desktop-schedules-empty.png');
      await click('#schedule-close');
      await click('#nav-home');
      await check('collapse sidebar', "!q('#session-list')");
      await click('#nav-home');
      const separator = "q('#session-list [role=separator]')";
      await check('restore sidebar', separator);
      const width = await run<number>(separator + '.parentElement.offsetWidth');
      await run(separator + ".dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))");
      await check('resize sidebar', separator + '.parentElement.offsetWidth > ' + width);
      const sidebar = await run<{ x: number; y: number; width: number }>(`(() => {
        const grip = ${separator};
        const rect = grip.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, width: Number(grip.getAttribute('aria-valuenow')) };
      })()`);
      assert.equal(await run("Number(localStorage.getItem('sidebar.width'))"), sidebar.width);
      const input = win.webContents.debugger;
      input.attach('1.3');
      try {
        const { x, y, width } = sidebar;
        await input.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, x, y });
        await input.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', button: 'left', buttons: 1, x: x + 24, y });
        await check('sidebar resizes while dragging', separator + `.getAttribute('aria-valuenow') === '${width + 24}'`);
        assert.equal(await run("Number(localStorage.getItem('sidebar.width'))"), width);
        await input.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', buttons: 0, x: x + 24, y });
        await check('sidebar width persists after release', `Number(localStorage.getItem('sidebar.width')) === ${width + 24}`);
      } finally {
        input.detach();
      }
      await run("window.dispatchEvent(new KeyboardEvent('keydown', {ctrlKey:true,shiftKey:true,key:'B'}))");
      await check('open workspace', "q('[data-testid=right-workspace] #open-drawio') && document.activeElement.id === 'launch-url'");
      await verifyPanel(win, { run, click, check, capture });
      await verifyBrowser({ run, click, check, capture });
      await verifyToolSettings({ run, click, check, capture });
      await click('#panel-hide');
      await verifyPreferences({ run, click, check, capture, restart });
      await click('#nav-settings');
      await check('general settings open', "q('#settings-general[aria-current=page]')");
      await run("input('#settings-search', '流式')");
      await check('find runtime', "q('#settings-runtime') && !q('#settings-shortcuts')");
      await click('#settings-runtime');
      await check('standalone runtime settings', `q('#stream-idle-timeout:enabled')?.value === '300' &&
        q('#max-output-tokens:enabled')?.value === '' && q('#mcp-tool-timeout:enabled')?.value === '30' &&
        ${onlyGlobalRuntimeFields} &&
        !q('#context-window, #request-timeout, #instructions, #workspace-access, #save-model')`);
      await run("input('#settings-search', '')");
      await check('runtime settings and full navigation visible', "q('#settings-shortcuts')?.checkVisibility() && q('#save-runtime-settings:disabled')");
      await capture('desktop-settings-runtime.png');
      await click('#close-settings');
      await click('#nav-plugins');
      const systemPluginsToggle = '.plugin-hub-group-header button[aria-expanded=false]';
      await check('the built-in group also hides its configurable plugins when collapsed', `
        q('${systemPluginsToggle}')?.checkVisibility() && q('[data-plugin-id=subagent]')?.checkVisibility() === false`);
      await click(systemPluginsToggle);
      await check('plugins', "q('[data-plugin-id=drawio]') && q('[data-plugin-id=ask-user-question]')");
      await check('registered plugins', `['drawio', 'ask-user-question', 'browser-control', 'local-skills'].every(id =>
        q('[data-plugin-id=' + id + '][data-registered=true]')) && q('[data-plugin-id=browser-control] [role=switch]:enabled[aria-checked=true]')`);
      await check('built-in plugin sources', `
        ['ask-user-question', 'task-checklist', 'local-skills', 'workspace'].every(id =>
          q('[data-plugin-id=' + id + '][data-plugin-source=harness]')) &&
        ['drawio', 'browser-control'].every(id => q('[data-plugin-id=' + id + '][data-plugin-source=desktop]'))`);
      await verifyBuiltinConfigurationCards();
      await check('the built-in catalog names the desktop capabilities and omits the Loader root', `
        !q('[data-plugin-id=include]') &&
        q('[data-plugin-id=goal] h3')?.textContent === '目标自动续行' &&
        q('[data-plugin-id=schedule][data-registered=true] [role=switch]:enabled[aria-checked=true]') &&
        ['jobs', 'present'].every(id => {
          const card = q('[data-plugin-id=' + id + '][data-registered=false]');
          return card?.querySelector('[role=switch]:enabled[aria-checked=true]') &&
            card.querySelector('.plugin-hub-description').textContent.includes('选择工作目录后可用');
        })`);
      await capture('desktop-plugins.png');
      await verifyBuiltinRuntimeSettings();
      await verifyWebSettings();
      await verifyBuiltinGroup('skill', 'bundled-skill-browser-automation', 'browser-automation');
      await check('Browser Control provides a bundled discoverable skill',
        "q('[data-plugin-id=bundled-skill-browser-automation][data-registered=true]')");
      await click('#plugin-tab-plugin');
      await click('.plugin-hub-group-header button[aria-expanded=false]');
      await check('Draw.io card has only its enable switch',
        "q('[data-plugin-id=drawio] .plugin-hub-card-actions').children.length === 1 && q('[data-plugin-id=drawio] [role=switch]')");
      await check('workspace extension card shows only its status beside the title', `(() => {
        const row = q('[data-plugin-id=workspace] .plugin-hub-card-actions');
        return row?.children.length === 1 && row.firstElementChild.matches('.plugin-hub-state[role=img]');
      })()`);
      const detail = '.plugin-hub-detail[open]';
      for (const id of ['drawio', 'workspace', 'browser-control', 'ask-user-question', 'task-checklist', 'local-skills']) {
        const card = `[data-plugin-id=${id}]`;
        const opener = card + ' .plugin-hub-card-opener';
        const hasFolder = (await run<import('../../src/shared/plugins/catalog.js').PluginCatalogEntry[]>(
          "window.harness.pluginCatalog({type:'list'})")).find(row => row.entryId.split(':').at(-1) === id)?.hasFolder === true;
        await run(`q('${opener}').focus()`);
        await click(opener);
        await check(id + ' plugin shows its name and description', `
          q('${detail} h2')?.textContent === q('${card} h3').textContent &&
          q('${detail} .plugin-hub-detail-description')?.textContent === q('${card} .plugin-hub-description').textContent &&
          q('${detail} .plugin-hub-detail-body').children.length === 1 &&
          (q('${detail} footer')?.children.length ?? 0) === ${hasFolder ? 1 : 0} &&
          document.querySelectorAll('${detail} button[aria-label="关闭"]').length === 1 &&
          !!q('${detail} footer .plugin-hub-detail-management .open-extension-folder') === ${hasFolder}`);
        if (id === 'drawio') {
          const openPath = shell.openPath;
          let openedFolder: string | undefined;
          shell.openPath = async path => { openedFolder = path; return ''; };
          try {
            assert.equal(await run("window.harness.openExtensionFolder('..')"), false);
            assert.equal(openedFolder, undefined);
            await click(detail + ' .open-extension-folder');
            for (let i = 0; i < 50 && !openedFolder; i++) await delay(20);
            assert.equal(openedFolder, resolve(__dirname, 'drawio'));
            await check('opening the Draw.io folder leaves its details open',
              `q('${detail} .open-extension-folder:enabled') && !q('[data-tab-id="app:drawio"]')`);
          } finally {
            shell.openPath = openPath;
          }
          await capture('desktop-plugins-drawio-detail.png');
        }
        await click(detail + ' header button');
        await check(id + ' plugin returns focus to its card', `!q('${detail}') && document.activeElement === q('${opener}')`);
      }
      await click('[data-plugin-id=browser-control] [role=switch]');
      await check('manual browser only', "q('[data-plugin-id=browser-control] [role=switch]:enabled[aria-checked=false]') && !(await window.harness.state()).registeredTools?.includes('browser')");
      await click('#plugin-tab-skill');
      await check('Browser Control skill is disabled with the tool', "!q('[data-plugin-id=bundled-skill-browser-automation]')");
      await click('#nav-home');
      const requestsBeforeDraft = model.requests;
      await run("input('#prompt', '**询问报告类型**')");
      await check('typed first draft stays out of the conversation list',
        "q('#send button:enabled') && !q('[data-session-id]') && !(await window.harness.state()).sessions.length");
      assert.equal(model.requests, requestsBeforeDraft);
      await click('#send button');
      const thinking = "chat('.chat-group--streaming-thinking [data-thinking-body]')?.textContent";
      await check('first live thought', thinking + ".includes('先核对')");
      await check('first native input lists the same session while the model is replying',
        `q('[data-session-id="${initial.sessionId}"]')?.textContent.includes('询问报告类型') &&
          document.querySelectorAll('[data-session-id]').length === 1`);
      assert.equal(await run("!!chat('.chat-group--streaming-thinking .chat-thinking-toggle')"), false);
      assert.ok(model.tools.includes('ask_user_question'));
      assert.ok(model.tools.includes('create_diagram'));
      assert.ok(!model.tools.some(name => workspaceTools.includes(name)));
      model.first.resume();
      await check('growing thought', thinking + ".includes('先核对报告格式。')");
      const disclosure = '.chat-group--streaming-thinking .chat-thinking-toggle';
      await check('long live thought displays formatted tail with a ten-line viewport', `(() => {
        const body = chat('.chat-group--streaming-thinking [data-thinking-body]');
        return !!chat('${disclosure}[aria-expanded=false]') && body.dataset.tail === 'true' &&
          body.querySelector('strong')?.textContent === '核对清单' && body.scrollTop > 0 &&
          Math.abs(body.clientHeight - 10 * parseFloat(getComputedStyle(body).lineHeight)) <= 1;
      })()`);
      await click(disclosure);
      await check('thinking grows to its full height', `(() => {
        const body = chat('.chat-group--streaming-thinking [data-thinking-body]');
        return !!chat('${disclosure}[aria-expanded=true]') && body.scrollTop === 0 && body.scrollHeight === body.clientHeight;
      })()`);
      await click(disclosure);
      await check('thinking returns to its latest tail', `chat('${disclosure}[aria-expanded=false]') &&
        chat('.chat-group--streaming-thinking [data-thinking-body][data-tail=true]')`);
      await capture('desktop-thinking.png');
      model.second.resume();
      const progress = "chat('.process-live--tool .process-summary__tool-input')?.textContent";
      await check('generating tool arguments', progress + ".includes('12')");
      const preparing = (await state()).messages.at(-1);
      assert.equal(preparing?.phase, Phase.Preparing);
      assert.equal(preparing.argumentChars, 12);
      const cursor = readdirSync(profiles).map(name => resolve(profiles, name, 'active.json'))
        .find(file => existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).sessionId === initial.sessionId);
      assert.ok(cursor);
      const pendingCursor = readFileSync(cursor);
      await openBuiltinPlugins();
      model.preparing.resume();
      await check('waiting while browsing plugins', "!q('#pending-question')?.checkVisibility() && " +
        "q('#return-to-question')?.checkVisibility() && q('[data-plugin-id=drawio] [role=switch]:disabled')");
      await click('#return-to-question');
      await checkQuestionWindow(42);
      await check('focused first question step', `
        q('#pending-question').contains(document.activeElement) && q('#pending-question input[type=radio]') &&
        q('#reply-question:disabled') && document.querySelectorAll('.question-dot').length === 2 &&
        q('.question-dot[aria-current=step]') === q('.question-dot') && q('[data-skip=format]')
      `);
      await capture('desktop-question.png');
      await dragQuestionWindow();
      const [questionWidth, questionHeight] = win.getSize();
      try {
        win.setSize(900, 540);
        await check('compact question viewport', 'innerWidth <= 910 && innerHeight <= 550');
        await checkQuestionWindow(42);
        await check('compact question footer stays in view', `(() => {
          const { bottom } = q('#reply-question').getBoundingClientRect();
          return bottom <= q('[data-question-window]').getBoundingClientRect().bottom;
        })()`);
      } finally { win.setSize(questionWidth, questionHeight); }
      await check('context ring retains the tool-proposal input while awaiting an answer',
        "q('#composer-context-usage')?.dataset.contextUsed === '11'");
      await click('#composer-context-usage');
      await check('context details can still be read while compaction is unavailable',
        "q('.composer-context-panel:popover-open #composer-context-compact:disabled')");
      await click('#composer-context-usage');
      await check('live tool progress', progress + ".includes('等待') && chat('.process-summary__tool-status--running')");
      const batch = await state();
      assert.ok(batch.runId && batch.question?.id);
      assert.equal(batch.messages.at(-1)?.id, preparing.id);
      for (const [runId, id] of [['stale', batch.question.id], [batch.runId, 'stale']]) {
        assert.equal(await run(`window.harness.answer(${JSON.stringify(runId)}, ${JSON.stringify(id)},
          [{ id: 'format', selected: ['摘要'] }, { id: 'note', selected: [], skipped: true }]).then(() => false, () => true)`), true);
        assert.equal((await state()).question?.id, batch.question.id);
      }
      await click('#pending-question input[type=radio]');
      await check('a radio selection advances without submitting', `
        q('.question-dot[aria-current=step]') === document.querySelectorAll('.question-dot')[1] &&
        q('.question-step[data-reviewed=false] textarea')?.checkVisibility() && q('#reply-question:disabled')
      `);
      await run("input('#pending-question textarea', '临时说明')");
      await check('custom answer completes this step', "q('#reply-question:enabled')");
      await click('#nav-plugins');
      await check('question is hidden away from chat', "q('#return-to-question')?.checkVisibility() && !q('#pending-question')?.checkVisibility()");
      await click('#return-to-question');
      await check('returning from plugins preserves the answer', "q('#pending-question textarea')?.value === '临时说明'");
      await click('.question-dot');
      await check('returning preserves the first choice', "q('.question-step[data-reviewed=true] input[type=radio]:checked')");
      await click('#next-question');
      await check('navigating preserves free text', "q('#pending-question textarea')?.value === '临时说明'");
      await click('[data-skip=note]');
      await check('skip clears the answer and waits for submit', `
        q('#reply-question:enabled') && q('[data-skip=note][aria-pressed=true]') && !q('#pending-question textarea')?.value
      `);
      await click('#reply-question');
      await check('stream after tool', "chat('.chat-group--streaming .chat-bubble__text')?.textContent.includes('已选择')");
      model.answering.resume();
      assert.equal(await reply(1), '已选择摘要');
      await checkComposerLayout('active conversation composer groups', true);
      await checkComposerEdges('composer aligns between visible avatars', true);
      await check('single turn has no minimap', "!chat('.chat-minimap')");
      await check('context ring shows one request instead of lifetime or output tokens',
        "q('#composer-context-usage[data-context-estimated=true]')?.dataset.contextUsed === '17' && (await window.harness.state()).usage?.input === 28");
      assert.equal((await state()).usage?.cacheRead, 8);
      await run("q('#composer-context-usage').focus()");
      assert.equal(await run("!!q('.composer-context-panel:popover-open')"), false);
      await checkContextPanel();
      await capture('desktop-composer-context.png');
      await click('#composer-context-usage');
      await check('clicking the ring again closes context details', "!q('.composer-context-panel:popover-open')");
      const [wide, tall] = win.getSize();
      try {
        win.setSize(900, tall);
        await check('desktop resized for composer check', "window.innerWidth <= 910");
        await checkComposerLayout('narrow conversation composer groups', true);
        await checkComposerEdges('narrow composer aligns with message content');
        await checkContextPanel();
        await click('.composer-context-close');
        await check('the narrow context panel can be closed from its header', "!q('.composer-context-panel:popover-open')");
      } finally { win.setSize(wide, tall); }
      await verifyApplicationSettings({ run, click, check, capture });
      await verifyChat({ run, click, check, capture });
      await verifySpeech({ run, click, check, capture });
      const rows = (await state()).messages;
      assert.deepEqual(rows.map(row => row.role), ['user', 'thinking', 'assistant', 'tool', 'thinking', 'assistant']);
      assert.equal(rows[3].id, preparing.id);
      assert.equal(rows[3].phase, Phase.Completed);
      assert.equal(rows[2].text, '我来确认你的偏好。');
      // Simulate the durable turn arriving just before the cursor update.
      const wrong = JSON.parse(pendingCursor.toString());
      wrong.sessions[0].pending = 'unrelated-input';
      writeFileSync(cursor, JSON.stringify(wrong));
      await restart();
      assert.equal((await state()).status, Status.Unknown);
      writeFileSync(cursor, pendingCursor);
      await restart();
      assert.equal((await state()).outcome, 'completed');
      assert.equal(model.requests, requestsBeforeDraft + 2);
      assert.deepEqual((await state()).messages, rows);
      await openProcess();
    }
    const beforeSwitch = (await state()).messages;
    const beforeSwitchRequests = model?.requests;
    await click('#new-session');
    await check('blank new session keeps only submitted history listed',
      `q('#prompt:enabled') && q('[data-session-id="${initial.sessionId}"]') &&
        document.querySelectorAll('[data-session-id]').length === 1 && !root && !q('#composer-context-usage')`);
    const abandoned = (await state()).sessionId;
    assert.notEqual(abandoned, initial.sessionId);
    await run("input('#prompt', '还未发送的草稿')");
    assert.deepEqual((await state()).sessions?.map(row => row.id), [initial.sessionId]);
    await click(`[data-session-id="${initial.sessionId}"]`);
    await check('session switch', "q('#prompt:enabled') && root?.querySelector('.chat-group--user') && q('#composer-context-usage')");
    await restart();
    const restored = await state();
    assert.equal(restored.sessionId, initial.sessionId);
    assert.equal(restored.status, Status.Ready);
    assert.deepEqual(restored.messages, beforeSwitch);
    if (model) assert.equal(restored.contextUsage?.usedTokens, 17);
    assert.deepEqual(restored.sessions?.map(row => row.id), [initial.sessionId]);
    if (model) {
      assert.equal(model.requests, beforeSwitchRequests, 'History must not reissue the request');
      await openProcess();
      await capture('desktop-tool.png');
    }
    await send(live ? '刚才说的茶杯是什么颜色？请简短回答。' : '请展示表格和代码');
    const second = await reply(2);
    assert.ok(live ? second.includes('蓝') : second === report, 'Unexpected follow-up answer');
    if (!live) await check('render table and code', "chat('table tbody td:last-child')?.textContent.trim() === '2' && chat('.chat-answer .chat-code pre code.hljs')?.textContent.includes('const total')");
    if (!live) {
      await verifyCodeWrap({ run, click, check });
      await verifyRichChat({ run, click, check, capture });
    }
    await check('visible follow-up', `[...root.querySelectorAll('.chat-group--assistant')].at(-1)
      .querySelector('.chat-answer')?.getAnimations().length === 0`);
    await capture(live ? 'desktop-chat.png' : 'desktop-test.png');
    if (!live) {
      await send('画图');
      await reply(3);
      await verifyCreatedDrawing({ run, click, check, send, reply, capture, directory });
      await openBuiltinPlugins();
      const drawSwitch = '[data-plugin-id=drawio] [role=switch]:enabled';
      await check('drawing plugin is enabled', `q('${drawSwitch}[aria-checked=true]')?.checkVisibility()`);
      await click(drawSwitch);
      await check('drawing plugin is disabled', `q('${drawSwitch}[aria-checked=false]') &&
        !(await window.harness.state()).registeredTools?.includes('create_diagram')`);
      await click('#nav-home');
      await check('return to chat after disabling drawing', "q('#prompt:enabled')");
      await click('#nav-schedules');
      await check('schedule page is ready', "q('#schedule-new:enabled')");
      await click('#schedule-new');
      await check('schedule creation', "q('#schedule-editor[open] #schedule-time')");
      await run("input('#schedule-name', '对话定时发送')");
      await run("input('#schedule-text', '普通对话')");
      await run("input('#schedule-time', new Date(Date.now() + 3500 - new Date().getTimezoneOffset()*60000).toISOString().slice(0,19))");
      await check('ready to schedule', "q('#schedule-save:enabled')");
      await click('#schedule-save');
      await check('scheduler stays on its page after saving', "q('#schedule-task-list')?.checkVisibility() && !q('#schedule-editor[open]')");
      await click('#nav-home');
      await check('scheduled submission records an unread receipt', "q('#nav-schedules span')");
      assert.equal(await reply(4), report);
      assert.ok(model);
      assert.ok(model.tools.includes('ask_user_question'));
      assert.ok(diagramTools.every(name => !model.tools.includes(name)));
      await send('核对顺序');
      await check('second content segment', "chat('.chat-group--streaming .chat-bubble__text')?.textContent.includes('每件五元。')");
      const expected = ['检查数量。', '共两件。', '检查单价。', '每件五元。'];
      const active = await state();
      assert.deepEqual(active.messages.slice(-4).map(row => row.text), expected);
      assert.ok(!JSON.stringify(active).includes('test-opaque-field'));
      model.interleaved.resume();
      assert.equal(await reply(5), '每件五元。');
      for (const part of ['共两件。', '每件五元。']) {
        assert.equal(await run("[...root.querySelectorAll('.chat-group--assistant')].at(-1).textContent.split('" + part + "').length"), 2);
      }
      assert.deepEqual(await run<string[]>(`(() => {
        const response = [...root.querySelectorAll('.chat-group--assistant')].at(-1);
        const original = navigator.clipboard.writeText;
        const copied = [];
        navigator.clipboard.writeText = async text => { copied.push(text); };
        try {
          for (const button of response.querySelectorAll('.chat-answer .chat-message-copy')) button.click();
          return copied;
        } finally {
          navigator.clipboard.writeText = original;
        }
      })()`), ['共两件。', '每件五元。']);
      assert.deepEqual((await state()).messages.slice(-4).map(row => row.text), expected);
      await send('再次询问后停止');
      await checkQuestionWindow(32);
      await check('single question shows the supplied heading, options and no steps or skip', `
        q('#pending-question').textContent.includes('报告内容') && q('#pending-question').textContent.includes('显示本周变化') &&
        !q('#pending-question :is(.question-dot, [data-skip])') && q('#reply-question:disabled')
      `);
      const single = await state();
      assert.ok(single.runId && single.question?.id);
      await click('#pending-question input[type=checkbox]');
      await click('.question-other input');
      await check('other requires text', "q('#pending-question textarea')?.checkVisibility() && q('#reply-question:disabled')");
      await run("input('#pending-question textarea', '未提交的章节')");
      await check('custom answer alongside a selected option', `
        q('#pending-question input[type=checkbox]:checked') && q('#reply-question:enabled') &&
        q('#pending-question textarea')?.value === '未提交的章节' &&
        q('#pending-question').getAnimations({ subtree: true }).length === 0
      `);
      await capture('desktop-question-single.png');
      await click('.question-close');
      await check('cancel only the current question and continue this run', `
        q('#pending-question')?.textContent.includes('还有其他需求吗？') && q('#stop button:enabled') &&
        q('#pending-question textarea')?.value === '' && q('#reply-question:disabled')
      `);
      const followup = await state();
      assert.equal(followup.runId, single.runId);
      assert.ok(followup.question && followup.question.id !== single.question.id);
      assert.equal(followup.messages.at(-2)?.phase, Phase.Cancelled);
      assert.equal(await run(`window.harness.answer(${JSON.stringify(single.runId)}, ${JSON.stringify(single.question.id)}, null)
        .then(() => false, () => true)`), true);
      assert.equal((await state()).question?.id, followup.question.id);
      await click('#stop button');
      await check('stop pending tool', `q('#prompt:enabled') && !q('#pending-question') &&
        !chat('.process-live--tool') && (await window.harness.state()).outcome === 'aborted'`);
      const stopped = (await state()).messages;
      assert.equal(stopped.at(-1)?.phase, Phase.Cancelled);
      await restart();
      assert.deepEqual((await state()).messages, stopped);
      assert.ok(!JSON.stringify(stopped).includes('test-opaque-field'));
      assert.equal(stopped.some(row => row.phase === Phase.Preparing || row.phase === Phase.Running ||
        row.phase === Phase.Waiting), false, 'Inactive history contains a live phase');
      await check('cancelled turn', "root?.querySelectorAll('.chat-group--user').length === 6");
      const lastProcess = "[...root.querySelectorAll('.completed-process')].at(-1)";
      await run(`${lastProcess}?.querySelector(':scope:not([open]) > summary')?.click()`);
      // Earlier groups can mount before the one containing the cancelled call.
      const cancelled = JSON.stringify(stopped.at(-1)!.id);
      const summary = `[...root.querySelectorAll('[data-process-summary-last-tool]')].find(button =>
        JSON.parse(button.dataset.processSummaryLastTool)[1] === ${cancelled})`;
      await check('cancelled tool group', summary);
      await run(`(${summary}).click()`);
      await check('cancelled tool status', "chat('.process-summary__tool-status--cancelled')");
      await send('展示标签');
      assert.equal(await reply(7), '示例标签 <think>示例内容</think>。');
      await check('literal reasoning tags in answer', "root.textContent.includes('<think>示例内容</think>')");
      await send('核对顺序，中断工具生成');
      await check('unfinished proposal', "chat('.process-live--tool') && q('#stop button:enabled')");
      await click('#stop button');
      await check('stop unfinished proposal', "q('#prompt:enabled') && (await window.harness.state()).outcome === 'aborted'");
      await restart();
      const recovered = (await state()).messages.slice(-5);
      assert.deepEqual(recovered.map(row => row.role), ['user', 'thinking', 'assistant', 'thinking', 'assistant']);
      assert.equal(recovered.at(-1)?.phase, Phase.Interrupted);
      assert.deepEqual(recovered.slice(1).map(row => row.text), expected);
      await openBuiltinPlugins();
      const ask = '[data-plugin-id=ask-user-question] [role=switch]';
      await check('manage questions', "q('" + ask + ":enabled')");
      await click(ask);
      await check('optional question tool removed', "q('[data-plugin-id=ask-user-question] [role=switch]:enabled[aria-checked=false]') && !(await window.harness.state()).registeredTools?.includes('ask_user_question')");
      await restart();
      assert.equal((await state()).sessionId, initial.sessionId);
      await click('#nav-home');
      await send('关闭所有工具后对话');
      assert.equal(await reply(9), report);
      assert.deepEqual(model.tools.toSorted(), standardTools.toSorted());
      await openBuiltinPlugins();
      await click('[data-plugin-id=drawio] [role=switch]');
      await check('restore drawing only', "q('[data-plugin-id=drawio][data-registered=true] [role=switch]:enabled')");
      await click('#nav-home');
      await send('只启用绘图');
      assert.equal(await reply(10), report);
      assert.deepEqual(model.tools.toSorted(), [...diagramTools, ...standardTools].toSorted());

      const original = await state();
      const folder = resolve(directory, 'workspace');
      const target = resolve(folder, proposal.path);
      mkdirSync(folder);
      writeFileSync(resolve(folder, source.path), source.content);
      writeFileSync(resolve(directory, 'outside.txt'), outsideMarker);
      const folderPath = realpathSync.native(folder);
      // A valid directory only becomes a recent selection after an explicit pick.
      await assert.rejects(run(`window.harness.workspace({recent: ${JSON.stringify(folderPath)}})`));
      assert.equal((await state()).sessionId, original.sessionId);
      if (await run<boolean>("!!q('[data-testid=right-workspace]')")) await click('#panel-hide');
      await check('main chat directory action without a Draw.io toolbar button',
        `q('.room > header #chat-workspace:enabled')?.checkVisibility() && !q('.room > header [data-app-icon=drawio]') &&
          q('[data-testid=toggle-workspace][aria-expanded=false]')`);
      await click('#chat-workspace');
      await check('choose a custom workspace while disconnected',
        "q('#workspace-picker #choose-workspace:enabled') && q('#disconnect-workspace[aria-current=true]')");
      await click('#choose-workspace');
      await check('selected folder session is ready', "q('#workspace-badge') && q('#prompt:enabled') && !root");
      await click('[data-testid=toggle-workspace]');
      await check('isolated working folder', "q('#workspace-badge') && q('#prompt:enabled') && !root && q('#tool-files:enabled')");
      assert.equal(await run("q('#workspace-badge').title"), folderPath);
      assert.equal(await run("q('#home-project #workspace-badge').textContent"), basename(folderPath));
      const recentFolder = `[...document.querySelectorAll('#workspace-picker [data-recent-workspace]')]
        .find(item => item.title === ${JSON.stringify(folderPath)})`;
      await click('#home-project');
      await check('home picker marks the selected recent workspace',
        `${recentFolder}?.getAttribute('aria-current') === 'true' && q('#use-default-workspace:enabled')`);
      await capture('desktop-workspace-picker.png');
      await run("q('#prompt').dispatchEvent(new PointerEvent('pointerdown', {bubbles:true}))");
      await check('outside click closes the workspace picker', "!q('#workspace-picker')");
      const connected = await state();
      assert.notEqual(connected.sessionId, original.sessionId);
      assert.deepEqual(connected.messages, []);
      assert.ok(!connected.sessions?.some(row => row.id === original.sessionId));
      const toolNames = [...diagramTools, ...workspaceTools, ...standardTools].toSorted();
      assert.deepEqual(connected.registeredTools?.toSorted(), toolNames);
      await openBuiltinPlugins();
      await check('subagents show as registered for a Standard conversation with a working folder',
        "q('[data-plugin-id=subagent][data-registered=true] .plugin-hub-card-opener')?.checkVisibility()");
      await click('#nav-home');
      await check('resume the same workspace conversation', `q('#prompt:enabled') && (await window.harness.state()).sessionId === ${JSON.stringify(connected.sessionId)}`);
      const originalCodingView = (await run<RuntimeSettings>('window.harness.runtimeSettings()')).developerTools;
      await run("window.harness.runtimeSettings({developerTools: true})");
      await check('official changed-file cards enabled',
        `q('#prompt:enabled') && (await window.harness.state()).preset?.developerTools`, 60_000);

      async function revealTool(messageId: string) {
        const escaped = JSON.stringify(messageId);
        const tool = `q(${JSON.stringify('[data-message-id=' + escaped + ']')})`;
        await run("chat('.chat-turn:last-child .completed-process:not([open]) > summary')?.click()");
        await check('tool process contains its group', `Array.from(root.querySelectorAll('[data-process-summary-last-tool]'))
          .some(summary => JSON.parse(summary.dataset.processSummaryLastTool)[1] === ${escaped})`);
        await run(`Array.from(root.querySelectorAll('.process-summary-group:not([open]) > [data-process-summary-last-tool]'))
          .find(summary => JSON.parse(summary.dataset.processSummaryLastTool)[1] === ${escaped})?.click()`);
        await check('tool visible in process', `${tool}?.querySelector('.chat-tool summary')?.checkVisibility()`);
        return tool;
      }
      async function openToolDetails(tool: string) {
        await run(`${tool}.querySelector('.chat-tool:not([open]) > summary')?.click()`);
        await check('only arguments and result in tool details', `(() => {
          const detail = ${tool}.querySelector('.chat-tool[open] .process-summary__tool-detail');
          return detail?.children.length === 2 && detail.children[0].matches('.process-summary__tool-args') &&
            detail.children[1].matches('.process-summary__tool-result') &&
            !detail.querySelector('button[data-file-path], .process-tool-preview, .chat-question-receipt');
        })()`);
      }
      let writtenTool = '';

      for (const [index, test] of fileCases.entries()) {
        const offset = (await state()).messages.length;
        await send(test.prompt);
        if (test.name === 'write') {
          await check('write approval ' + test.approval, `q('#pending-approval')?.checkVisibility() &&
            q('#deny-once:enabled') && q('#allow-once:enabled') && q('#chat-workspace:disabled') &&
            q('#composer-permission-picker:disabled')`);
          await check('approval tool has the approval status label',
            "chat('.process-live--tool [role=img][aria-label=等待批准]') && chat('.process-live--tool strong')?.textContent === 'write'");
          const pending = await state();
          assert.ok(pending.runId && pending.approval?.id);
          assert.equal(pending.messages.at(-1)?.phase, Phase.Waiting);
          assert.equal(await run("q('#approval-path').textContent"), 'write');
          assert.match(await run<string>("q('#approval-content').textContent"), /验证本次沙盒提权/u);
          if (test.before !== undefined) {
            assert.equal(readFileSync(resolve(folder, test.args.file_path), 'utf8'), test.before);
          } else {
            assert.equal(existsSync(target), false);
          }
          if (test.approval === 'stop') {
            await click('#stop button');
            await check('cancel write approval', `q('#prompt:enabled') && !q('#pending-approval') &&
              (await window.harness.state()).outcome === 'aborted'`);
            assert.ok(!(await state()).approval);
            assert.equal(existsSync(target), false);
            continue;
          }
          if (test.approval === 'deny') {
            if (test.before === undefined) {
              await assert.rejects(run(`window.harness.permissionMode(${JSON.stringify(pending.sessionId)},
                ${JSON.stringify(PermissionMode.Full)})`));
              for (const [runId, id] of [['stale', pending.approval.id], [pending.runId, 'stale']]) {
                assert.equal(await run(`window.harness.approve(${JSON.stringify(runId)}, ${JSON.stringify(id)}, true)
                  .then(() => false, () => true)`), true);
                assert.equal((await state()).approval?.id, pending.approval.id);
              }
            }
            await click('#deny-once');
          } else {
            await capture('desktop-approval.png');
            await click('#allow-once');
          }
        }
        assert.equal(await reply(index + 1), '已收到工具结果');
        assert.deepEqual(model.tools.toSorted(), toolNames);
        const rows = (await state()).messages.slice(offset);
        const calls = rows.filter(row => row.role === 'tool');
        assert.equal(calls.length, 1);
        assert.equal(calls[0].toolName, test.name);
        assert.equal(calls[0].phase, test.result ? Phase.Completed : Phase.Failed);
        if (index === 1) {
          const latest = "root.querySelector('.chat-turn:last-child .completed-process')";
          await run(latest + ".querySelector('summary').click()");
          await check('read operation group revealed', latest + ".querySelector('.process-summary-group > summary')");
          await run(latest + ".querySelector('.process-summary-group > summary').click()");
          await check('file tool shows its native name and path', `${latest}.querySelector('.chat-tool strong')?.textContent === 'read' &&
            ${latest}.querySelector('.process-summary__tool-input')?.textContent === ${JSON.stringify(source.path)} &&
            ${latest}.querySelector('.process-summary__tool-status[aria-label=已完成]')`);
          await openToolDetails('(' + latest + ')');
          assert.match(await run<string>(`${latest}.querySelector('.process-summary__tool-result pre').textContent`),
            /<content>\n1: 采购清单\n2: 备货数量为三件/);
        }
        if (test.approval === 'allow') {
          writtenTool = calls[0].id;
          const tool = await revealTool(writtenTool);
          await check('write preview is visible with folded details', `${tool}.querySelector('details:not([open]) + [data-preview-kind=write] pre')?.checkVisibility() &&
            ${tool}.querySelector('[data-preview-kind=write] pre').textContent === ${JSON.stringify(proposal.content)} &&
            !${tool}.querySelector('[data-preview-kind=write] b')`);
          await run(`${tool}.scrollIntoView({ block: 'center' })`);
          await capture('desktop-tool-write.png');
          await openToolDetails(tool);
          assert.deepEqual(await run(`JSON.parse(${tool}.querySelector('.process-summary__tool-args pre').textContent)`), writeArgs);
        }
        if (test.approval === 'deny') {
          const tool = await revealTool(calls[0].id);
          await openToolDetails(tool);
          assert.deepEqual(await run(`JSON.parse(${tool}.querySelector('.process-summary__tool-args pre').textContent)`),
            { file_path: test.args.file_path });
          assert.equal(await run(`!!${tool}.querySelector('.process-tool-preview')`), false);
        }
        if (test.result) {
          assert.ok(calls[0].text.includes(test.result));
          assert.ok(model.fileResult.includes(test.result));
        }
        if (test.result !== outsideMarker) {
          assert.ok(!model.fileResult.includes(outsideMarker) && !JSON.stringify(rows).includes(outsideMarker));
        }
        assert.equal(readFileSync(resolve(folder, source.path), 'utf8'), source.content);
        if (test.approval === 'allow') assert.equal(readFileSync(target, 'utf8'), proposal.content);
        else assert.equal(existsSync(target), false);
      }

      await send('精确替换文本');
      await reply(fileCases.length + 1);
      assert.equal(readFileSync(resolve(folder, source.path), 'utf8'), source.content.replace('三件', '四件'));
      const editedTool = (await state()).messages.findLast(row => row.toolName === 'edit')!.id;
      const edit = await revealTool(editedTool);
      await check('edit diff is visible with folded details', `${edit}.querySelector('details:not([open]) + [data-preview-kind=edit] .edit-diff')?.checkVisibility() &&
        ${edit}.querySelector('.file-line[data-sign="-"] code')?.textContent.includes('三件') &&
        ${edit}.querySelector('.file-line[data-sign="+"] code')?.textContent.includes('四件')`);
      await check('inline edit diff retains the Monokai colors', `(() => {
        const diff = ${edit}.querySelector('.edit-diff');
        const added = diff.querySelector('.file-line[data-sign="+"]');
        const removed = diff.querySelector('.file-line[data-sign="-"]');
        return getComputedStyle(diff).backgroundColor === 'rgb(39, 40, 34)' &&
          getComputedStyle(added).backgroundColor === 'rgba(75, 102, 22, 0.5)' &&
          getComputedStyle(removed).backgroundColor === 'rgba(144, 39, 74, 0.44)' &&
          getComputedStyle(added.querySelector('b')).color === 'rgb(166, 226, 46)' &&
          getComputedStyle(removed.querySelector('b')).color === 'rgb(249, 38, 114)';
      })()`);
      await run(`${edit}.scrollIntoView({ block: 'center' })`);
      const characterDiff = (tool: string) => `(() => {
        const host = ${tool}.querySelector('.edit-diff__monaco');
        const editor = host?.closest('[data-monaco-ready]') && host.querySelector('.monaco-diff-editor');
        if (!editor) { host?.scrollIntoView({ block: 'center', inline: 'nearest' }); return false; }
        const split = editor?.closest('.edit-diff')?.dataset.mode === 'split';
        const added = editor?.querySelector('.editor.modified .view-overlays .char-insert');
        const removed = editor?.querySelector(split ? '.editor.original .view-overlays .char-delete' :
          '.editor.modified .view-zones .char-delete');
        const addedLine = editor?.querySelector('.editor.modified .view-overlays .line-insert');
        const width = added?.getBoundingClientRect().width;
        return removed?.checkVisibility() && width > 0 && width < addedLine?.getBoundingClientRect().width &&
          getComputedStyle(added).backgroundColor === 'rgba(75, 102, 22, 0.5)';
      })()`;
      await check('unified edit highlights the individual changed characters', characterDiff(edit));
      await capture('desktop-tool-edit.png');
      await run(`${edit}.querySelector('.edit-diff__mode-switch button:last-child').click()`);
      await check('side-by-side edit preserves the character highlight',
        `${edit}.querySelector('.edit-diff[data-mode=split]') && ${characterDiff(edit)}`);
      await run(`${edit}.querySelector('.monaco-diff-editor').dataset.findFixture = 'retained'`);
      await click('#chat-find');
      await run("input('.chat-find-bar input', '四件')");
      const selected = `${edit}.querySelector('[data-find-fixture=retained] .editor.modified .selected-text')`;
      await check('find selects the changed text without recreating the split editor',
        `${selected}?.checkVisibility() && !${edit}.querySelector('[data-monaco-search-fallback]')`);
      const twoCharacters = await run<number>(`${selected}.getBoundingClientRect().width`);
      await run("input('.chat-find-bar input', '四')");
      await check('changing the query reselects the match in the same editor',
        `${selected}?.checkVisibility() && ${selected}.getBoundingClientRect().width < ${twoCharacters}`);
      await click('#chat-find');
      await check('closing find retains the native diff in the selected mode',
        `${edit}.querySelector('.edit-diff[data-mode=split] [data-find-fixture=retained]') && ${characterDiff(edit)}`);
      await openToolDetails(edit);
      assert.deepEqual(await run(`JSON.parse(${edit}.querySelector('.process-summary__tool-args pre').textContent)`),
        editArgs);
      assert.ok(await run(`${edit}.querySelector('[data-preview-kind=edit]').checkVisibility()`));
      await run(`${edit}.querySelector('.edit-diff__review').click()`);
      await check('edit preview opens the matching file in Review', `q('[data-change="${source.path}"][aria-expanded=true]') &&
        q('#review-diff')?.checkVisibility()`);
      await click('#panel-close');
      await check('review dismisses back to the workspace launcher', "q('#tool-files')?.checkVisibility()");
      await verifyTurnReview({ run, click, check, capture, directory });
      await send('输出测试标识并请求提权');
      await check('command escalation request', "q('#approval-content')?.textContent.includes('验证本次沙盒提权')");
      await click('#nav-plugins');
      await check('command in catalog', "q('#return-to-approval')");
      await click('#return-to-approval');
      await check('command approval visible', "q('#allow-once:enabled')?.checkVisibility()");
      await click('#allow-once');
      await reply(fileCases.length + 2);
      assert.ok(model.fileResult.includes('sample-command-819'));
      const command = await revealTool((await state()).messages.findLast(row => row.toolName === shellTool)!.id);
      await check('command and result use the inline terminal', `${command}.querySelector('details:not([open]) + [data-preview-kind=command] .tool-terminal-command pre')
        ?.textContent === 'echo sample-command-819' && ${command}.querySelector('.tool-terminal .tool-output-bubble pre')?.textContent.includes('sample-command-819')`);
      const patchFile = '补丁结果.txt';
      const patchUpdate = '补丁字符.txt';
      writeFileSync(resolve(folder, patchUpdate), '批次数量为三件\n');
      const patch = `*** Begin Patch\n*** Add File: ${patchFile}\n+补丁已应用\n` +
        `*** Update File: ${patchUpdate}\n@@\n-批次数量为三件\n+批次数量为四件\n*** End Patch`;
      const patchTarget = resolve(folder, patchFile);
      await send('browser-test ' + JSON.stringify({ name: 'apply_patch', args: { input: patch } }));
      await reply(fileCases.length + 3);
      assert.equal(readFileSync(patchTarget, 'utf8').trim(), '补丁已应用');
      assert.equal(readFileSync(resolve(folder, patchUpdate), 'utf8').trim(), '批次数量为四件');
      const appliedPatch = (await state()).messages.findLast(row => row.toolName === 'apply_patch');
      assert.ok(appliedPatch?.phase === Phase.Completed);
      const patchTool = await revealTool(appliedPatch.id);
      await check('patch diff is visible with folded details', `
        ${patchTool}.querySelector('details:not([open]) + [data-preview-kind=patch] .file-line[data-sign="+"] code')
          ?.textContent === '补丁已应用' &&
        getComputedStyle(${patchTool}.querySelector('[data-preview-kind=patch] .edit-diff')).backgroundColor === 'rgb(39, 40, 34)'`);
      await run(`${patchTool}.querySelectorAll('[data-preview-kind=patch] .edit-diff')[1].scrollIntoView({ block: 'center' })`);
      await check('a precise patch replacement has character highlighting', characterDiff(patchTool));
      const patchFileDiff = `${patchTool}.querySelectorAll('details[data-patch-file]')[1]`;
      await run(`${patchFileDiff}.querySelector('summary').click()`);
      await check('collapsing the patch file releases its preview',
        `!${patchFileDiff}.open && !${patchFileDiff}.querySelector('.edit-diff__monaco')`);
      await click('#chat-find');
      await run("input('.chat-find-bar input', '批次数量为四件')");
      const patchMatches = `[...CSS.highlights.get('chat-matches') ?? []].findIndex(range =>
        ${patchFileDiff}.contains(range.startContainer))`;
      await check('find includes the rendered patch alongside the submitted text', `${patchMatches} > 0`);
      const patchMatch = await run<number>(patchMatches);
      for (let index = 0; index < patchMatch; index++) await click('.chat-find-bar button[aria-label="下一处"]');
      await check('a find match in a collapsed patch file replays after Monaco becomes ready',
        `${patchFileDiff}.open && ${patchFileDiff}.querySelector('[data-monaco-ready] .editor.modified .selected-text')?.checkVisibility()`);
      await click('#chat-find');
      await check('closing find returns the patch file to its original collapsed state', `!${patchFileDiff}.open`);
      await openToolDetails(patchTool);
      assert.equal(await run(`JSON.parse(${patchTool}.querySelector('.process-summary__tool-args pre').textContent).input`), patch);
      await verifyFiles({ run, click, check, capture, directory });
      await verifyFilePreviews({ run, click, check, capture, directory });
      await verifyChatNavigation({ run, click, check, capture, send, reply,
        resume: model.followup.resume, resumeBad: model.badFollowup.resume,
        resumeGuide: model.guidance.resume, resumeGuided: model.guided.resume, requestCount: () => model.requests,
        messageLink: model.messageLink, messageLinkRequests: () => model.messageLinkRequests });
      await verifyTerminal({ run, click, check, capture, directory });
      const beforeSide = await state();
      await click('#tool-chat');
      await check('temporary chat opens with its own composer and autofocus', `
        q('.side-chat-empty h2')?.textContent === '侧边聊天' &&
        q('#side-prompt:enabled') === document.activeElement &&
        q('.side-chat-composer #side-send')?.getBoundingClientRect().width === 28 &&
        q('.side-chat-model')?.textContent === 'controlled' && q('.side-chat-disclaimer')?.checkVisibility()
      `);
      await checkComposerEdges('main composer aligns while the right panel is open');
      await run("input('#side-prompt', '独立侧聊')");
      await check('side message ready', "q('#side-send:enabled')");
      await click('#side-send');
      await check('temporary chat reply', `q('#side-prompt:enabled') && !q('.side-chat-empty') &&
        q('[data-chat-variant=side] .chat-group--user .chat-author')?.textContent === 'You' &&
        q('[data-chat-variant=side] .chat-group--assistant .chat-author')?.textContent === 'controlled' &&
        q('[data-chat-variant=side] table') && !q('[data-chat-variant=side] .chat-minimap')`);
      await run("input('#side-prompt', '独立侧聊')");
      await click('#side-send');
      await check('temporary chat has independent minimap', `q('#side-prompt:enabled') &&
        q('[data-chat-variant=side] .chat-minimap__item:nth-child(2)[aria-current=true]')`);
      await capture('desktop-side-chat.png');
      assert.deepEqual((await state()).messages, beforeSide.messages);
      await click('#panel-hide');
      await check('collapsed right panel', "!q('[data-testid=right-workspace]') && !q('#side-prompt').checkVisibility()");
      await click('[data-testid=toggle-workspace]');
      await check('restored right panel', "q('#side-prompt')?.checkVisibility() && q('.side-chat .chat-group--user')");
      await click('#panel-home');
      await check('chat kept in tab', "q('#tool-chat') && !q('#side-prompt').checkVisibility()");
      await click('#tool-chat');
      await check('side history and input focus restored', "q('.side-chat .chat-group--user')?.checkVisibility() && document.activeElement === q('#side-prompt')");
      await click('#panel-close');
      await check('temporary chat closed', "q('#tool-chat') && !q('#side-prompt')");
      for (let i = 0; i < 100 && readdirSync(harness).some(name => name.startsWith('side-')); i++) await delay(100);
      assert.ok(!readdirSync(harness).some(name => name.startsWith('side-')));
      await verifyPermissions({ run, click, check, send, reply, capture, folder, shellTool });
      await verifySandboxSettings({ run, click, check, send, reply, capture, folder });
      const saved = await state();
      const requests = model.requests;
      await restart();
      const reopened = await state();
      assert.equal(model.requests, requests);
      assert.equal(reopened.sessionId, connected.sessionId);
      assert.deepEqual(reopened.messages, saved.messages);
      assert.equal(reopened.permissionMode, PermissionMode.Full);
      assert.ok(!reopened.approval);
      assert.equal(readFileSync(target, 'utf8'), proposal.content);
      await click('#chat-expand');
      await check('reopened history rebuilds the original diff and write preview',
        `chat('[data-message-id="${editedTool}"] .file-line[data-sign="-"] code')?.textContent.includes('三件') &&
        chat('[data-message-id="${editedTool}"] .file-line[data-sign="+"] code')?.textContent.includes('四件') &&
        chat('[data-message-id="${writtenTool}"] [data-preview-kind=write] pre')?.textContent === ${JSON.stringify(proposal.content)}`);
      await click('#chat-expand');
      const officeDelivery = '交付文档.docx';
      const invalidTextDelivery = '交付旧编码.txt';
      const delivered = ['交付 100%#L24.md', '附录甲.txt', '附录乙.txt', officeDelivery, invalidTextDelivery];
      for (const path of delivered) writeFileSync(resolve(folder, path), path === invalidTextDelivery
        ? Buffer.from([0xc0, 0x00]) : '# 交付验收\n文件内容');
      const summaryTurns = reopened.messages.filter(row => row.role === 'user').length;
      const outputs = delivered.map(path => ({ path, ...(path === delivered[0] && { description: '用于交付验收的说明' }) }));
      await send('browser-test ' + JSON.stringify({ name: 'present', args: { files: outputs } }));
      assert.equal(await reply(summaryTurns + 1), '已收到工具结果');
      assert.ok(model.fileResult.includes(delivered[0]));
      const fileTab = '[data-file-tab="' + delivered[0] + '"][data-selected=true]';
      const deliveryCard = (path: string) => '.chat-delivery-cards button[data-delivery-path="' + path + '"]';
      const mediaCard = deliveryCard(delivered[0]);
      await check('explicit delivery uses a single open action and the matching file icon', `
        q(${JSON.stringify(mediaCard)})?.querySelector('[data-file-icon-kind=markdown]') &&
        q(${JSON.stringify(mediaCard)})?.querySelector('.chat-file-open') &&
        q(${JSON.stringify(mediaCard)})?.querySelector('.chat-file-name')?.textContent === ${JSON.stringify(delivered[0])} &&
        Array.from(document.querySelectorAll('.chat-delivery-cards .chat-delivery-file'))
          .every(card => card.matches('button[draggable=true]') && !card.querySelector('button'))
      `);
      await run('q(' + JSON.stringify(mediaCard) + ").scrollIntoView({ block: 'center' })");
      await capture('desktop-delivery-card.png');
      await click(mediaCard);
      await check('delivery card loads the original Markdown file', `q(${JSON.stringify(fileTab)}) &&
        q('.file-content:not([hidden]) #file-markdown h1')?.textContent === '交付验收'`);
      writeFileSync(resolve(folder, delivered[0]), '# 更新后的交付件\n外部修改后的内容');
      await click(mediaCard);
      await check('reopening a delivered file refreshes its existing preview', `q(${JSON.stringify(fileTab)}) &&
        document.querySelectorAll('[data-file-tab="${delivered[0]}"]').length === 1 &&
        q('.file-content:not([hidden]) #file-markdown h1')?.textContent === '更新后的交付件'`);
      await click('#panel-close');
      await click('#chat-summary-toggle');
      await check('summary lists the first three real deliverables and omits edit-only files', `
        JSON.stringify(Array.from(document.querySelectorAll('#chat-summary [aria-labelledby=chat-summary-deliverables] .session-summary-file > span'), el => el.textContent)) ===
          ${JSON.stringify(JSON.stringify(delivered.slice(0, 3)))} &&
        Array.from(document.querySelectorAll('#chat-summary button'), el => el.title).every(path => path !== ${JSON.stringify(proposal.path)}) &&
        q('#chat-summary [aria-labelledby=chat-summary-deliverables] > button')?.textContent === '查看全部' &&
        q('#chat-summary .session-summary-file > span')?.title.includes('用于交付验收的说明') &&
        [...document.querySelectorAll('#chat-summary .session-summary-file')].every(row => row.childElementCount === 1) &&
        !q('#chat-summary-subtasks')
      `);
      await run("q('.room').style.maxWidth = '360px'");
      try {
        await check('summary fits in a narrow conversation beside the right sidebar', `(() => {
          const room = q('.room').getBoundingClientRect();
          const summary = q('#chat-summary').getBoundingClientRect();
          return summary.width > 160 && summary.left >= room.left && summary.right <= room.right;
        })()`);
      } finally { await run("q('.room').style.removeProperty('max-width')"); }
      await capture('desktop-summary-deliverables.png');
      await click('#chat-summary [aria-labelledby=chat-summary-deliverables] > button');
      await check('view all opens a separate right sidebar tab', `
        q('[data-panel-tab=deliverables][aria-selected=true]') &&
        document.querySelectorAll('[data-tool=deliverables] .session-summary-files li').length === ${delivered.length} &&
        [...document.querySelectorAll('[data-tool=deliverables] .session-summary-file')].every(row => row.childElementCount === 1)
      `);
      await click('[data-tool=deliverables] button[title="' + delivered[0] + '"]');
      await check('summary deliverable loads the same preview', `q(${JSON.stringify(fileTab)}) &&
        q('.file-content:not([hidden]) #file-markdown h1')?.textContent === '更新后的交付件'`);
      await click('#panel-close');

      const originalOpenDelivery = shell.openPath;
      const systemDeliveries: string[] = [];
      shell.openPath = async path => { systemDeliveries.push(path); return ''; };
      try {
        await click('[data-tool=deliverables] button[title="' + officeDelivery + '"]');
        await click(deliveryCard(invalidTextDelivery));
        for (let retry = 0; retry < 100 && systemDeliveries.length < 2; retry++) await delay(50);
        assert.deepEqual(systemDeliveries.toSorted(),
          [resolve(folderPath, officeDelivery), resolve(folderPath, invalidTextDelivery)].toSorted());
        await check('system fallback does not add unsupported preview tabs', `
          q('[data-panel-tab=deliverables][aria-selected=true]') &&
          !q('[data-file-tab="${officeDelivery}"], [data-file-tab="${invalidTextDelivery}"]')
        `);
        unlinkSync(resolve(folder, delivered[2]));
        await click(deliveryCard(delivered[2]));
        await check('missing delivery shows a file error without handing it to the system',
          "q('.app-toast [role=alert]')?.textContent === '操作未完成，请检查运行状态。'");
        assert.equal(systemDeliveries.length, 2);
      } finally { shell.openPath = originalOpenDelivery; }

      await send('验证摘要中的子任务');
      await check('official local child appears during execution', `(await window.harness.state()).subtasks?.some(
        task => task.label === '核对交付件' && task.status === 'running')`);
      if (await run<boolean>("!!q('[data-testid=right-workspace]')")) await click('#panel-hide');
      await click('#chat-summary-toggle');
      await check('summary only shows the nonzero running count and a native task avatar', `
        q('#chat-summary-subtask-counts')?.textContent.trim() === '1 运行中' &&
        q('#chat-summary-open-subtasks [data-subagent-icon]')`);
      await click('#chat-summary-open-subtasks');
      const childList = '[data-tool=subtasks]';
      const childDetail = '[data-tool=subtask]';
      const childTitle = 'button:has([title="核对交付件"])';
      await check('running child list opens the right sidebar with label, icon and status', `
        q('[data-panel-tab=subtasks][aria-selected=true]') &&
        q('${childList} li[data-status=running] .subtask-status')?.textContent === '运行中' &&
        q('${childList} li[data-status=running] [data-subagent-icon]')`);
      try {
        await click(`${childList} ${childTitle}`);
        await check('child opens in a separate tab using the shared message renderer and composer', `
          q('[data-panel-tab=subtask][aria-selected=true]') && q('[data-panel-tab=subtasks]') &&
          q('${childDetail} [data-chat-variant=subtask] .chat-group--user')?.textContent.includes('执行验收子任务') &&
          q('${childDetail} .chat-group--user .chat-author')?.textContent === '主会话' &&
          q('${childDetail} .input-box #subtask-prompt.composer-input') && q('#subtask-stop button') &&
          !q('${childDetail} .chat-fork, #subtask-send') &&
          (await window.harness.state()).sessionId === ${JSON.stringify(connected.sessionId)}`);
        await click('[data-panel-tab=subtasks]');
        await check('switching tabs unmounts the live child detail', `!q('${childDetail}')`);
        await click('[data-panel-tab=subtask]');
        await check('the selected child can be reopened while running',
          `q('${childDetail} .chat-group--user')?.textContent.includes('执行验收子任务')`);
        model.childTool.resume();
        await check('open child detail shows live tool and reasoning through the shared renderer', `
          q('${childDetail} [data-tool-identity]') &&
          q('${childDetail} .chat-group--streaming-thinking [data-thinking-body]')?.textContent.includes('子任务核实了文件内容')`);
        model.child.resume();
        assert.equal(await reply(summaryTurns + 2), '已收到工具结果');
        assert.ok(model.fileResult.includes('核对完毕'));
        await check('open child detail shows completed status and rendered final Markdown', `
          q('${childDetail} .subtask-header[data-status=completed]') &&
          q('${childDetail} .chat-group--assistant strong')?.textContent === '核对完毕'`);
        await capture('desktop-subtask-conversation.png');
        await click('#panel-close');
        await check('closing detail restores the task list and removes its chat', `
          q('[data-panel-tab=subtasks][aria-selected=true]') && !q('${childDetail} [data-chat]') &&
          q('${childList} li[data-status=completed] .subtask-status')?.textContent === '已完成'`);
      } finally { model.childTool.resume(); model.child.resume(); }
      await capture('desktop-summary-subtasks.png');
      await click('#panel-close');
      await send('验证摘要图标上限');
      assert.equal(await reply(summaryTurns + 3), '已收到工具结果');
      await click('#chat-summary-toggle');
      await check('the summary caps avatars at three and keeps failed tasks in the counts', `
        q('#chat-summary-subtask-counts')?.textContent.trim() === '1 失败、3 完成' &&
        document.querySelectorAll('#chat-summary-open-subtasks [data-subagent-icon]').length === 3`);
      await capture('desktop-summary-subtask-counts.png');
      await click('#chat-summary-open-subtasks');
      await check('list shows every avatar and the real failure state', `
        document.querySelectorAll('${childList} li [data-subagent-icon]').length === 4 &&
        q('${childList} li[data-status=failed] .subtask-status')?.textContent === '已失败'`);
      await click(`${childList} li[data-status=failed] button`);
      await check('failed child opens its own history without showing the prior child', `
        q('${childDetail} .subtask-header[data-status=failed] h2')?.textContent === '故意失败' &&
        q('${childDetail} .chat-group--user')?.textContent.includes('验收更多子任务 故意失败') &&
        !q('${childDetail} .chat-group--user')?.textContent.includes('执行验收子任务')`);
      const requestsWithSummary = model.requests;
      await restart();
      await check('summary records rebuild without repeating work', `
        q('#prompt:enabled') && (await window.harness.state()).subtasks?.some(
          task => task.label === '核对交付件' && task.status === 'completed') &&
        q(${JSON.stringify(mediaCard)})
      `);
      await click('#chat-summary-toggle');
      await click('#chat-summary-open-subtasks');
      await click(`${childList} ${childTitle}`);
      await check('subtask transcript reopens from native history after restart', `
        q('${childDetail} .chat-group--assistant strong')?.textContent === '核对完毕'`);
      await click(`${childDetail} .completed-process > summary`);
      await click(`${childDetail} .process-summary-group > summary`);
      await click(`${childDetail} [data-tool-identity] > summary`);
      await check('reopened child can expand the original tool result', `
        q('${childDetail} [data-tool-identity] summary strong')?.textContent === 'read' &&
        q('${childDetail} .process-summary__tool-result')?.textContent.includes('备货数量为四件')`);
      assert.equal(model.requests, requestsWithSummary, 'Reopening history must not repeat child execution or file delivery');
      await run("input('#subtask-prompt', '补充核对原记录')");
      await click('[data-panel-tab=subtasks]');
      await click('[data-panel-tab=subtask]');
      await check('the child draft is retained independently of the main composer', `
        q('#subtask-prompt')?.value === '补充核对原记录' && q('#prompt')?.value === '' &&
        q('#subtask-send button:enabled')`);
      try {
        await run("q('#subtask-prompt').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))");
        await check('follow-up resumes the original child and authors the human prompt separately', `
          [...document.querySelectorAll('${childDetail} .chat-group--user')].at(-1)?.querySelector('.chat-author')?.textContent === 'You' &&
          q('${childDetail} .chat-group--streaming-thinking [data-thinking-body]')?.textContent.includes('正在复查原记录') &&
          !root.textContent.includes('补充核对原记录')`);
        const parent = JSON.stringify(connected.sessionId);
        await run(`window.harness.manage(${parent}, ${parent}, { type: 'pin', pinned: true })`);
        await check('pinning the parent leaves the child running', `(await window.harness.state()).sessions?.some(
          row => row.id === ${parent} && row.pinned) && q('${childDetail} .subtask-header[data-status=running]')`);
        await run(`window.harness.manage(${parent}, ${parent}, { type: 'pin', pinned: false })`);
        await click('[data-panel-tab=subtasks]');
      } finally { model.childFollowup.resume(); }
      await check('native child settles while hidden and reports to the same main conversation', `
        q('${childList} li[data-status=completed] ${childTitle}') &&
        [...root.querySelectorAll('.chat-group--user .chat-author')].at(-1)?.textContent === '子智能体' &&
        root.textContent.includes('主会话已收到子智能体结果') && q('#send button') &&
        (await window.harness.state()).sessionId === ${JSON.stringify(connected.sessionId)}`);
      await click('[data-panel-tab=subtask]');
      await check('the original child displays the accepted follow-up and its answer on reopen', `
        [...document.querySelectorAll('${childDetail} .chat-group--assistant strong')].at(-1)?.textContent === '已补充核对' &&
        q('#subtask-prompt')?.value === ''`);
      await capture('desktop-subtask-followup.png');
      await run("input('#subtask-prompt', '测试停止子智能体')");
      await click('#subtask-send button');
      await check('stop targets a running follow-up', `
        q('#subtask-stop button:enabled') && q('${childDetail} .chat-group--streaming-thinking [data-thinking-body]')?.textContent.includes('等待停止子智能体')`);
      await click('#subtask-stop button');
      await check('the native terminal confirms the child stop', `
        q('${childDetail} .subtask-header[data-status=stopped]') && q('#subtask-send button') && q('#send button') &&
        [...root.querySelectorAll('.chat-group--user')].at(-1)?.textContent.includes('子智能体已停止') &&
        [...root.querySelectorAll('.chat-group--assistant')].at(-1)?.textContent.includes('主会话已收到子智能体结果')`);
      await click('#panel-close');
      await click('#panel-close');
      await verifyAssistantMedia({ run, click, check, send, reply, capture, workspace: folder });
      await verifyWorktrees({ run, click, check, capture, directory });
      const requestsBeforeRestoringWorkspace = model.requests;
      await check('working folder action available', "q('#chat-workspace:enabled') && !q('#pending-approval')");
      await click('#chat-workspace');
      await check('restore the default working folder', "q('#workspace-picker #use-default-workspace:enabled')");
      await click('#use-default-workspace');
      await check('default folder restores only its original chat', `q('#prompt:enabled') && q('#chat-workspace:enabled') &&
        (await window.harness.state()).sessionId === ${JSON.stringify(startup.sessionId)} &&
        root?.querySelectorAll('.chat-group--user').length === 1`);
      assert.equal((await state()).permissionMode, PermissionMode.Workspace);
      await click('#chat-workspace');
      await check('recent custom folder is available from the default workspace', `${recentFolder}?.checkVisibility()`);
      await run(`${recentFolder}.click()`);
      await check('recent folder restores its own conversation', `!q('#workspace-picker') && q('#chat-workspace:enabled') &&
        q('#workspace-badge')?.title === ${JSON.stringify(folderPath)} &&
        (await window.harness.state()).sessionId === ${JSON.stringify(connected.sessionId)}`);
      const parentId = connected.sessionId;
      const childId = (await state()).subtasks?.find(task => task.label === '核对交付件')?.id;
      assert.ok(childId);
      const workspaceCursor = readdirSync(profiles).map(name => resolve(profiles, name, 'active.json'))
        .find(file => existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).sessionId === parentId);
      assert.ok(workspaceCursor);
      const logs = resolve(workspaceCursor, '..', 'sessions');
      const stored = (id: string) => readdirSync(logs, { recursive: true, withFileTypes: true })
        .some(entry => entry.isDirectory() && entry.name === id);
      assert.ok(stored(parentId) && stored(childId));

      const parentRow = `[data-session-id="${parentId}"]`;
      await openSessionMenu(check, parentRow);
      await click('#duplicate-chat');
      await check('the duplicate has its own conversation without inherited subtasks', `
        q('#prompt:enabled') && (await window.harness.state()).sessionId !== ${JSON.stringify(parentId)} &&
        root?.textContent.includes('验证摘要中的子任务') && !(await window.harness.state()).subtasks?.length`);
      const copyId = (await state()).sessionId;
      assert.ok(stored(copyId));
      assert.equal(await run(`window.harness.subtaskView({ action: 'open', sessionId: ${JSON.stringify(copyId)},
        watchId: crypto.randomUUID(), childId: ${JSON.stringify(childId)} })`), false,
      'a fork cannot access the source conversation’s child');

      await click(parentRow);
      await check('select the subtask owner for deletion', `q('#prompt:enabled') &&
        (await window.harness.state()).sessionId === ${JSON.stringify(parentId)}`);
      await openSessionMenu(check, parentRow);
      await click('#delete-chat');
      await click('#session-delete-dialog .chat-delete');
      await check('the duplicate opens after the owner is deleted', `q('#prompt:enabled') &&
        !q(${JSON.stringify(parentRow)}) && (await window.harness.state()).sessionId === ${JSON.stringify(copyId)} &&
        root?.textContent.includes('验证摘要中的子任务')`);
      for (let i = 0; i < 100 && (stored(parentId) || stored(childId)); i++) await delay(50);
      assert.equal(stored(parentId), false, 'the original conversation must be removed');
      assert.equal(stored(childId), false, 'the owned child session must be removed with its parent');
      assert.ok(stored(copyId));
      await click('#chat-workspace');
      await check('disconnect working folder', "q('#workspace-picker #disconnect-workspace:enabled')");
      await click('#disconnect-workspace');
      await check('original chat', `q('#prompt:enabled') && !q('#workspace-picker') && !(await window.harness.modelInfo()).workspace &&
        root?.querySelectorAll('.chat-group--user').length === 10`);
      const disconnected = await state();
      assert.equal(disconnected.sessionId, original.sessionId);
      assert.deepEqual(disconnected.messages, original.messages);
      assert.equal(disconnected.permissionMode, PermissionMode.Workspace);
      assert.deepEqual(disconnected.registeredTools?.toSorted(), [...diagramTools, ...standardTools].toSorted());
      assert.equal(model.requests, requestsBeforeRestoringWorkspace, 'Restoring a working folder must not replay actions');
      await send('断开工作目录后继续');
      assert.equal(await reply(11), report);
      assert.deepEqual(model.tools.toSorted(), [...diagramTools, ...standardTools].toSorted());
      await verifyManagement({ run, click, check, send, reply, restart, directory, capture });
      await run(`window.harness.runtimeSettings({developerTools: ${originalCodingView}})`);
      await check('restore the original coding view before testing runtime defaults',
        `q('#prompt:enabled') && (await window.harness.state()).preset?.developerTools === ${originalCodingView}`, 60_000);
      await verifyModels({ run, click, check, directory, restart, capture });
      await openBuiltinPlugins();
      await check('browser preference persisted', "q('[data-plugin-id=browser-control] [role=switch]:enabled[aria-checked=false]')");
      await click('[data-plugin-id=browser-control] [role=switch]');
      await check('register browser plugin', "q('[data-plugin-id=browser-control][data-registered=true] [role=switch]:enabled[aria-checked=true]')");
      await click('#nav-home');
      await check('ready for browser session', "q('#new-session:enabled')");
      await click('#new-session');
      await check('new browser session', "q('#prompt:enabled') && !root && q('#launch-url')");
      await verifyProxy({ run, click, check, send, reply, capture });
      await verifyMcpOAuth({ run, click, check, send, reply, restart, capture, directory });
      await verifyDrawing({ run, click, check, send, reply, capture, directory });
      if (process.platform === 'win32') {
        assert.ok(!(await state()).registeredTools?.includes('cua'));
        const computerTool = async (method: string, params = {}) => {
          await send('browser-test ' + JSON.stringify({ name: 'cua', args: { method, params } }));
          await check('official computer consent for ' + method, `
            q('#pending-approval')?.checkVisibility() && q('#allow-once:enabled') &&
            (await window.harness.state()).approval?.kind === 'computer'`);
        };
        await openBuiltinPlugins();
        await enableComputerFromCard();
        await click('#nav-home');
        await computerTool('listApps');
        await capture('desktop-computer-approval.png');
        await click('#deny-once');
        await reply(1);
        let result = (await state()).messages.at(-2);
        assert.ok(result?.toolName === 'cua' && result.isError, result?.text);

        await computerTool('getCapabilities');
        await click('#allow-once');
        await reply(2);
        result = (await state()).messages.at(-2);
        assert.ok(result?.toolName === 'cua' && !result.isError && result.text.includes('windows'), result?.text);

        const fixture = resolve(directory, 'cua-test-app.exe');
        copyFileSync(resolve(process.env.SystemRoot!, 'System32/where.exe'), fixture);
        await computerTool('getApp', { selector: fixture });
        await click('#allow-once');
        await check('the official app consent needs a second decision', `
          q('#allow-once:enabled')?.textContent === '允许本会话' &&
          (await window.harness.state()).approval?.scope === 'application'`);
        await click('#deny-once');
        await reply(3);
        result = (await state()).messages.at(-2);
        assert.ok(result?.toolName === 'cua' && result.isError && result.text.includes('APP_ACCESS_DENIED'), result?.text);

        await send('browser-test ' + JSON.stringify({ name: 'cua', args: { method: 'getApp', params: { selector: process.execPath } } }));
        await reply(4);
        result = (await state()).messages.at(-2);
        assert.ok(result?.toolName === 'cua' && result.isError && result.text.includes('COMPUTER_TARGET_EXCLUDED'), result?.text);

        await computerTool('listApps');
        await click('#stop button');
        await check('stop clears pending official computer approval', `
          !q('#pending-approval') && q('#prompt:enabled') && (await window.harness.state()).outcome === 'aborted'`);
        await disableComputerFromGlobalSettings();
        await openBuiltinPlugins();
        await verifyComputerDisabledOnCard();
        await click('#nav-home');
        await click('#new-session');
        await check('leave computer session', "q('#prompt:enabled') && !root");
      }
      await verifyMessageWebpages();
      await verifyBrowserTools({ run, click, check, send, reply, capture });
      await verifyBrowserFileTools({ run, click, check, send, reply, capture }, resolve(directory, 'workspace'));
      await verifyAssistants({ run, click, check, send, reply, restart, capture });
      await verifySchedules({ run, click, check, capture, reply, restart, profiles, releaseManualRun: model.manualSchedule.resume });
      await openBuiltinPlugins();
      await click(ask);
      await check('question tool available for the running conversation test',
        "q('" + ask + "[aria-checked=true]:enabled') && (await window.harness.state()).registeredTools?.includes('ask_user_question')");
      await click('#nav-home');
      await verifyMessageHistory({ run, click, check, send, reply, restart, requestCount: () => model.requests,
        pointer: win.webContents.debugger, capture });
      await openBuiltinPlugins();
      const checklist = '[data-plugin-id=task-checklist] [role=switch]';
      await check('official checklist is available but not enabled', "q('" + checklist + "[aria-checked=false]:enabled')");
      const beforeChecklist = (await state()).sessionId;
      await click(checklist);
      await check('official checklist mounted', "q('" + checklist + "[aria-checked=true]:enabled') && " +
        "(await window.harness.state()).registeredTools?.includes('todo_write')");
      assert.equal((await state()).sessionId, beforeChecklist);
      await click('#nav-home');
      await send('验证官方任务清单');
      await check('official checklist result', "q('#prompt:enabled') && (await window.harness.state()).outcome === 'completed' && " +
        "(await window.harness.state()).messages.some(row => row.toolName === 'todo_write' && !row.isError && row.text.includes('1 in progress'))");
      await click('#chat-summary-toggle');
      await check('summary task progress uses the latest native checklist with its actual statuses', `
        q('.session-summary-progress li[data-status=completed]')?.textContent.includes('核对插件布局') &&
        q('.session-summary-progress li[data-status=in_progress]')?.textContent.includes('运行验收') &&
        q('#chat-summary-progress small')?.textContent === '1/2'
      `);
      await capture('desktop-summary-progress.png');
      await click('#chat-summary button[aria-label=关闭摘要]');
      const checklistTurns = (await state()).messages.filter(row => row.role === 'user').length;
      await send('开始下一轮验收');
      await reply(checklistTurns + 1);
      await click('#chat-summary-toggle');
      await check('a new native turn clears the completed checklist from the summary',
        "q('#chat-summary[role=dialog]') && !q('#chat-summary-progress') && !(await window.harness.state()).taskProgress?.length");
      await click('#chat-summary button[aria-label=关闭摘要]');
      await openBuiltinPlugins();
      await click(checklist);
      await check('official checklist removed', "q('" + checklist + "[aria-checked=false]:enabled') && " +
        "!(await window.harness.state()).registeredTools?.includes('todo_write')");
      assert.equal((await state()).sessionId, beforeChecklist);
      await click('#nav-home');
      await click('#new-session');
      await check('empty chat for streaming burst', "q('#prompt:enabled') && !root");
      await run(`(() => {
        window.burstSnapshots = 0;
        window.stopBurstCounting = window.harness.subscribe(state => {
          if (state.status === 'running' && state.messages.some(row => row.role === 'assistant' && row.text.startsWith('流式片段')))
            window.burstSnapshots++;
        });
      })()`);
      try {
        await send('验证密集的流式回复');
        await check('live stream delivered every fragment',
          "chat('.chat-group--streaming .chat-bubble__text')?.textContent?.trim() === " + JSON.stringify(burstReply));
        const snapshots = await run<number>('window.burstSnapshots');
        assert.ok(snapshots > 0 && snapshots <= 24, `Expected coalesced updates for ${burstFragments} fragments, got ${snapshots}`);
        console.info(`[DesktopVerify] Streamed ${burstFragments} fragments in ${snapshots} live snapshots`);
      } finally {
        await run('window.stopBurstCounting()');
        model.burst.resume();
      }
      assert.equal(await reply(1), burstReply);

      const { name, description, body } = filesystemSkill;
      assert.ok(!(await state()).discoveredSkills?.some(skill => skill.name === name));
      const skill = resolve(directory, 'agent-skills', name);
      mkdirSync(skill, { recursive: true });
      writeFileSync(resolve(skill, 'SKILL.md'), ['---', 'name: ' + name, 'description: ' + description, '---', '', body, ''].join('\n'));
      await click('#new-session');
      await check('fresh conversation discovers a skill written to the local directory',
        `q('#prompt:enabled') && !root && (await window.harness.state()).discoveredSkills?.some(skill => skill.name === '${name}')`);
      await click('#nav-plugins');
      await click('#plugin-tab-skill');
      const discoveredCard = `[data-plugin-id="local-skill-${name}"][data-plugin-source=local]`;
      await check('discovered and imported skills have separate controls',
        `q('${discoveredCard} h3')?.textContent === '${name}' && !q('${discoveredCard} [role=switch]') && q('#import-skill:enabled')`);
      await click(discoveredCard + ' .plugin-hub-card-opener');
      await check('discovered skill shows metadata without install or removal controls',
        `q('.plugin-hub-detail[open] .plugin-hub-detail-description')?.textContent === '${description}' && !q('.plugin-hub-detail[open] footer')`);
      await click('.plugin-hub-detail[open] header button');
      await click('#nav-home');
      await send('验证本机技能');
      assert.equal(await reply(1), '已收到工具结果');
      assert.ok(model.fileResult.includes(body));
      await verifyTitles(model);
      await click('#new-session:enabled');
      await check('new conversation for local fetch verification', "q('#prompt:enabled') && !root");
      await verifyDirectFetch(model);
      await verifyContextCompaction();
      await verifyModelContextSettings(model);
      await click('#new-session:enabled');
      await check('new conversation for native goal verification', "q('#prompt:enabled') && !root");
      await verifyComposerGoalSubmission({ run, click, check });
    } else {
      const count = (await state()).messages.filter(row => row.role === 'thinking').length;
      console.info('[DesktopVerify] Local model returned ' + count + ' thinking segments');
    }
    console.info('[DesktopVerify] Passed ' + (live ? 'local model, multi-turn context' :
      'settings, sidebar, plugins, reasoning, tools, DSH questions, history, Markdown, Draw.io, workspace and approvals') +
      ', switching and restart');
  } catch (error) {
    await capture('desktop-failure.png');
    const result = await state();
    console.error('[DesktopVerify] ' + JSON.stringify({ status: result.status, outcome: result.outcome, failure: result.failure }));
    throw error;
  } finally {
    dialog.showOpenDialog = openDirectory;
    model?.close();
  }
}
