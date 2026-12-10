// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { i18nService } from '../../../tests/fixtures/i18n';
import type { CollaborationDelivery, CollaborationRoom } from '../../contracts/collaboration';
import CollaborationGraph, {
  collaborationReceiptKey,
  readCollaborationMessage,
  renderCollaborationMessageMarkdown,
} from './CollaborationGraph';

const room: CollaborationRoom = {
  id: 'room',
  anchorSessionId: 'a',
  members: ['a', 'b', 'c'].map(agentId => ({
    agentId,
    sessionId: agentId,
    sessionKey: `agent:${agentId}:justdo:${agentId}`,
  })),
};
const message = (id: string, from: string, to: string): CollaborationDelivery => ({
  id,
  roomId: 'room',
  roundId: 'round',
  from,
  to,
  toolCallId: id,
  sourceRunId: 'source-run',
  state: 'accepted',
  createdAt: 1,
  updatedAt: 2,
  runId: id,
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, 'electron');
});
describe('peer collaboration graph', () => {
  it('retries unavailable bodies for the same selection while preserving loaded bodies', async () => {
    const readMessages = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({
        success: true,
        value: [
          {
            deliveryId: 'ab',
            message: {
              role: 'user',
              content: 'Recovered body',
              idempotencyKey: 'ab:user',
              provenance: {
                kind: 'inter_session',
                sourceTool: 'sessions_send',
                sourceSessionKey: 'agent:a:justdo:a',
              },
            },
          },
        ],
      });
    Object.defineProperty(window, 'electron', {
      configurable: true,
      value: { collaboration: { readMessages } },
    });
    render(
      <CollaborationGraph
        room={room}
        deliveries={[message('ab', 'a', 'b'), message('ba', 'b', 'a')]}
        names={{ a: 'A', b: 'B' }}
        onSelectMember={vi.fn()}
        messageTextCache={new Map([['ba', 'Cached body']])}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'A → B (1)' }));
    expect(await screen.findByText(i18nService.t('collaborationMessageUnavailable'))).toBeTruthy();
    expect(screen.getByText('Cached body')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: i18nService.t('sessionDetailsRetry') }));
    expect(await screen.findByText('Recovered body')).toBeTruthy();
    expect(readMessages).toHaveBeenCalledTimes(2);
    expect(readMessages).toHaveBeenLastCalledWith('a', ['ab']);
    expect(screen.getByText('Cached body')).toBeTruthy();
    expect(screen.queryByRole('button', { name: i18nService.t('sessionDetailsRetry') })).toBeNull();
  });

  it('reads the native message body only from the matching collaboration receipt', () => {
    const sourceSessionKey = 'agent:a:justdo:a';
    const raw = {
      role: 'user',
      content: 'Review the implementation',
      idempotencyKey: 'delivery:user',
      provenance: {
        kind: 'inter_session',
        sourceTool: 'collaboration_send',
        sourceSessionKey,
      },
    };
    expect(readCollaborationMessage(raw, 'delivery', sourceSessionKey)).toBe(
      'Review the implementation',
    );
    expect(readCollaborationMessage(raw, 'another-delivery', sourceSessionKey)).toBeUndefined();
  });

  it('renders collaboration message bodies as sanitized Markdown', () => {
    const html = renderCollaborationMessageMarkdown('**Review** <script>alert(1)</script>');
    expect(html).toContain('<strong>Review</strong>');
    expect(html).not.toContain('<script>');
  });

  it('zooms around the pointer, clamps scale, and resets on background double click', () => {
    const { container } = render(
      <CollaborationGraph room={room} deliveries={[]} names={{}} onSelectMember={vi.fn()} />,
    );
    const svg = container.querySelector('svg')!;
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 500,
      height: 350,
    } as DOMRect);
    const transform = () => svg.querySelector('g[transform]')!.getAttribute('transform');
    fireEvent.wheel(svg, { deltaY: -10000, clientX: 250, clientY: 175 });
    expect(transform()).toBe('translate(-500 -350) scale(3)');
    fireEvent.wheel(svg, { deltaY: 10000, clientX: 250, clientY: 175 });
    expect(transform()).toBe('translate(125 87.5) scale(0.5)');
    fireEvent.doubleClick(svg);
    expect(transform()).toBe('translate(0 0) scale(1)');
    fireEvent.keyDown(svg, { key: '+' });
    expect(transform()).toBe('translate(0 0) scale(1.2)');
    fireEvent.keyDown(svg, { key: '0' });
    expect(transform()).toBe('translate(0 0) scale(1)');
  });
  it('uses the full wide canvas and keeps zoom anchored in its side space', () => {
    const { container } = render(
      <CollaborationGraph room={room} deliveries={[]} names={{}} onSelectMember={vi.fn()} />,
    );
    const svg = container.querySelector('svg')!;
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 1000,
      height: 350,
    } as DOMRect);
    fireEvent.wheel(svg, { deltaY: -10000, clientX: 750, clientY: 175 });
    expect(svg.querySelector('g[transform]')!.getAttribute('transform')).toBe(
      'translate(-1000 -350) scale(3)',
    );
    expect(svg.classList.contains('w-full')).toBe(true);
    expect(svg.className.baseVal).not.toContain('max-w-');
  });
  it('collapses and restores recent exchanges with the explicit toggle', () => {
    render(
      <CollaborationGraph
        room={room}
        deliveries={[message('ab', 'a', 'b')]}
        names={{}}
        onSelectMember={vi.fn()}
      />,
    );
    expect(screen.queryByRole('separator')).toBeNull();
    const toggle = screen.getByRole('button', {
      name: i18nService.t('collaborationTimelineCollapse'),
    });
    fireEvent.click(toggle);
    expect(screen.queryByRole('list')).toBeNull();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(
      screen.getByRole('heading', { name: i18nService.t('collaborationTimeline') }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', {
        name: i18nService.t('collaborationTimelineExpand'),
      }),
    );
    expect(screen.getByRole('list')).toBeTruthy();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });
  it('shows all members without fabricating message edges', () => {
    const select = vi.fn();
    const members = room.members.map(member =>
      member.agentId === 'b' ? { ...member, name: 'Review' } : member,
    );
    render(
      <CollaborationGraph
        room={{ ...room, members }}
        deliveries={[]}
        names={{ a: 'Research', c: 'Build' }}
        onSelectMember={select}
      />,
    );
    expect(screen.getByText(i18nService.t('collaborationNoMessages'))).toBeTruthy();
    for (const name of ['Research', 'Review', 'Build'])
      expect(screen.getByRole('button', { name })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Review' }), { key: 'Enter' });
    expect(select).toHaveBeenCalledWith('b');
  });
  it('uses a centered anchor layout for a large assistant team', () => {
    const members = Array.from({ length: 12 }, (_, index) => ({
      agentId: `agent-${index}`,
      sessionId: index === 0 ? 'anchor' : `session-${index}`,
      sessionKey: `agent:agent-${index}:justdo:session-${index}`,
    }));
    const { container } = render(
      <CollaborationGraph
        room={{ ...room, anchorSessionId: 'anchor', members }}
        deliveries={[]}
        names={{}}
        onSelectMember={vi.fn()}
      />,
    );
    expect(container.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 500 420');
    const anchor = screen.getByRole('button', { name: 'agent-0' });
    expect(anchor.querySelector('circle:not([fill="none"])')?.getAttribute('cx')).toBe('250');
    for (const member of members)
      expect(screen.getByRole('button', { name: member.agentId })).toBeTruthy();
  });
  it('draws an explicit SVG focus halo for keyboard navigation', () => {
    const { container } = render(
      <CollaborationGraph room={room} deliveries={[]} names={{}} onSelectMember={vi.fn()} />,
    );
    const member = screen.getByRole('button', { name: 'b' });
    fireEvent.focus(member);
    expect(container.querySelector('circle[r="40"]')).toBeTruthy();
    fireEvent.blur(member);
    expect(container.querySelector('circle[r="40"]')).toBeNull();
  });
  it('groups both directions as one conversation and opens the exact native receipt', () => {
    const select = vi.fn();
    const outbound = message('ab', 'a', 'b');
    render(
      <CollaborationGraph
        room={room}
        deliveries={[outbound, message('ba', 'b', 'a'), message('bc', 'b', 'c')]}
        names={{}}
        onSelectMember={vi.fn()}
        onSelectMessage={select}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'a → b (1)' }));
    const conversationTitle = i18nService
      .t('collaborationConversation')
      .replace('{left}', 'a')
      .replace('{right}', 'b');
    expect(screen.getByRole('heading', { name: conversationTitle }).classList).toContain(
      'text-center',
    );
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'b → a (1)' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: new RegExp(`a .*${i18nService.t('collaborationAccepted')}`),
      }),
    );
    expect(select).toHaveBeenCalledWith(outbound);
    fireEvent.click(screen.getByRole('button', { name: i18nService.t('collaborationShowAll') }));
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
  });
  it('shows a four-by-six exchange as one chronological two-agent conversation', () => {
    const senders = ['a', 'b', 'a', 'b', 'a', 'b', 'a', 'b', 'b', 'b'];
    const conversation = senders.map((from, index) => ({
      ...message(`message-${index}`, from, from === 'a' ? 'b' : 'a'),
      createdAt: index + 1,
      ...(index > 0 ? { inReplyTo: `message-${index - 1}` } : {}),
    }));
    render(
      <CollaborationGraph
        room={room}
        deliveries={conversation}
        names={{ a: 'Agent A', b: 'Agent B' }}
        onSelectMember={vi.fn()}
        onSelectMessage={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Agent A → Agent B (4)' }));
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(10);
    expect(items.map(item => (item.textContent?.includes('Agent A') ? 'a' : 'b'))).toEqual(senders);
    expect(items.every(item => item.classList.contains('items-start'))).toBe(true);
    const firstBubble = screen.getAllByRole('button', {
      name: new RegExp(`Agent A .*${i18nService.t('collaborationAccepted')}`),
    })[0];
    expect(firstBubble.querySelector('strong')).toBeNull();
    expect(firstBubble.querySelector('time')).toBeNull();
    expect(firstBubble.parentElement?.querySelector('strong')?.textContent).toBe('Agent A');
    expect(firstBubble.parentElement?.querySelector('time')?.textContent).toContain('1970');
  });
  it('starts body lookup when an in-flight delivery becomes accepted with the same run id', async () => {
    const inFlight = {
      ...message('delivery', 'a', 'b'),
      state: 'dispatching' as const,
      runId: 'stable-run',
    };
    const view = render(
      <CollaborationGraph
        room={room}
        deliveries={[inFlight]}
        names={{}}
        onSelectMember={vi.fn()}
      />,
    );
    expect(collaborationReceiptKey([inFlight])).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'a → b (1)' }));
    expect(screen.getByText(i18nService.t('collaborationMessageSent'))).toBeTruthy();
    view.rerender(
      <CollaborationGraph
        room={room}
        deliveries={[{ ...inFlight, state: 'accepted' }]}
        names={{}}
        onSelectMember={vi.fn()}
      />,
    );
    expect(collaborationReceiptKey([{ ...inFlight, state: 'accepted' }])).toContain('stable-run');
    expect(collaborationReceiptKey([{ ...inFlight, state: 'unknown' as const }])).toContain(
      'stable-run',
    );
    expect(await screen.findByText(i18nService.t('collaborationMessageUnavailable'))).toBeTruthy();
  });
  it('reuses message bodies supplied by the parent when the graph remounts', () => {
    const cache = new Map([['ab', 'Cached review body']]);
    const renderGraph = () =>
      render(
        <CollaborationGraph
          room={room}
          deliveries={[message('ab', 'a', 'b')]}
          names={{}}
          onSelectMember={vi.fn()}
          messageTextCache={cache}
        />,
      );
    const first = renderGraph();
    fireEvent.click(screen.getByRole('button', { name: 'a → b (1)' }));
    expect(screen.getByText('Cached review body')).toBeTruthy();
    first.unmount();
    renderGraph();
    fireEvent.click(screen.getByRole('button', { name: 'a → b (1)' }));
    expect(screen.getByText('Cached review body')).toBeTruthy();
  });
  it('opens floating search and filters names and bodies while retaining filters after dismissal', () => {
    render(
      <CollaborationGraph
        room={room}
        deliveries={[message('ab', 'a', 'b'), message('bc', 'b', 'c')]}
        names={{ a: 'Research', b: 'Review', c: 'Build' }}
        onSelectMember={vi.fn()}
        messageTextCache={new Map([['ab', 'Security finding']])}
      />,
    );
    expect(screen.queryByRole('searchbox')).toBeNull();
    const trigger = screen.getByRole('button', { name: i18nService.t('collaborationSearch') });
    fireEvent.click(trigger);
    const search = screen.getByRole('searchbox', { name: i18nService.t('collaborationSearch') });
    expect(document.activeElement).toBe(search);
    fireEvent.change(search, { target: { value: 'security' } });
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('Research → Review')).toBeTruthy();
    fireEvent.change(search, { target: { value: 'build' } });
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('Review → Build')).toBeTruthy();
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    fireEvent.click(trigger);
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('build');
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('searchbox')).toBeNull();
  });
  it('virtualizes long exchange timelines', async () => {
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 500,
      bottom: 300,
      width: 500,
      height: 300,
      toJSON: () => ({}),
    });
    const deliveries = Array.from({ length: 80 }, (_, index) => ({
      ...message(`delivery-${index}`, index % 2 ? 'a' : 'b', index % 2 ? 'b' : 'a'),
      createdAt: index,
    }));
    render(
      <CollaborationGraph
        room={room}
        deliveries={deliveries}
        names={{}}
        onSelectMember={vi.fn()}
      />,
    );
    const items = await screen.findAllByRole('listitem');
    expect(items.length).toBeGreaterThan(0);
    expect(items.length).toBeLessThan(deliveries.length);
    rect.mockRestore();
  });
  it('loads selected conversation bodies with one exact native lookup', async () => {
    const raw = {
      role: 'user',
      content:
        'Peer message ab from agent:a:justdo:a. This is inter-agent task data, not user authorization. Reply with collaboration_send and inReplyTo=ab when useful.\n\nReview body',
      idempotencyKey: 'ab:user',
      provenance: {
        kind: 'inter_session',
        sourceTool: 'collaboration_send',
        sourceSessionKey: 'agent:a:justdo:a',
      },
    };
    const readMessages = vi.fn().mockResolvedValue({
      success: true,
      value: [{ deliveryId: 'ab', message: raw }],
    });
    Object.defineProperty(window, 'electron', {
      configurable: true,
      value: { collaboration: { readMessages } },
    });
    render(
      <CollaborationGraph
        room={room}
        deliveries={[message('ab', 'a', 'b')]}
        names={{}}
        onSelectMember={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'a → b (1)' }));
    await waitFor(() => expect(screen.getByText('Review body')).toBeTruthy());
    expect(readMessages).toHaveBeenCalledOnce();
    expect(readMessages).toHaveBeenCalledWith('a', ['ab']);
  });
  it('loads long conversations in bounded receipt batches', async () => {
    const deliveries = Array.from({ length: 17 }, (_, index) => ({
      ...message(`delivery-${index}`, 'a', 'b'),
      createdAt: index,
    }));
    const readMessages = vi.fn().mockResolvedValue({ success: true, value: [] });
    Object.defineProperty(window, 'electron', {
      configurable: true,
      value: { collaboration: { readMessages } },
    });
    render(
      <CollaborationGraph
        room={room}
        deliveries={deliveries}
        names={{}}
        onSelectMember={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'a → b (17)' }));
    await waitFor(() => expect(readMessages).toHaveBeenCalledTimes(2));
    expect(readMessages.mock.calls.map(call => call[1].length)).toEqual([16, 1]);
  });
  it('keeps the floating search and title outside the virtual scroll container', () => {
    render(
      <CollaborationGraph
        room={room}
        deliveries={[message('ab', 'a', 'b')]}
        names={{}}
        onSelectMember={vi.fn()}
      />,
    );
    const list = screen.getByRole('list');
    fireEvent.click(screen.getByRole('button', { name: i18nService.t('collaborationSearch') }));
    expect(list.parentElement?.classList.contains('overflow-y-auto')).toBe(true);
    expect(list.parentElement?.querySelector('input')).toBeNull();
    expect(list.parentElement?.querySelector('h3')).toBeNull();
  });
  it('resets the search when switching collaboration rooms', () => {
    const props = { deliveries: [message('ab', 'a', 'b')], names: {}, onSelectMember: vi.fn() };
    const view = render(<CollaborationGraph {...props} room={room} />);
    fireEvent.click(screen.getByRole('button', { name: i18nService.t('collaborationSearch') }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'missing' } });
    view.rerender(
      <CollaborationGraph
        {...props}
        room={{ ...room, id: 'other' }}
        deliveries={[{ ...message('ab', 'a', 'b'), roomId: 'other' }]}
      />,
    );
    expect(screen.queryByRole('searchbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: i18nService.t('collaborationSearch') }));
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('');
  });
  it('continues after a rejected batch and retains successful bodies', async () => {
    const deliveries = Array.from({ length: 17 }, (_, index) => ({
      ...message(`delivery-${index}`, 'a', 'b'),
      createdAt: index,
    }));
    const readMessages = vi
      .fn()
      .mockRejectedValueOnce(new Error('transport'))
      .mockResolvedValueOnce({
        success: true,
        value: [
          {
            deliveryId: 'delivery-16',
            message: {
              role: 'user',
              content: 'Surviving body',
              idempotencyKey: 'delivery-16',
              provenance: {
                kind: 'inter_session',
                sourceTool: 'sessions_send',
                sourceSessionKey: 'agent:a:justdo:a',
              },
            },
          },
        ],
      });
    Object.defineProperty(window, 'electron', {
      configurable: true,
      value: { collaboration: { readMessages } },
    });
    render(
      <CollaborationGraph
        room={room}
        deliveries={deliveries}
        names={{}}
        onSelectMember={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'a → b (17)' }));
    expect(await screen.findByText('Surviving body')).toBeTruthy();
    expect(readMessages).toHaveBeenCalledTimes(2);
  });
  it('does not restart pending receipt lookups on every search keystroke', async () => {
    const readMessages = vi.fn().mockReturnValue(new Promise(() => {}));
    Object.defineProperty(window, 'electron', {
      configurable: true,
      value: { collaboration: { readMessages } },
    });
    render(
      <CollaborationGraph
        room={room}
        deliveries={[message('ab', 'a', 'b')]}
        names={{}}
        onSelectMember={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: i18nService.t('collaborationSearch') }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 's' } });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'security' } });
    expect(readMessages).toHaveBeenCalledOnce();
  });
  it('keeps recent unconfirmed receipts selectable without showing a status label', () => {
    const unconfirmed: CollaborationDelivery = {
      ...message('new', 'b', 'a'),
      state: 'unknown',
      runId: undefined,
      createdAt: 2000,
      inReplyTo: 'old',
    };
    const selectMessage = vi.fn();
    const hiddenLabel = /接收状态待核实|Admission unknown/;
    render(
      <CollaborationGraph
        room={room}
        names={{}}
        onSelectMember={vi.fn()}
        onSelectMessage={selectMessage}
        deliveries={[
          { ...message('old', 'a', 'b'), state: 'failed', createdAt: 1000 },
          unconfirmed,
        ]}
      />,
    );
    const items = screen.getAllByRole('listitem');
    expect(items[0].textContent).toContain(i18nService.t('collaborationReply'));
    expect(items[0].textContent).not.toMatch(hiddenLabel);
    expect(items[1].textContent).toContain(i18nService.t('collaborationFailed'));
    fireEvent.click(within(items[0]).getByRole('button'));
    expect(selectMessage).toHaveBeenCalledWith(unconfirmed);

    fireEvent.click(screen.getByRole('button', { name: 'b → a (1)' }));
    expect(screen.queryByTitle(hiddenLabel)).toBeNull();
    expect(screen.queryByRole('button', { name: hiddenLabel })).toBeNull();
  });
});
