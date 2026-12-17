import { AppUpdateIpc } from '../../../shared/app/appUpdate.js';
import type { AutoUpdateService } from '../../core/app/autoUpdateService.js';

export function connectAutoUpdate(
  listen: (channel: string, handler: (value: unknown) => unknown) => void,
  service: AutoUpdateService,
) {
  listen(AppUpdateIpc.GetState, () => service.state());
  listen(AppUpdateIpc.Check, () => service.check());
  listen(AppUpdateIpc.Download, () => service.download());
  listen(AppUpdateIpc.Install, () => service.install());
  listen(AppUpdateIpc.GetPreferences, () => service.preferences());
  listen(AppUpdateIpc.SetCheckFrequency, frequency => service.setCheckFrequency(frequency));
  listen(AppUpdateIpc.GetReleaseHistory, () => service.releaseHistory());
}
