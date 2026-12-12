// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

import { i18nService } from '@/services/i18n';

import { QueuedInputCards } from './QueuedInputCards';

afterEach(cleanup);

test('renders ordered compact rows, attachment fallback and withdrawal without sending', async () => {
  let finish!: () => void;
  const withdraw = vi.fn(
    () =>
      new Promise<void>(resolve => {
        finish = resolve;
      }),
  );
  const { rerender } = render(
    <QueuedInputCards
      items={[
        { id: 'one', text: 'First queued message', canWithdraw: true },
        { id: 'two', text: '', canWithdraw: false },
      ]}
      onWithdraw={withdraw}
    />,
  );
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
  expect(screen.getByRole('status').classList.contains('sr-only')).toBe(true);
  expect(screen.getByText('First queued message').className).toContain('truncate');
  expect(screen.getByText(i18nService.t('coworkQueuedAttachment'))).toBeTruthy();
  const button = screen.getByRole('button', {
    name: i18nService.t('coworkQueueWithdraw'),
  }) as HTMLButtonElement;
  expect(button.textContent).toBe('');
  fireEvent.click(button);
  expect(withdraw).toHaveBeenCalledWith('one');
  expect(button.disabled).toBe(true);
  finish();
  await waitFor(() => expect(button.disabled).toBe(false));
  rerender(<QueuedInputCards items={[]} onWithdraw={withdraw} />);
  expect(screen.queryByRole('region')).toBeNull();
});

test('shows steering before native confirmation and guides only the confirmed selected row', async () => {
  let finish!: () => void;
  const steer = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  const withdraw = vi.fn();
  const cards = (confirmed: boolean) => <QueuedInputCards
    items={[
      { id: 'selected', text: 'Guide this', canWithdraw: true,
        ...(confirmed ? { canSteer: true } : { awaitingSteer: true }) },
      { id: 'other', text: 'Keep queued', canWithdraw: true },
    ]}
    onWithdraw={withdraw}
    onSteer={steer}
    hasActiveRun
  />;
  const { rerender } = render(cards(false));

  const guide = screen.getByRole('button', { name: i18nService.t('coworkQueueSteer') }) as HTMLButtonElement;
  expect(guide.disabled).toBe(true);
  fireEvent.click(guide);
  expect(steer).not.toHaveBeenCalled();
  rerender(cards(true));
  expect(guide.disabled).toBe(false);

  const [selectedWithdraw, otherWithdraw] = screen.getAllByRole('button', {
    name: i18nService.t('coworkQueueWithdraw'),
  }) as HTMLButtonElement[];
  fireEvent.click(guide);
  fireEvent.click(selectedWithdraw);

  expect(steer).toHaveBeenCalledExactlyOnceWith('selected', false);
  expect(withdraw).not.toHaveBeenCalled();
  expect(screen.getByText(i18nService.t('coworkQueueSending'))).toBeTruthy();
  expect(selectedWithdraw.disabled).toBe(true);
  expect(otherWithdraw.disabled).toBe(false);
  finish();
  await waitFor(() => expect(guide.disabled).toBe(false));
});

test('shows sending during transfer and only offers recovery when the replacement was not sent', async () => {
  let finish!: () => void;
  const onSteer = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  const props = { onSteer, onWithdraw: vi.fn(), hasActiveRun: true };
  const item = { id: 'selected', text: 'Guide this', canWithdraw: true };
  const { rerender } = render(<QueuedInputCards {...props} items={[{ ...item, canSteer: true }]} />);
  fireEvent.click(screen.getByRole('button', { name: i18nService.t('coworkQueueSteer') }));

  rerender(<QueuedInputCards {...props} items={[{ ...item, steeringStatus: 'withdrawn' }]} />);
  expect(screen.getByRole('status').textContent).toBe(i18nService.t('coworkQueueSending'));
  const restore = screen.getByRole<HTMLButtonElement>('button', { name: i18nService.t('coworkQueueSteerRestore') });
  expect(restore.disabled).toBe(true);

  finish();
  await waitFor(() => expect(restore.disabled).toBe(false));
  expect(screen.queryByRole('status')).toBeNull();
});

