import type { CoworkSessionMessageSearchMatch } from '@shared/cowork/sessionSearch';
import { useSelector } from 'react-redux';

import CoworkSearchModal from '@/features/cowork/components/sessions/CoworkSearchModal';
import {
  selectCoworkSessions,
  selectCurrentSessionId,
  selectGroups,
  selectSessionDirectory,
} from '@/features/cowork/coworkSelectors';

import { isShellSessionVisible } from './shellSessions';

interface ApplicationSessionSearchProps {
  onClose: () => void;
  suspended: boolean;
  onSelectSession: (sessionId: string, match?: CoworkSessionMessageSearchMatch) => Promise<boolean>;
}

export default function ApplicationSessionSearch({
  onClose,
  onSelectSession,
  suspended,
}: ApplicationSessionSearchProps) {
  const sessions = useSelector(selectCoworkSessions);
  const directory = useSelector(selectSessionDirectory);
  const groups = useSelector(selectGroups);
  const currentSessionId = useSelector(selectCurrentSessionId);
  const scopeSessionIds = directory.filter(isShellSessionVisible).map(session => session.id);
  const scope = new Set(scopeSessionIds);

  return (
    <CoworkSearchModal
      isOpen
      suspended={suspended}
      onClose={onClose}
      sessions={sessions.filter(session => scope.has(session.id))}
      scopeSessionIds={scopeSessionIds}
      groups={groups}
      currentSessionId={currentSessionId}
      onSelectSession={onSelectSession}
    />
  );
}
