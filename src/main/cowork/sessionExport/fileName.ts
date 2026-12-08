import { CoworkSessionExportFormat } from '../../../shared/cowork/sessionExport';
import { isWorkspaceFileName } from '../../../shared/preview/workspaceFiles';

export function buildSessionExportFileName(
  title: string,
  format: CoworkSessionExportFormat = CoworkSessionExportFormat.Json,
): string {
  const safeTitle = title
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  const suggested = `${safeTitle || 'conversation'}.${format}`;
  return isWorkspaceFileName(suggested) ? suggested : `conversation.${format}`;
}