test.each(['withdrawal-unknown', 'send-unknown'] as const)(
  'retains the message without a status action when it is %s', steeringStatus => {
    const item = { id: 'selected', text: 'Guide this', canWithdraw: true, steeringStatus };
    render(<QueuedInputCards items={[item]} hasActiveRun onSteer={vi.fn()} onWithdraw={vi.fn()} />);

    expect(screen.getByText(item.text)).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getAllByRole('button')).toEqual([
      screen.getByRole('button', { name: i18nService.t('coworkQueueSteerDismiss') }),
    ]);
  },
);

test('keeps an unresolved edit copyable and allows closing it', async () => {
  const onEdit = vi.fn(async () => {});
  render(<QueuedInputCards
    items={[{ id: 'selected', text: 'Original', canWithdraw: false,
      editing: { status: 'send-unknown', movesBehindQueuedInputs: true } }]}
    onEdit={onEdit} getEditText={() => 'Edited draft'} onWithdraw={vi.fn()}
  />);

  const editor = screen.getByRole<HTMLTextAreaElement>('textbox', { name: i18nService.t('coworkQueueEdit') });
  expect(editor.value).toBe('Edited draft');
  expect(editor.readOnly).toBe(true);
  expect(screen.queryByRole('status')).toBeNull();
  const save = screen.getByRole<HTMLButtonElement>('button', { name: i18nService.t('coworkQueueEditSave') });
  const close = screen.getByRole<HTMLButtonElement>('button', { name: i18nService.t('coworkQueueEditClose') });
  expect(save.disabled).toBe(true);
  expect(screen.getAllByRole('button')).toEqual([close, save]);
  fireEvent.click(close);
  expect(onEdit).toHaveBeenCalledExactlyOnceWith('selected', { kind: 'cancel' });
  await waitFor(() => expect(close.disabled).toBe(false));
});

test('edits the selected row in place and submits the draft or cancellation', async () => {
  const onEdit = vi.fn(async () => {});
  const onEditTextChange = vi.fn();
  const common = { onEdit, onEditTextChange, onWithdraw: vi.fn(), getEditText: () => 'Original text' };
  const first = { id: 'first', text: 'First queued message', canWithdraw: true, canEdit: true };
  const selected = { id: 'selected', text: 'Original text', canWithdraw: true, canEdit: true };
  const last = { id: 'last', text: 'Last queued message', canWithdraw: true, canEdit: true };
  const items = [first, selected, last];
  const { rerender } = render(<QueuedInputCards {...common} items={items} />);
  const originalRows = screen.getAllByRole('listitem');
  const editName = i18nService.t('coworkQueueEdit');
  const edit = within(originalRows[1]).getByRole('button', { name: editName });
  expect(edit.textContent).toBe('');
  fireEvent.click(edit);
  expect(onEdit).toHaveBeenCalledWith('selected', { kind: 'begin' });

  rerender(<QueuedInputCards {...common} items={[first, {
    ...selected, canWithdraw: false,
    editing: { status: 'queued', movesBehindQueuedInputs: true },
  }, last]} />);
  const rows = screen.getAllByRole('listitem');
  expect(rows).toHaveLength(3);
  expect(rows.every((row, index) => row === originalRows[index])).toBe(true);
  expect(within(rows[0]).getByRole('button', { name: first.text })).toBeTruthy();
  expect(within(rows[2]).getByRole('button', { name: last.text })).toBeTruthy();
  const editor = within(rows[1]).getByRole('textbox', { name: editName }) as HTMLTextAreaElement;
  expect(editor.rows).toBe(3);
  expect(editor.value).toBe('Original text');
  expect(document.activeElement).toBe(editor);
  fireEvent.change(editor, { target: { value: 'Updated text' } });
  expect(onEditTextChange).toHaveBeenCalledWith('selected', 'Updated text');
  const save = within(rows[1]).getByRole('button', {
    name: i18nService.t('coworkQueueEditSave'),
  }) as HTMLButtonElement;
  await waitFor(() => expect(save.disabled).toBe(false));
  fireEvent.click(save);
  expect(onEdit).toHaveBeenCalledWith('selected', { kind: 'save', text: 'Updated text' });
  const cancel = within(rows[1]).getByRole('button', {
    name: i18nService.t('coworkQueueEditCancel'),
  }) as HTMLButtonElement;
  await waitFor(() => expect(cancel.disabled).toBe(false));
  fireEvent.click(cancel);
  expect(onEdit).toHaveBeenCalledWith('selected', { kind: 'cancel' });
  await waitFor(() => expect(cancel.disabled).toBe(false));

  rerender(<QueuedInputCards {...common} items={items} />);
  expect(screen.queryByRole('textbox', { name: editName })).toBeNull();
  expect(within(rows[1]).getByRole('button', { name: selected.text })).toBeTruthy();
  expect(common.onWithdraw).not.toHaveBeenCalled();
});

