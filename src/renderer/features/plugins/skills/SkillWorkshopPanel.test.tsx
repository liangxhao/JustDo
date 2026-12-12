// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { i18nService } from '@/services/i18n';

import SkillWorkshopPanel from './SkillWorkshopPanel';

const inventory = {
  agentId: 'main',
  mode: 'off',
  root: '/native/workshop',
  skills: [
    {
      name: 'release',
      description: 'Release checklist',
      updatedAtMs: 10,
      sizeBytes: 40,
      files: ['SKILL.md', 'references/check.md'],
      useCount: 0,
    },
  ],
  archived: [
    {
      name: 'release',
      live: true,
      versions: [{ id: 'before-patch', action: 'patch', createdAtMs: 9 }],
    },
    {
      name: 'retired',
      live: false,
      versions: [{ id: 'before-archive', action: 'archive', createdAtMs: 8 }],
    },
  ],
};
const change = {
  id: 'c1',
  agentId: 'main',
  skillName: 'release',
  action: 'patch',
  actor: 'agent',
  summary: 'Improved',
  versionId: 'before-patch',
  createdAtMs: 9,
};
const releaseDraft = {
  id: 'release-draft',
  skillName: 'release',
  summary: 'Add the staging check.',
  createdAtMs: 11,
};
const changelogDraft = {
  id: 'changelog-draft',
  skillName: 'changelog',
  summary: 'Capture release details.',
  createdAtMs: 12,
};
const previewContext = {
  live: true,
  summary: releaseDraft.summary,
  revision: 'revision',
  files: ['SKILL.md', 'references/check.md', 'assets/logo.png'],
  liveFiles: ['SKILL.md'],
};
const draftPreview = {
  context: previewContext,
  filePath: 'SKILL.md',
  fingerprint: 'observed-primary',
  content: 'Stage the release',
  before: 'Start the release',
};
const supportPreview = {
  ...draftPreview, filePath: 'references/check.md', fingerprint: 'observed-support', content: 'Confirm staging', before: null,
};
const imagePreview = {
  ...draftPreview, filePath: 'assets/logo.png', fingerprint: 'observed-image', content: '\ufffdPNG', before: null,
};
const success = (value: unknown) => ({ success: true, value });
function setup() {
  const api = {
    list: vi.fn().mockResolvedValue(success(inventory)),
    changes: vi.fn().mockResolvedValue(success([change])),
    read: vi.fn().mockImplementation(async (input: { name: string; filePath: string }) =>
      success({
        name: input.name,
        filePath: input.filePath,
        content:
          input.filePath === 'SKILL.md'
            ? 'Complete instructions\nLast instruction'
            : 'Full support content',
        files: ['SKILL.md', 'references/check.md'],
      }),
    ),
    previewDraft: vi.fn().mockImplementation(async ({ draftId, filePath }: { draftId: string; filePath?: string }) =>
      success(draftId === changelogDraft.id
        ? {
            ...draftPreview,
            context: {
              ...previewContext, summary: changelogDraft.summary, live: false, files: ['SKILL.md'], liveFiles: [],
            },
            content: 'Summarize the release',
            before: null,
          }
        : [draftPreview, supportPreview, imagePreview].find(preview => preview.filePath === filePath) ?? draftPreview)),
    applyDraft: vi.fn().mockResolvedValue(success([{ ...change, actor: 'user', action: 'write_file' }])),
    discardDraft: vi.fn().mockResolvedValue(success([])),
    archive: vi.fn().mockResolvedValue(success({ ...change, actor: 'user', action: 'archive' })),
    restore: vi
      .fn()
      .mockResolvedValue(
        success({ ...change, actor: 'user', action: 'restore', versionId: 'backup-current' }),
      ),
  };
  Object.defineProperty(window, 'electron', { configurable: true, value: { skillWorkshop: api } });
  const onSkillsChanged = vi.fn().mockResolvedValue(true);
  const mount = () => {
    const result = render(<SkillWorkshopPanel onSkillsChanged={onSkillsChanged} />);
    fireEvent.click(screen.getByRole('button', { name: 'Skill Workshop' }));
    return result;
  };
  return { api, mount, onSkillsChanged };
}
beforeEach(() => {
  vi.clearAllMocks();
  i18nService.setLanguage('en', { persist: false });
});
afterEach(cleanup);
const current = async () =>
  fireEvent.click(await screen.findByRole('button', { name: /release.*Release checklist/ }));
