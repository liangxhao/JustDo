import { Cog6ToothIcon } from '@heroicons/react/24/outline';
import { useId, useState } from 'react';

import { acceptsExtensionConfigurationValue, type ExtensionConfigurationChange, type ExtensionConfigurationField } from '@shared/plugins/extension-configuration.js';
import { PluginDetail } from '@/features/plugins/shared/plugin-hub';
import { i18nService } from '@/services/i18n';

const copy = {
  zh: {
    title: '扩展设置', save: '保存', reset: '恢复默认', default: '默认', enabled: '开', disabled: '关',
    failed: '无法保存扩展设置。请核对参数，或关闭后重新打开设置。', required: '请填写此项。', invalid: '请输入有效值。',
    integer: '整数', minimumLength: (length: number) => `至少 ${length} 个字符`, maximumLength: (length: number) => `最多 ${length} 个字符`,
    uri: '有效的 URI', uriReference: '有效的 URI 或相对地址', separator: '，',
  },
  en: {
    title: 'Extension settings', save: 'Save', reset: 'Reset to default', default: 'Default', enabled: 'On', disabled: 'Off',
    failed: 'Could not save extension settings. Check the values or reopen settings.', required: 'Fill in this field.', invalid: 'Enter a valid value.',
    integer: 'Integer', minimumLength: (length: number) => `At least ${length} characters`, maximumLength: (length: number) => `At most ${length} characters`,
    uri: 'Valid URI', uriReference: 'Valid URI or relative address', separator: ', ',
  },
};

function enteredValue(field: ExtensionConfigurationField, input: string | null) {
  if (input === null) return null;
  if (field.type === 'boolean') return input === 'true';
  if (field.type === 'number' || field.type === 'integer') return input === '' ? null : Number(input);
  return input;
}

function validationMessage(field: ExtensionConfigurationField, value: ReturnType<typeof enteredValue>, t: (typeof copy)[keyof typeof copy]) {
  if (value === null) return field.required && field.defaultValue === undefined ? t.required : undefined;
  if (acceptsExtensionConfigurationValue(field, value)) return;
  const rules = [
    field.type === 'integer' && t.integer,
    field.minimum !== undefined && `≥ ${field.minimum}`,
    field.maximum !== undefined && `≤ ${field.maximum}`,
    field.exclusiveMinimum !== undefined && `> ${field.exclusiveMinimum}`,
    field.exclusiveMaximum !== undefined && `< ${field.exclusiveMaximum}`,
    field.minLength !== undefined && t.minimumLength(field.minLength),
    field.maxLength !== undefined && t.maximumLength(field.maxLength),
    field.format === 'uri' && t.uri,
    field.format === 'uri-reference' && t.uriReference,
  ].filter(Boolean);
  return rules.length ? rules.join(t.separator) : t.invalid;
}

export function ExtensionConfigurationDialog({ name, fields, busy, saving, failed, onClose, onSave }: {
  name: string; fields: readonly ExtensionConfigurationField[];
  busy: boolean; saving: boolean; failed: boolean;
  onClose(): void; onSave(changes: ExtensionConfigurationChange[]): void;
}) {
  const t = copy[i18nService.getLanguage()];
  const id = useId();
  const [draft, setDraft] = useState<Record<string, string | null>>({});
  const inputs = fields.map(field => {
    const touched = Object.hasOwn(draft, field.path);
    const input = touched ? draft[field.path] : field.value === undefined ? null : String(field.value);
    const value = enteredValue(field, input);
    return { field, touched, input, value, error: validationMessage(field, value, t) };
  });
  const edits = inputs.flatMap(({ field, touched, value }) =>
    touched && value !== (field.value ?? null) ? [{ path: field.path, value }] : []);
  const canSave = !busy && !inputs.some(input => input.error) && edits.length > 0;

  return <PluginDetail className="extension-configuration" title={name + ' · ' + t.title} tone="violet"
    icon={<Cog6ToothIcon aria-hidden="true" />} busy={saving} onClose={onClose}
    actions={<button type="submit" className="plugin-hub-action save-extension-configuration" data-primary="true"
      form={id} disabled={!canSave}>{t.save}</button>}>
    <form id={id} onSubmit={event => { event.preventDefault(); if (canSave) onSave(edits); }}>
      {inputs.map(({ field, touched, input, error }, index) => {
        const inputId = id + '-' + index;
        const isSelect = !!field.choices || field.type === 'boolean';
        const choices = field.choices ?? [true, false];
        const set = (next: string | null) => setDraft(current => ({ ...current, [field.path]: next }));
        const label = (choice: string | number | boolean) => typeof choice === 'boolean' ? choice ? t.enabled : t.disabled : String(choice);
        const helpId = field.help ? inputId + '-help' : undefined;
        const errorId = touched && error ? inputId + '-error' : undefined;
        const description = [helpId, errorId].filter(Boolean).join(' ') || undefined;
        const required = !!field.required && field.defaultValue === undefined;
        return <div className="extension-configuration-field" key={field.path}>
          <label htmlFor={inputId}>{field.label}{required && <span aria-hidden="true"> *</span>}</label>
          {isSelect ? <select id={inputId} data-configuration-path={field.path} value={input === null ? '' : String(choices.findIndex(choice => String(choice) === input))}
            aria-describedby={description} aria-invalid={!!errorId} required={required} disabled={busy} data-dialog-focus={index === 0 || undefined}
            onChange={event => set(event.currentTarget.value === '' ? null : String(choices[Number(event.currentTarget.value)]))}>
            <option value="">{field.defaultValue === undefined ? t.default : t.default + ' · ' + label(field.defaultValue)}</option>
            {choices.map((choice, choiceIndex) => <option key={choiceIndex} value={choiceIndex}>{label(choice)}</option>)}
          </select> : <div className="extension-configuration-control">
            <input id={inputId} data-configuration-path={field.path} value={input ?? ''} aria-describedby={description}
              aria-invalid={!!errorId} aria-required={required}
              type={field.type === 'string' ? 'text' : 'number'} step={field.type === 'number' ? 'any' : undefined}
              placeholder={field.defaultValue === undefined ? undefined : String(field.defaultValue)}
              required={required && field.type !== 'string'} disabled={busy} data-dialog-focus={index === 0 || undefined}
              onChange={event => set(event.currentTarget.value)} />
            <button type="button" className="plugin-hub-action" disabled={busy || input === null || required}
              onClick={() => set(null)}>{t.reset}</button>
          </div>}
          {field.help && <p id={helpId}>{field.help}</p>}
          {errorId && <p id={errorId} role="alert">{error}</p>}
        </div>;
      })}
      {failed && <p role="alert">{t.failed}</p>}
    </form>
  </PluginDetail>;
}
