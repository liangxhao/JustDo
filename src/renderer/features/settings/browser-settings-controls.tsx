import { ChevronDownIcon } from '@heroicons/react/24/outline';
import type { ButtonHTMLAttributes, SelectHTMLAttributes } from 'react';

export function BrowserSettingsSelect(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return <span className="browser-settings-select">
    <select {...props} />
    <ChevronDownIcon aria-hidden="true" />
  </span>;
}

export function BrowserSettingsSwitch(props: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'role' | 'type'>) {
  return <button {...props} className="browser-settings-switch" type="button" role="switch">
    <span aria-hidden="true" />
  </button>;
}