test('keeps the row and reports a failed withdrawal', async () => {
  const toast = vi.fn();
  window.addEventListener('app:showToast', toast);
  render(
    <QueuedInputCards
      items={[{ id: 'one', text: 'Keep this', canWithdraw: true }]}
      onWithdraw={async () => {
        throw new Error('Already consumed');
      }}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: i18nService.t('coworkQueueWithdraw') }));
  await waitFor(() => expect(toast).toHaveBeenCalledOnce());
  expect(screen.getByText('Keep this')).toBeTruthy();
  window.removeEventListener('app:showToast', toast);
});

test('opens full multiline text and attachment information without sending or withdrawing', () => {
  const withdraw = vi.fn();
  const fullText = `${'Long message '.repeat(40)}\nSecond paragraph <script>literal</script>`;
  const getDetail = vi.fn(() => ({
    message: { role: 'user', content: fullText, __openclaw: { media: [{ path: '/tmp/requirements.pdf', fileName: 'requirements.pdf', contentType: 'application/pdf' }] } }, truncated: false,
  }));
  const { rerender } = render(<QueuedInputCards
    items={[{ id: 'one', text: 'Summary', canWithdraw: true }]}
    onWithdraw={withdraw} getDetail={getDetail}
  />);
  expect(getDetail).not.toHaveBeenCalled();
  const summary = screen.getByRole('button', { name: 'Summary' });
  fireEvent.click(summary);
  expect(summary.getAttribute('aria-expanded')).toBe('true');
  const region = screen.getByRole('region', { name: i18nService.t('coworkQueueView') });
  const shadow = region.querySelector('[data-queued-message] [data-user-message]')!.shadowRoot!;
  expect(shadow.querySelector('.chat-group')?.textContent).toContain('Long message '.repeat(40).trim());
  expect(shadow.querySelector('script')).toBeNull();
  expect(shadow.querySelector('.chat-group')?.textContent).toContain('requirements.pdf');
  expect(withdraw).not.toHaveBeenCalled();
  fireEvent.keyDown(region, { key: 'Escape' });
  expect(screen.queryByRole('region', { name: i18nService.t('coworkQueueView') })).toBeNull();
  expect(document.activeElement).toBe(summary);
  fireEvent.click(summary);
  rerender(<QueuedInputCards items={[]} onWithdraw={withdraw} getDetail={getDetail} />);
  expect(screen.queryByText('requirements.pdf')).toBeNull();
});

test('labels incomplete and unavailable details without presenting them as complete', () => {
  const props = { items: [{ id: 'one', text: 'Summary', canWithdraw: true }], onWithdraw: vi.fn() };
  const { rerender } = render(<QueuedInputCards {...props} getDetail={() => ({ message: { role: 'user', content: 'Partial' }, truncated: true })} />);
  fireEvent.click(screen.getByText('Summary'));
  expect(screen.getByText(i18nService.t('coworkQueueDetailTruncated'))).toBeTruthy();
  rerender(<QueuedInputCards {...props} getDetail={() => null} />);
  expect(screen.getByText(i18nService.t('coworkQueueDetailUnavailable'))).toBeTruthy();
  expect(screen.queryByText('Partial')).toBeNull();
});

test('sends the native pending steer identity from its original queue card', async () => {
  const sendNow = vi.fn(async () => {});
  render(<QueuedInputCards
    items={[{ id: 'original', text: 'Correction', canWithdraw: true, steeringAcknowledged: true,
      steeringStatus: 'send-unknown', steerNowInputId: 'native-replacement' }]}
    onSendNow={sendNow}
    onWithdraw={vi.fn()}
  />);

  fireEvent.click(screen.getByRole('button', { name: i18nService.t('coworkQueueSendNow') }));
  await waitFor(() => expect(sendNow).toHaveBeenCalledExactlyOnceWith('native-replacement'));
});
