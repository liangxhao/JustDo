import { sessionTitleRequestContent } from '../renderer/session-titles.ts';

export function replyToFixtureTitle(response, body) {
  const input = sessionTitleRequestContent(body.messages);
  if (input === undefined) return false;
  const [{ text }] = JSON.parse(input);
  const content = text.trim().replace(/\s+/gu, ' ').slice(0, 60);
  const chunk = (delta, finish_reason = null) => 'data: ' + JSON.stringify({
    id: 'fixture-title', object: 'chat.completion.chunk', model: body.model, created: 1,
    choices: [{ index: 0, delta, finish_reason }],
  }) + '\n\n';
  response.writeHead(200, { 'content-type': 'text/event-stream' })
    .end(chunk({ role: 'assistant', content }) + chunk({}, 'stop') + 'data: [DONE]\n\n');
  return true;
}
