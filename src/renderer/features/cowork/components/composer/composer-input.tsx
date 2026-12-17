import { forwardRef, type ComponentPropsWithoutRef } from 'react';
import { ArrowUpIcon } from '@heroicons/react/24/outline';

import { meetsSendShortcut } from '@shared/app/shortcuts.js';
import { usePreferences } from '@/services/rendererPreferences';

type InputProps = ComponentPropsWithoutRef<'textarea'> & { submitShortcut?: () => void };

export const ComposerInput = forwardRef<HTMLTextAreaElement, InputProps>(function ComposerInput(
  { onKeyDown, submitShortcut, ...props }, ref,
) {
  const { shortcuts } = usePreferences();
  return <textarea {...props} ref={ref} className="composer-input" onKeyDown={event => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    onKeyDown?.(event);
    if (event.defaultPrevented || !submitShortcut || !meetsSendShortcut(event, shortcuts)) return;
    event.preventDefault();
    if (!event.repeat) submitShortcut();
  }} />;
});

export function ComposerAction({ id, kind, label, disabled, onClick }: {
  id: string; kind: 'send' | 'stop'; label: string; disabled: boolean; onClick(): void;
}) {
  return <span id={id} className="composer-action">
    <button type="button" title={label} aria-label={label} disabled={disabled} onClick={onClick}>
      {kind === 'send' ? <ArrowUpIcon aria-hidden="true" /> : <i aria-hidden="true" />}
    </button>
  </span>;
}
