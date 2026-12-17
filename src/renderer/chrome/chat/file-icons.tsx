import { renderToStaticMarkup } from 'react-dom/server';

import { WorkspaceFileIcon } from '@/features/cowork/components/shared/file-type-icon';

export function renderFileIcon(name: string) {
  return renderToStaticMarkup(<WorkspaceFileIcon name={name} />);
}
