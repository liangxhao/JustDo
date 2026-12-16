import { ArrowUpRightIcon } from '@heroicons/react/24/outline';
import type { ComponentPropsWithoutRef } from 'react';

import { WorkspaceFileIcon } from './file-type-icon';
import './message-file-card.css';

type Props = Omit<ComponentPropsWithoutRef<'button'>, 'children' | 'type'> & { name: string };

export function MessageFileCard({ name, className, ...button }: Props) {
  return <button {...button} type="button" className={className ? 'chat-file-card ' + className : 'chat-file-card'}>
    <WorkspaceFileIcon name={name} />
    <span className="chat-file-name">{name}</span>
    <ArrowUpRightIcon className="chat-file-open" aria-hidden="true" />
  </button>;
}