test('loads only when open and keeps the default current and historical controls', async () => {
  const fixture = setup();
  render(<SkillWorkshopPanel onSkillsChanged={fixture.onSkillsChanged} />);
  expect(fixture.api.list).not.toHaveBeenCalled();
  const launcher = screen.getByRole('button', { name: 'Skill Workshop' });
  fireEvent.click(launcher);
  await screen.findByText('Current skills');
  expect(await screen.findByRole('img', { name: 'Live copy available' })).toBeTruthy();
  expect(screen.getByRole('img', { name: 'Archived' })).toBeTruthy();
  expect(screen.queryByText('Pending review')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Approve and apply' })).toBeNull();
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(launcher);
});
test('shows an empty review queue in propose mode and initially previews the live skill', async () => {
  const fixture = setup();
  fixture.api.list.mockResolvedValueOnce(success({ ...inventory, mode: 'propose', drafts: [] }));

  fixture.mount();

  expect(await screen.findByText('Pending review')).toBeTruthy();
  expect(await screen.findByText(/Last instruction/)).toBeTruthy();
  expect(screen.getByRole('img', { name: 'Archived' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Approve and apply' })).toBeNull();
  expect(fixture.api.archive).not.toHaveBeenCalled();
  expect(fixture.api.restore).not.toHaveBeenCalled();
});

async function selectReleaseDraft() {
  fireEvent.click(await screen.findByRole('button', { name: /^release · Update skill · / }));
  await screen.findByText('Add the staging check.');
}

test('reviews the draft separately from its live skill and previews support files', async () => {
  const fixture = setup();
  fixture.api.list.mockResolvedValue(success({ ...inventory, drafts: [{ ...releaseDraft, summary: 'Earlier reason.' }] }));
  fixture.mount();
  await selectReleaseDraft();

  expect(fixture.api.previewDraft).toHaveBeenCalledExactlyOnceWith({
    agentId: 'main',
    name: 'release',
    draftId: releaseDraft.id,
    filePath: 'SKILL.md',
  });
  expect(screen.getByText('Start the release')).toBeTruthy();
  expect(screen.getByText('Stage the release')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Archive skill' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Full draft' }));
  expect(screen.queryByText('Start the release')).toBeNull();
  expect(fixture.api.previewDraft).toHaveBeenCalledOnce();
  fireEvent.change(screen.getByRole('combobox', { name: 'File' }), { target: { value: 'references/check.md' } });
  expect(await screen.findByText('Confirm staging')).toBeTruthy();
  fireEvent.change(screen.getByRole('combobox', { name: 'File' }), { target: { value: 'assets/logo.png' } });
  expect(await screen.findByText('This file cannot be previewed.')).toBeTruthy();
  expect(fixture.api.previewDraft.mock.calls.map(([input]) => input.filePath)).toEqual([
    'SKILL.md', 'references/check.md', 'assets/logo.png',
  ]);
  expect(fixture.api.previewDraft).toHaveBeenNthCalledWith(2, {
    agentId: 'main',
    name: 'release',
    draftId: releaseDraft.id,
    filePath: 'references/check.md',
    context: previewContext,
  });
  expect(fixture.api.applyDraft).not.toHaveBeenCalled();
  expect(fixture.api.discardDraft).not.toHaveBeenCalled();
});

test('coalesces repeated selection of a draft while its first file is loading', async () => {
  const fixture = setup();
  fixture.api.list.mockResolvedValueOnce(success({ ...inventory, drafts: [releaseDraft] }));
  let finish!: (value: unknown) => void;
  fixture.api.previewDraft.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  fixture.mount();
  const draft = await screen.findByRole('button', { name: /^release · Update skill · / });

  fireEvent.click(draft);
  fireEvent.click(draft);
  await act(async () => finish(success(draftPreview)));

  expect(fixture.api.previewDraft).toHaveBeenCalledOnce();
  expect(screen.getByText('Stage the release')).toBeTruthy();
});

test.each(['write_file', 'create'])('applies the confirmed preview and reconciles an exact %s receipt', async action => {
  const fixture = setup();
  fixture.api.list
    .mockResolvedValueOnce(success({ ...inventory, drafts: [releaseDraft] }))
    .mockResolvedValueOnce(success(inventory));
  fixture.api.applyDraft.mockResolvedValueOnce(success([{ ...change, actor: 'user', action }]));
  fixture.mount();
  await selectReleaseDraft();
  fireEvent.change(screen.getByRole('combobox', { name: 'File' }), { target: { value: 'references/check.md' } });
  await screen.findByText('Confirm staging');

  fireEvent.click(screen.getByRole('button', { name: 'Approve and apply' }));
  expect(fixture.api.applyDraft).not.toHaveBeenCalled();
  expect(screen.getByText(/Files without a full preview will also be applied/)).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Approve and apply' }));
  fireEvent.click(screen.getByRole('button', { name: 'Approve and apply' }));
  fireEvent.click(screen.getByRole('button', { name: 'Apply', exact: true }));

  await screen.findByText('Draft applied.');
  await screen.findByRole('button', { name: 'Archive skill' });
  const raceAlert = screen.queryByText(/The skill state changed during submission/);
  if (action === 'create') expect(raceAlert).toBeTruthy();
  else expect(raceAlert).toBeNull();
  expect(fixture.api.applyDraft).toHaveBeenCalledExactlyOnceWith({
    agentId: 'main',
    name: 'release',
    draftId: releaseDraft.id,
    files: [
      { filePath: 'SKILL.md', fingerprint: draftPreview.fingerprint },
      { filePath: 'references/check.md', fingerprint: supportPreview.fingerprint },
    ],
  });
  expect(fixture.onSkillsChanged).toHaveBeenCalledOnce();
});

test('removes only the confirmed discarded draft without extra reads', async () => {
  const fixture = setup();
  fixture.api.list.mockResolvedValueOnce(success({ ...inventory, drafts: [releaseDraft, changelogDraft] }));
  fixture.mount();
  await selectReleaseDraft();

  fireEvent.click(screen.getByRole('button', { name: 'Reject and discard' }));
  expect(screen.getByText('This draft will be permanently deleted.')).toBeTruthy();
  expect(fixture.api.discardDraft).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Delete draft' }));

  await screen.findByText('Draft discarded.');
  expect(screen.queryByRole('button', { name: /^release · Update skill · / })).toBeNull();
  expect(screen.getByRole('button', { name: /^changelog · New skill · / })).toBeTruthy();
  expect(fixture.api.discardDraft).toHaveBeenCalledExactlyOnceWith({
    agentId: 'main',
    name: 'release',
    draftId: releaseDraft.id,
  });
  expect(fixture.onSkillsChanged).not.toHaveBeenCalled();
  expect(fixture.api.list).toHaveBeenCalledOnce();
  expect(fixture.api.changes).toHaveBeenCalledOnce();
  expect(fixture.api.previewDraft).toHaveBeenCalledOnce();
});

test('removes a consumed no-op draft without reading unchanged skills or history', async () => {
  const fixture = setup();
  fixture.api.list.mockResolvedValueOnce(success({ ...inventory, drafts: [releaseDraft] }));
  fixture.api.applyDraft.mockResolvedValueOnce(success([]));
  fixture.mount();
  await selectReleaseDraft();

  fireEvent.click(screen.getByRole('button', { name: 'Approve and apply' }));
  fireEvent.click(screen.getByRole('button', { name: 'Apply', exact: true }));

  await screen.findByText('Draft processed. The skill had the same contents.');
  expect(screen.queryByRole('button', { name: /^release · Update skill · / })).toBeNull();
  expect(fixture.api.list).toHaveBeenCalledOnce();
  expect(fixture.api.changes).toHaveBeenCalledOnce();
  expect(fixture.onSkillsChanged).not.toHaveBeenCalled();
});

test('refreshes the newly observed live skill after applying a new-skill draft with an empty receipt', async () => {
  const fixture = setup();
  fixture.api.list
    .mockResolvedValueOnce(success({ ...inventory, drafts: [changelogDraft] }))
    .mockResolvedValueOnce(success({
      ...inventory,
      skills: [...inventory.skills, { ...inventory.skills[0], name: 'changelog' }],
    }));
  fixture.api.applyDraft.mockResolvedValueOnce(success([]));
  fixture.mount();
  fireEvent.click(await screen.findByRole('button', { name: /^changelog · New skill · / }));
  await screen.findByText('Capture release details.');

  fireEvent.click(screen.getByRole('button', { name: 'Approve and apply' }));
  fireEvent.click(screen.getByRole('button', { name: 'Apply', exact: true }));

  await screen.findByText('Draft processed. The skill had the same contents.');
  await waitFor(() => expect(fixture.api.read).toHaveBeenLastCalledWith({
    agentId: 'main', name: 'changelog', filePath: 'SKILL.md',
  }));
  expect(fixture.api.list).toHaveBeenCalledTimes(2);
  expect(fixture.onSkillsChanged).toHaveBeenCalledOnce();
});

test.each(['/native/workshop', '/other/workshop'])('keeps history after an uncertain discard only for the same root (%s)', async root => {
  const fixture = setup();
  fixture.api.list
    .mockResolvedValueOnce(success({ ...inventory, drafts: [releaseDraft] }))
    .mockResolvedValueOnce(success({ ...inventory, root }));
  fixture.api.changes.mockResolvedValueOnce(success([change])).mockResolvedValueOnce(success([]));
  fixture.api.discardDraft.mockResolvedValueOnce({ success: false, error: 'skillWorkshopChangeTimedOut' });
  fixture.mount();
  await selectReleaseDraft();
  await screen.findByText(change.summary);

  fireEvent.click(screen.getByRole('button', { name: 'Reject and discard' }));
  fireEvent.click(screen.getByRole('button', { name: 'Delete draft' }));

  await screen.findByText(/The review result could not be confirmed/);
  if (root === inventory.root) {
    expect(fixture.api.changes).toHaveBeenCalledOnce();
    expect(screen.getByText(change.summary)).toBeTruthy();
  } else {
    expect(fixture.api.changes).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(change.summary)).toBeNull();
  }
  expect(fixture.onSkillsChanged).not.toHaveBeenCalled();
});

test('offers exact discard but no approval when a listed draft cannot be previewed', async () => {
  const fixture = setup();
  fixture.api.list.mockResolvedValueOnce(success({ ...inventory, drafts: [releaseDraft] }));
  fixture.api.previewDraft.mockResolvedValueOnce({ success: false, error: 'skillWorkshopUnavailable' });
  fixture.mount();
  fireEvent.click(await screen.findByRole('button', { name: /^release · Update skill · / }));

  await screen.findByRole('alert');
  expect(screen.queryByRole('button', { name: 'Approve and apply' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Archive skill' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Reject and discard' }));
  expect(fixture.api.discardDraft).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Delete draft' }));

  await screen.findByText('Draft discarded.');
  expect(fixture.api.discardDraft).toHaveBeenCalledExactlyOnceWith({
    agentId: 'main',
    name: 'release',
    draftId: releaseDraft.id,
  });
  expect(fixture.api.applyDraft).not.toHaveBeenCalled();
});

test.each([
  { error: 'skillWorkshopChangeTimedOut', warning: 'timed out', unknown: true },
  { error: 'skillWorkshopDraftReviewNotSent', warning: 'The review was not submitted', unknown: false },
])('preserves the $error result without replaying approval', async ({ error, warning, unknown }) => {
  const fixture = setup();
  fixture.api.list.mockResolvedValueOnce(success({ ...inventory, drafts: [releaseDraft] }));
  fixture.api.applyDraft.mockResolvedValueOnce({ success: false, error });
  fixture.mount();
  await selectReleaseDraft();
  fireEvent.click(screen.getByRole('button', { name: 'Approve and apply' }));
  fireEvent.click(screen.getByRole('button', { name: 'Apply', exact: true }));

  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain(warning);
  expect(alert.textContent?.includes('The review result could not be confirmed.')).toBe(unknown);
  expect(screen.queryByText('Draft applied.')).toBeNull();
  expect(fixture.onSkillsChanged).toHaveBeenCalledTimes(unknown ? 1 : 0);
  expect(fixture.api.list).toHaveBeenCalledTimes(unknown ? 2 : 1);
  expect(fixture.api.changes).toHaveBeenCalledTimes(unknown ? 2 : 1);
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(fixture.api.list).toHaveBeenCalledTimes(unknown ? 3 : 2));
  expect(fixture.api.applyDraft).toHaveBeenCalledOnce();
});

