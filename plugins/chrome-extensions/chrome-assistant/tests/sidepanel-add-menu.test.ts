// @vitest-environment jsdom
import fs from 'node:fs';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createComposerAddMenu } from '../conversation-overlay/modules/sidepanel-add-menu.js';

const goal = { name: 'goal', source: 'native', description: 'Set a goal', acceptsArgs: true };
const tools = { name: 'tools', source: 'native', description: 'List tools', aliases: ['inventory'], args: '[mode]' };
const skill = { name: 'report', source: 'skill', description: 'Build a status report', skillDisplayName: 'Status reporting' };
const context = { name: 'context', source: 'native', description: 'Show context', acceptsArgs: false };

describe('side panel composer catalog', () => {
  let menu: ReturnType<typeof createComposerAddMenu>;
  let prompt: HTMLTextAreaElement;
  let trigger: HTMLButtonElement;
  let onOpen: ReturnType<typeof vi.fn>;
  let onAttach: ReturnType<typeof vi.fn>;
  let onSelect: ReturnType<typeof vi.fn>;
  let onRemove: ReturnType<typeof vi.fn>;
  const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const command = (label: string) => document.querySelector<HTMLButtonElement>(`#composerAddList [aria-label='${label}']`);
  const rows = (id: string) => [...element(id).querySelectorAll('[data-catalog-key]')].map(row => row.getAttribute('aria-label'));

  const key = (name: string, modifiers?: KeyboardEventInit) => new KeyboardEvent('keydown', {
    key: name, bubbles: true, cancelable: true, ...modifiers,
  });

  beforeEach(() => {
    document.documentElement.innerHTML = fs.readFileSync(
      'plugins/chrome-extensions/chrome-assistant/conversation-overlay/sidepanel.html', 'utf8',
    );
    prompt = element('prompt');
    trigger = element('attach');
    onOpen = vi.fn();
    onAttach = vi.fn();
    onSelect = vi.fn();
    onRemove = vi.fn(() => menu.setSelection(null));
    menu = createComposerAddMenu(trigger, element('addMenu'), {
      onOpen, onAttach, onSelect, onRemove, prompt,
      canSelect: (item: typeof context, source: string) =>
        source === 'inline' || item.acceptsArgs !== false || !prompt.value,
    });
  });

  afterEach(() => menu.dispose());

  it('keeps attachments first and shares the searchable native catalog with the slash suggestions', () => {
    menu.setCatalog([skill, goal, tools]);
    trigger.click();
    const list = element('composerAddList');
    expect([...list.querySelectorAll('[role="group"]')].map(group =>
      group.getAttribute('aria-label') ?? element(group.getAttribute('aria-labelledby')!).textContent,
    )).toEqual(['Attachments', 'Commands', 'Skills']);
    expect(rows('composerAddList')).toEqual(['/goal', '/tools', '/report']);
    expect(command('/report')?.textContent).toContain(skill.description);

    const search = document.activeElement as HTMLInputElement;
    search.value = 'inventory';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(rows('composerAddList')).toEqual(['/tools']);
    search.dispatchEvent(key('ArrowDown'));
    expect(document.activeElement).toBe(command('/tools'));
    command('/tools')?.click();
    expect(onSelect).toHaveBeenLastCalledWith(tools, 'menu');

    menu.updateInline('inventory');
    expect(rows('composerInlineList')).toEqual(['/tools']);
    expect(onOpen).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(prompt);
  });

  it.each([false, true])('leaves the menu with native Tab traversal (Shift: %s)', shiftKey => {
    menu.setCatalog([goal, tools, skill]);
    trigger.click();
    const search = document.activeElement as HTMLInputElement;
    search.value = 'tools';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    search.dispatchEvent(key('ArrowDown'));
    expect(document.activeElement).toBe(command('/tools'));

    const tab = key('Tab', { shiftKey });
    document.activeElement?.dispatchEvent(tab);

    expect(element('addMenu').classList.contains('hidden')).toBe(true);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
    expect(tab.defaultPrevented).toBe(false);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('leaves Enter for ordinary typing until the user explicitly highlights a current slash suggestion', () => {
    menu.setCatalog([goal, tools]);
    prompt.focus();
    prompt.value = '/go';
    menu.updateInline('go');
    expect(prompt.getAttribute('aria-controls')).toBe('composerInlineList');
    expect(menu.onPromptKeydown(key('Enter'))).toBe(false);

    expect(menu.onPromptKeydown(key('ArrowDown'))).toBe(true);
    expect(prompt.hasAttribute('aria-activedescendant')).toBe(true);
    menu.updateInline('goa');
    menu.updateInline('go');
    expect(prompt.hasAttribute('aria-activedescendant')).toBe(false);
    expect(menu.onPromptKeydown(key('Enter'))).toBe(false);
    expect(menu.onPromptKeydown(key('ArrowDown'))).toBe(true);
    expect(menu.onPromptKeydown(key('Enter', { isComposing: true }))).toBe(false);
    expect(menu.onPromptKeydown(key('Enter', { shiftKey: true }))).toBe(false);
    expect(menu.onPromptKeydown(key('Enter'))).toBe(true);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(goal, 'inline');
    expect(prompt.value).toBe('/go');

    menu.updateInline('tool');
    expect(menu.onPromptKeydown(key('Escape'))).toBe(true);
    menu.updateInline('tool');
    expect(element('composerInlineMenu').classList.contains('hidden')).toBe(true);
    expect(prompt.hasAttribute('aria-controls')).toBe(false);
  });

  it('removes a chip independently and lets native editing replace the whole draft', () => {
    const chip = element('composerCatalogChip');
    prompt.value = 'Keep this objective';
    prompt.focus();
    prompt.setSelectionRange(0, 0);
    menu.setSelection(goal);
    expect(chip.textContent?.trim()).toBe('/goal');
    expect(chip.getAttribute('aria-label')).toBe('Remove /goal');
    expect(menu.onPromptKeydown(key('Backspace'))).toBe(true);
    expect(prompt.value).toBe('Keep this objective');
    expect(chip.classList.contains('hidden')).toBe(true);

    menu.setSelection(goal);
    prompt.select();
    const replace = new InputEvent('beforeinput', { inputType: 'insertFromPaste', cancelable: true });
    expect(prompt.dispatchEvent(replace)).toBe(true);
    expect(chip.classList.contains('hidden')).toBe(true);
    expect(onRemove).toHaveBeenCalledTimes(2);
  });

  it('opens attachments while the catalog is gated and disables no-body commands with an ordinary draft', () => {
    menu.update({ catalogEnabled: false });
    trigger.click();
    expect(onOpen).not.toHaveBeenCalled();
    expect(element('composerCatalogSearch').classList.contains('hidden')).toBe(true);
    element<HTMLButtonElement>('attachFiles').click();
    expect(onAttach).toHaveBeenCalledOnce();

    trigger.click();
    prompt.value = 'Original draft';
    menu.update({ catalogEnabled: true });
    expect(onOpen).toHaveBeenCalledOnce();
    menu.setCatalog([context]);
    expect(command('/context')?.disabled).toBe(true);
    expect(command('/context')?.textContent).toContain('Clear the draft text');
    expect(onOpen).toHaveBeenCalledOnce();
    menu.update({ catalogEnabled: false });
    expect(command('/context')).toBeNull();
    expect(element('addMenu').classList.contains('hidden')).toBe(false);
  });
});
