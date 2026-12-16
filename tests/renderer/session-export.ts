import assert from 'node:assert/strict';

import { exportConversation, type ExportAttachmentResolver } from '../../src/host/session/session-export.js';
import { Phase, type SessionView } from '../../src/shared/protocol.js';
import { SessionExportFormat } from '../../src/shared/cowork/session-export.js';

export async function verifySessionExportFormatting() {
  const title = '聊天 </title><script>no</script>';
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3xkAAAAASUVORK5CYII=';
  const rows: SessionView['messages'] = [
    { id: 'u', role: 'user', text: '**查看** ![网络图片](https://example.invalid/icon.png) ![像素](' + png + ') ' +
      '![不允许矢量图](data:image/svg+xml;base64,PHN2Zy8+) ![无效数据](data:image/png;base64,YQ)',
      attachments: [{ name: '报告 <draft>.txt', mediaType: 'text/plain' }] },
    { id: 'r', role: 'thinking', text: '会话中的思考' },
    { id: 't', role: 'tool', toolName: 'read', text: '~~~\nresult',
      args: '{"file_path":"report.txt"}', callId: 'call-1', phase: Phase.Completed },
    { id: 'x', role: 'tool', toolName: 'mcp_custom', text: '未公开参数', callId: 'call-2', phase: Phase.Completed },
    { id: 'a', role: 'assistant', model: '内部模型', text: [
      '<script>alert(1)</script>',
      '',
      '查看 **https://example.invalid/a(b(c)d)e**（参考），继续。',
      '',
      '[本地](http://127.0.0.1:8000/) [私密](https://name:key@example.invalid/) [文件](file:///home/user/test.txt)',
      '',
      '<details open>',
      '<summary>**完成**</summary>',
      '',
      '- [x] 已完成',
      '',
      '$x^2$',
      '',
      '~~~js',
      'const result = 1;',
      '~~~',
      '</details>',
    ].join('\n') },
  ];

  const markdown = await exportConversation(title, rows, 'zh');
  assert.equal(markdown.format, SessionExportFormat.Markdown);
  assert.match(markdown.content, /~~~~\n~~~\nresult\n~~~~/);

  const json = await exportConversation(title, rows, 'zh', SessionExportFormat.Json);
  assert.deepEqual(JSON.parse(json.content), { messages: [
    { role: 'user', content: rows[0].text + '\n[附件: 报告 <draft>.txt]' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call-1', type: 'function',
      function: { name: 'read', arguments: rows[2].args } }] },
    { role: 'tool', content: rows[2].text, tool_call_id: 'call-1' },
    { role: 'assistant', content: rows[4].text },
  ] });

  const page = await exportConversation(title, rows, 'zh', SessionExportFormat.Html);
  assert.match(page.content, /<title>聊天 &lt;\/title&gt;&lt;script&gt;no&lt;\/script&gt;<\/title>/);
  assert.match(page.content, /<strong>查看<\/strong>/);
  assert.match(page.content, /报告 &lt;draft&gt;\.txt/);
  assert.match(page.content, /<details><summary>工具 · read/);
  assert.match(page.content, /<footer>内部模型<\/footer>/);
  assert.match(page.content, /Content-Security-Policy" content="default-src 'none'/);
  assert.match(page.content, /<strong><a href="https:\/\/example\.invalid\/a\(b\(c\)d\)e" target="_blank" rel="noopener noreferrer">[^<]+<\/a><\/strong>（参考），继续。/);
  assert.equal(page.content.match(/<a\b/g)?.length, 1);
  assert.match(page.content, /<details(?=[^>]*\bclass="markdown-disclosure")[^>]*\bopen>\s*<summary><strong>完成<\/strong><\/summary>/);
  assert.match(page.content, /<input(?=[^>]*\btype="checkbox")(?=[^>]*\bdisabled\b)/);
  assert.match(page.content, /<math\b/);
  assert.match(page.content, /<span class="hljs-keyword">const<\/span>/);
  assert.ok(page.content.includes(`<img class="inline-image" src="${png}" alt="像素" loading="lazy">`));
  assert.equal(page.content.match(/<img\b/g)?.length, 1);
  assert.match(page.content, /img-src data:;/);
  assert.doesNotMatch(page.content, /<script|\ssrc="(?:https?:|file:|data:image\/svg)/i);

  const attached: SessionView['messages'] = [
    { id: 'native-message', role: 'user', text: '已选附件', attachments: [
      { name: '图像.png', mediaType: 'image/png' }, { name: '报告 <draft>.txt', mediaType: 'text/plain' },
      { name: '旧地址.png', mediaType: 'image/png' },
    ] },
    { id: 'native-tool', role: 'tool', text: '已截图', browserScreenshot: { seq: 42, file: { name: '截图.png', mediaType: 'image/png' } } },
  ];
  const calls: [string | number, number][] = [];
  const attachments: ExportAttachmentResolver = async (id, index) => {
    calls.push([id, index]);
    const data = png.slice(png.indexOf(',') + 1);
    if (id === 42) return { name: '截图.png', mediaType: 'image/png', data };
    if (index === 0) return { name: '图像.png', mediaType: 'image/png', data };
    if (index === 1) return { name: '报告 <draft>.txt', mediaType: 'text/plain', data: '<script>只作文本保存</script>' };
    return { name: '与原生索引不一致.png', mediaType: 'image/png', data };
  };
  const files = await exportConversation(title, attached, 'zh', SessionExportFormat.Html, { attachments });
  assert.deepEqual(calls, [['native-message', 0], ['native-message', 1], ['native-message', 2], [42, 0]]);
  assert.ok(files.content.includes(`src="${png}" alt="图像.png"`));
  assert.ok(files.content.includes(`src="${png}" alt="截图.png"`));
  assert.ok(files.content.includes('download="报告 &lt;draft&gt;.txt"'));
  assert.ok(files.content.includes('data:text/plain;charset=utf-8;base64,' +
    Buffer.from('<script>只作文本保存</script>').toString('base64')));
  assert.match(files.content, /<li>旧地址\.png<\/li>/);
  assert.doesNotMatch(files.content, /<script|与原生索引不一致/);

  const many = Array.from({ length: 33 }, (_, index) => ({ name: `报告${index + 1}.txt`, mediaType: 'text/plain' as const }));
  let opened = 0;
  const limited = await exportConversation(title, [{ id: 'many', role: 'user', text: '', attachments: many }],
    'zh', SessionExportFormat.Html, { async attachments(_id, index) {
      opened++;
      return { ...many[index], data: '文本' };
    } });
  assert.equal(opened, 32);
  assert.match(limited.content, /<li>报告33\.txt<\/li>/);
}