test.each([
  { stale: false, error: 'skillWorkshopUnavailable' },
  { stale: true, error: 'skillWorkshopDraftStale' },
])('keeps prior observations after an attachment error unless the native scope is stale ($stale)', async ({ stale, error }) => {
  const fixture = setup();
  fixture.api.list.mockResolvedValueOnce(success({ ...inventory, drafts: [releaseDraft] }));
  fixture.mount();
  await selectReleaseDraft();
  fixture.api.previewDraft.mockResolvedValueOnce({ success: false, error });

  fireEvent.change(screen.getByRole('combobox', { name: 'File' }), { target: { value: 'references/check.md' } });

  const alert = await screen.findByRole('alert');
  expect(screen.queryByText('Confirm staging')).toBeNull();
  if (stale) {
    expect(alert.textContent).toContain('Open the draft again');
    expect(screen.queryByRole('button', { name: 'Approve and apply' })).toBeNull();
    await selectReleaseDraft();
    expect(fixture.api.previewDraft).toHaveBeenLastCalledWith({
      agentId: 'main', name: 'release', draftId: releaseDraft.id, filePath: 'SKILL.md',
    });
  } else {
    expect(screen.getByText('Stage the release')).toBeTruthy();
  }
  expect(screen.getByRole('button', { name: 'Approve and apply' })).toBeTruthy();
});

