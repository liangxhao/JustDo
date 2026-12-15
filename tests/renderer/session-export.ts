import assert from 'node:assert/strict';

import { exportConversation } from '../../src/host/session/session-export.js';
import { Phase, type SessionView } from '../../src/shared/protocol.js';
import { SessionExportFormat } from '../../src/shared/cowork/session-export.js';

export async function verifySessionExportFormatting() {
  const title = '聊天 </title><script>no</script>';
  const rows: SessionView['messages'] = [
    { id: 'u', role: 'user', text: '**查看** ![网络图片](https://example.invalid/icon.png)',
      attachments: [{ name: '报告 <draft>.txt', mediaType: 'text/plain' }] },
    { id: 'r', role: 'thinking', text: '会话中的思考' },
    { id: 't', role: 'tool', toolName: 'read_file', text: '~~~\nresult',
      args: '{"path":"report.txt"}', callId: 'call-1', phase: Phase.Completed },
    { id: 'x', role: 'tool', toolName: 'mcp_custom', text: '未公开参数', callId: 'call-2', phase: Phase.Completed },
    { id: 'a', role: 'assistant', text: '<script>alert(1)</script>\n\n> 完成', model: '内部模型' },
  ];

  const markdown = await exportConversation(title, rows, 'zh');
  assert.equal(markdown.format, SessionExportFormat.Markdown);
  assert.match(markdown.content, /~~~~\n~~~\nresult\n~~~~/);

  const json = await exportConversation(title, rows, 'zh', SessionExportFormat.Json);
  assert.deepEqual(JSON.parse(json.content), { messages: [
    { role: 'user', content: rows[0].text + '\n[附件: 报告 <draft>.txt]' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call-1', type: 'function',
      function: { name: 'read_file', arguments: rows[2].args } }] },
    { role: 'tool', content: rows[2].text, tool_call_id: 'call-1' },
    { role: 'assistant', content: rows[4].text },
  ] });

  const page = await exportConversation(title, rows, 'zh', SessionExportFormat.Html);
  assert.match(page.content, /<title>聊天 &lt;\/title&gt;&lt;script&gt;no&lt;\/script&gt;<\/title>/);
  assert.match(page.content, /<strong>查看<\/strong>/);
  assert.match(page.content, /报告 &lt;draft&gt;\.txt/);
  assert.match(page.content, /<details><summary>工具 · read_file/);
  assert.match(page.content, /<footer>内部模型<\/footer>/);
  assert.match(page.content, /Content-Security-Policy" content="default-src 'none'/);
  assert.doesNotMatch(page.content, /<script|<img|<a\b|\ssrc=/i);
}
