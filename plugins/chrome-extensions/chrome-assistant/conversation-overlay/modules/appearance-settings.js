import { initializeAppearance, THEMES } from './appearance.js';
import { setOptionsText } from './options-i18n.js';

const THEME_LABELS = {
  dark: 'themeDark',
  light: 'themeLight',
  warm: 'themeWarm',
  blue: 'themeBlue',
  system: 'themeSystem',
};

const section = document.getElementById('appearance');
const make = (tag, key, parent) => {
  const node = document.createElement(tag);
  if (key) setOptionsText(node, key);
  parent.append(node);
  return node;
};
const heading = make('div', null, section);
heading.className = 'panel-heading';
make('h2', 'appearanceTitle', heading).id = 'appearanceTitle';
const row = make('div', null, section);
row.className = 'settings-row';
const description = make('div', null, row);
description.className = 'row-label';
const label = make('label', 'appearanceTheme', description);
label.htmlFor = 'chatTheme';
make('p', 'appearanceHint', description).className = 'appearance-hint';
const select = make('select', null, row);
select.id = label.htmlFor;
select.disabled = true;
for (const value of THEMES) make('option', THEME_LABELS[value], select).value = value;

const preview = make('div', null, section);
preview.className = 'appearance-preview';
make('strong', 'appearancePreview', preview);
make('p', 'appearanceQuestion', preview).className = 'preview-question';
make('p', 'appearanceReply', preview);
make('div', 'appearancePrompt', preview).className = 'appearance-composer';
const status = make('p', null, section);
status.className = 'feedback';
status.setAttribute('role', 'status');

let saved = 'light';
const appearance = await initializeAppearance({
  onChange: value => {
    saved = value;
    select.value = value;
  },
});
window.addEventListener('pagehide', appearance.dispose, { once: true });
select.disabled = false;
select.addEventListener('change', async () => {
  select.disabled = true;
  setOptionsText(status, '');
  try {
    await appearance.select(select.value);
    setOptionsText(status, 'appearanceSaved');
    status.dataset.error = 'false';
  } catch {
    select.value = saved;
    setOptionsText(status, 'appearanceSaveFailed');
    status.dataset.error = 'true';
  } finally {
    select.disabled = false;
  }
});