test('offers full text for an oversized line diff without another preview request', async () => {
  const fixture = setup();
  const content = 'Updated line\n'.repeat(8_100);
  fixture.api.list.mockResolvedValueOnce(success({ ...inventory, drafts: [releaseDraft] }));
  fixture.api.previewDraft.mockResolvedValueOnce(success({ ...draftPreview, content }));
  fixture.mount();
  await selectReleaseDraft();

  expect(screen.getByText('This file has too many lines for a diff. Switch to full text.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Full draft' }));

  expect(screen.getByText(/Updated line/).textContent).toBe(content);
  expect(fixture.api.previewDraft).toHaveBeenCalledOnce();
});
test('reads complete live instructions and selected support file using native read', async () => {
  const fixture = setup();
  fixture.mount();
  await current();
  expect(await screen.findByText(/Last instruction/)).toBeTruthy();
  fireEvent.change(screen.getByRole('combobox', { name: 'File' }), {
    target: { value: 'references/check.md' },
  });
  expect(await screen.findByText('Full support content')).toBeTruthy();
  expect(fixture.api.read).toHaveBeenLastCalledWith({
    agentId: 'main',
    name: 'release',
    filePath: 'references/check.md',
  });
});

test('initially previews a live skill without selecting or restoring a historical version', async () => {
  const fixture = setup();
  fixture.mount();
  await screen.findByText(/Last instruction/);
  expect(fixture.api.read).toHaveBeenCalledExactlyOnceWith({
    agentId: 'main',
    name: 'release',
    filePath: 'SKILL.md',
  });
  expect(screen.queryByRole('button', { name: 'Restore this version' })).toBeNull();
  expect(fixture.api.restore).not.toHaveBeenCalled();
});

