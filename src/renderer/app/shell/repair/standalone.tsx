import { RepairMode } from '@shared/app/repairMode';
import { createRoot } from 'react-dom/client';

import { repairModeTranslations } from '@/services/i18n/repairModeTranslations';

import RepairModePanel from './RepairModePanel';

const root = document.getElementById('repair-mode-root');
if (!root) throw new Error('Repair window root missing');

const api = window.repairMode;
const language = navigator.language.startsWith('zh') ? 'zh' : 'en';
const copy = repairModeTranslations[language];
document.documentElement.lang = language;

createRoot(root).render(
  <main className="repair-standalone">
    {api ? (
      <RepairModePanel mode={RepairMode.Maintenance} api={api} language={language} />
    ) : (
      <section className="repair-panel">
        <header className="repair-panel-header">
          <h1>{copy.repairModeMaintenanceTitle}</h1>
        </header>
        <div className="repair-panel-body">
          <div className="repair-overview" data-tone="attention" role="alert">
            <div className="repair-overview-text">
              <h2>{copy.repairModeConnectFailed}</h2>
              <p>{import.meta.env.DEV ? copy.repairModeDevelopmentUnavailable : copy.repairModeStandaloneUnavailable}</p>
            </div>
          </div>
        </div>
      </section>
    )}
  </main>,
);
