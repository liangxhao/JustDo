import type { CoworkSessionMessageSearchMatch } from '@shared/cowork/sessionSearch';
import { useSelector } from 'react-redux';

import CoworkSearchModal from '@/features/cowork/components/sessions/CoworkSearchModal';
import {
  selectCoworkSessions,
  selectCurrentSessionId,
  selectGroups,
  selectSessionDirectory,
} from '@/features/cowork/coworkSelectors';

import { isShellSessionInScope, isShellSessionVisible } from './shellSessions';

interface ApplicationSessionSearchProps {
  externalOnly: boolean;
  onClose: () => void;
  suspended: boolean;
  onSelectSession: (sessionId: string, match?: CoworkSessionMessageSearchMatch) => Promise<boolean>;
}

export default function ApplicationSessionSearch({
  externalOnly,
  onClose,
  onSelectSession,
  suspended,
}: ApplicationSessionSearchProps) {
  const sessions = useSelector(selectCoworkSessions);
  const directory = useSelector(selectSessionDirectory);
  const groups = useSelector(selectGroups);
  const currentSessionId = useSelector(selectCurrentSessionId);
  const scopeSessionIds = directory
    .filter(session => isShellSessionInScope(session, externalOnly) && isShellSessionVisible(session))
    .map(session => session.id);
  const scope = new Set(scopeSessionIds);

  return (
    <CoworkSearchModal
      isOpen
      suspended={suspended}
      onClose={onClose}
      sessions={sessions.filter(session => scope.has(session.id))}
      scopeSessionIds={scopeSessionIds}
      groups={externalOnly ? [] : groups}
      currentSessionId={currentSessionId}
      onSelectSession={onSelectSession}
    />
  );
}