test('does not start a duplicate inventory read on focus while refresh is in flight', async () => {
  const fixture = setup();
  let finish!: (value: unknown) => void;
  fixture.api.list.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  fixture.mount();
  await waitFor(() => expect(fixture.api.list).toHaveBeenCalledOnce());

  window.dispatchEvent(new Event('focus'));
  window.dispatchEvent(new Event('focus'));
  await act(async () => finish(success(inventory)));

  expect(fixture.api.list).toHaveBeenCalledOnce();
  expect(fixture.api.changes).toHaveBeenCalledOnce();
});

test('keeps the displayed document and identity while a different version is loading', async () => {
  const fixture = setup();
  fixture.mount();
  const document = await screen.findByText(/Last instruction/);
  let finish!: (value: unknown) => void;
  fixture.api.read.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  );
  fireEvent.click(screen.getByRole('button', { name: /before-patch$/ }));
  expect(screen.getByText(/Last instruction/)).toBe(document);
  expect(screen.getByText('Live copy')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Restore this version' })).toBeNull();
  expect(
    (screen.getByRole('button', { name: 'Archive skill' }) as HTMLButtonElement).disabled,
  ).toBe(true);
  expect((screen.getByRole('combobox', { name: 'File' }) as HTMLSelectElement).disabled).toBe(true);
  expect(screen.getByRole('article').getAttribute('aria-busy')).toBe('true');
  await act(async () =>
    finish(
      success({
        name: 'release',
        filePath: 'SKILL.md',
        content: 'Historical instructions',
        files: ['SKILL.md'],
      }),
    ),
  );
  expect(await screen.findByText('Historical instructions')).toBe(document);
  expect(screen.getByText(/Saved version: before-patch/)).toBeTruthy();
  expect(screen.getByRole('article').getAttribute('aria-busy')).toBe('false');
  expect(
    (screen.getByRole('button', { name: 'Restore this version' }) as HTMLButtonElement).disabled,
  ).toBe(false);
});

test('failed replacement read retains the previous document without promoting the requested version', async () => {
  const fixture = setup();
  fixture.mount();
  const document = await screen.findByText(/Last instruction/);
  fixture.api.read.mockResolvedValueOnce({ success: false, error: 'skillWorkshopUnavailable' });
  fireEvent.click(screen.getByRole('button', { name: /before-patch$/ }));
  await screen.findByRole('alert');
  expect(screen.getByText(/Last instruction/)).toBe(document);
  expect(screen.getByText('Live copy')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Restore this version' })).toBeNull();
  expect(screen.getByRole('article').getAttribute('aria-busy')).toBe('false');
  expect(fixture.api.restore).not.toHaveBeenCalled();
});
test('restores an explicitly inspected version; returned backup is not reused as target', async () => {
  const fixture = setup();
  fixture.mount();
  fireEvent.click(await screen.findByRole('button', { name: /before-patch$/ }));
  await screen.findByText(/Last instruction/);
  fireEvent.click(screen.getByRole('button', { name: 'Restore this version' }));
  expect(fixture.api.restore).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm change' }));
  await waitFor(() =>
    expect(fixture.api.restore).toHaveBeenCalledExactlyOnceWith({
      agentId: 'main',
      name: 'release',
      versionId: 'before-patch',
    }),
  );
  await screen.findByText('The selected skill version was restored.');
  expect(fixture.onSkillsChanged).toHaveBeenCalledOnce();
});
test('archive confirmation submits once, retains dialog while pending and accepts optional reason', async () => {
  const fixture = setup();
  let finish!: (value: unknown) => void;
  fixture.api.archive.mockImplementation(
    () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  );
  fixture.mount();
  await current();
  fireEvent.click(await screen.findByRole('button', { name: 'Archive skill' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Archive reason (optional)' }), {
    target: { value: 'Obsolete' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Confirm change' }));
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Close' }) as HTMLButtonElement).disabled).toBe(true);
  expect(fixture.api.archive).toHaveBeenCalledExactlyOnceWith({
    agentId: 'main',
    name: 'release',
    reason: 'Obsolete',
  });
  await act(async () => finish(success({ ...change, action: 'archive', actor: 'user' })));
  await waitFor(() =>
    expect((screen.getByRole('button', { name: 'Close' }) as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
});
test('uncertain write clears selection, reconciles read-only and is never replayed on refresh', async () => {
  const fixture = setup();
  fixture.api.archive.mockResolvedValue({
    success: false,
    error: 'skillWorkshopChangeDisconnected',
  });
  fixture.mount();
  await current();
  fireEvent.click(await screen.findByRole('button', { name: 'Archive skill' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm change' }));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('The connection to the skill service was interrupted');
  expect(alert.textContent).toContain('A current copy of the skill is available.');
  expect(alert.textContent).not.toMatch(/refresh|check/i);
  expect(screen.queryByRole('button', { name: 'Archive skill' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(fixture.api.list.mock.calls.length).toBeGreaterThan(2));
  expect(fixture.api.archive).toHaveBeenCalledOnce();
  expect(fixture.api.restore).not.toHaveBeenCalled();
});
test('reports an observed archive while history loads and reports history failure separately', async () => {
  const fixture = setup();
  fixture.api.archive.mockResolvedValueOnce({ success: false, error: 'skillWorkshopChangeTimedOut' });
  fixture.api.list
    .mockResolvedValueOnce(success(inventory))
    .mockResolvedValueOnce(success({
      ...inventory,
      skills: [],
      archived: [
        { name: 'release', live: false, versions: [
          { id: 'archive-version', action: 'archive', createdAtMs: 11 },
        ] },
        inventory.archived[1],
      ],
    }));
  let rejectHistory!: (reason: Error) => void;
  fixture.api.changes
    .mockResolvedValueOnce(success([change]))
    .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectHistory = reject; }));
  fixture.mount();
  await current();
  fireEvent.click(await screen.findByRole('button', { name: 'Archive skill' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm change' }));

  expect(await screen.findByText('The skill is archived and its saved versions are available.')).toBeTruthy();
  expect(fixture.onSkillsChanged).toHaveBeenCalledOnce();
  expect(fixture.api.archive).toHaveBeenCalledOnce();
  await waitFor(() => expect((screen.getByRole('button', { name: 'Close' }) as HTMLButtonElement).disabled).toBe(false));
  await act(async () => rejectHistory(new Error('history offline')));
  expect((await screen.findByRole('alert')).textContent).toBe('Skill Workshop could not load the change history.');
  expect(screen.queryByText('No changes yet.')).toBeNull();
});
test.each([false, true])('preserves restore diagnostics and refreshes for a newly live skill (%s)', async becameLive => {
  const fixture = setup();
  if (becameLive) {
    fixture.api.list.mockResolvedValueOnce(success({
      ...inventory,
      skills: [],
      archived: [{ ...inventory.archived[0], live: false }, inventory.archived[1]],
    }));
  }
  fixture.api.restore.mockResolvedValueOnce({
    success: false,
    error: 'skillWorkshopChangeFailed',
    detail: 'Could not read the selected copy.',
  });
  fixture.api.changes
    .mockResolvedValueOnce(success([change]))
    .mockResolvedValueOnce(success([{ ...change, actor: 'user', action: 'restore' }]));
  fixture.mount();
  fireEvent.click(await screen.findByRole('button', { name: /before-patch$/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Restore this version' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm change' }));

  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('Could not read the selected copy.');
  expect(alert.textContent).toContain('A current copy of the skill is available.');
  expect(screen.queryByText('The selected skill version was restored.')).toBeNull();
  expect(fixture.api.restore).toHaveBeenCalledOnce();
  expect(fixture.onSkillsChanged).toHaveBeenCalledTimes(becameLive ? 1 : 0);
});
test('keeps a confirmed mutation distinct from a failed product-list refresh', async () => {
  const fixture = setup();
  fixture.onSkillsChanged.mockResolvedValue(false);
  fixture.mount();
  await current();
  fireEvent.click(await screen.findByRole('button', { name: 'Archive skill' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm change' }));
  await screen.findByText('Skill archived and its previous copy saved.');
  expect(await screen.findByRole('alert')).toHaveProperty(
    'textContent',
    expect.stringContaining('The Skills page could not load its list'),
  );
  expect(fixture.api.archive).toHaveBeenCalledOnce();
});
test('late read cannot resurrect a selection after a newer inventory refresh', async () => {
  const fixture = setup();
  let finish!: (value: unknown) => void;
  fixture.api.read.mockImplementation(
    () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  );
  fixture.mount();
  await current();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(fixture.api.list).toHaveBeenCalledTimes(2));
  await act(async () =>
    finish(
      success({
        name: 'release',
        filePath: 'SKILL.md',
        content: 'Late content',
        files: ['SKILL.md'],
      }),
    ),
  );
  expect(screen.queryByText('Late content')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Archive skill' })).toBeNull();
});
test('unmount releases focus listener and ignores pending native reads', async () => {
  const fixture = setup();
  const remove = vi.spyOn(window, 'removeEventListener');
  const mounted = fixture.mount();
  await current();
  mounted.unmount();
  expect(remove).toHaveBeenCalledWith('focus', expect.any(Function));
  remove.mockRestore();
});
