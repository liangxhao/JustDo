import { StartupCompatibilityErrorCode } from '../../shared/app/startup/versionPolicy';
import { StorageMaintenancePhase, type StorageMaintenanceStatus } from '../../shared/storage/storageRelocation';
import { describeStorageSystemReason } from './storageStartupFailure';

const reasons: Record<string, readonly [string, string]> = {
  'unsupported-entry': ['发现无法安全复制的文件或目录联接。请检查出错位置及其来源。', 'An entry cannot be copied safely. Check the file or directory link at the failed location.'],
  'source-changed': ['无法继续读取源文件或数据库快照。请检查出错路径，再重试迁移。', 'Reading the source file or database snapshot could not continue. Check the failed path and retry the move.'],
  'target-changed': ['无法确认目标位置属于本次迁移。请检查目标磁盘并重新选择空文件夹。', 'The destination could not be confirmed for this move. Check the drive and choose an empty folder again.'],
  'target-verification': ['目标文件未写完整，或目标目录中的文件与本次复制结果不符。请检查目标磁盘后重新迁移。', 'A destination file was not fully written or the destination folder does not match the completed copy. Check the destination drive before starting a new move.'],
  'credential-access': ['无法为运行时要求保护的凭据文件或凭据读取程序设置权限。请选择允许修改该文件权限的目标位置。', 'The runtime requires restricted access to this credential file or credential reader. Choose a destination where the file permissions can be set.'],
  'native-source-config': ['无法读取原位置的运行配置。请在原位置修复配置后重新迁移。', 'The original runtime configuration could not be read. Repair it in the original location before starting a new move.'],
  'native-source-inventory': ['无法读取或确认原位置的会话数据库。请检查出错位置，关闭占用该文件的程序后重试。', 'The session database in the original location could not be read or identified. Check the failed location and close any app using the file before retrying.'],
  'native-source-external': ['需要随会话迁移的数据库位于当前数据目录之外。请检查自定义会话存储路径。', 'A database needed for the session move is outside the current data folder. Check the custom session storage path.'],
  'native-source-changed': ['迁移期间原位置的运行配置或数据库标识发生变化。请关闭仍在写入原目录的程序。', 'The original runtime configuration or database identity changed during the move. Close programs still writing to that folder.'],
  [StartupCompatibilityErrorCode.NativeSchemaUnsupported]: ['当前应用版本无法打开该版本的会话数据库。请使用支持此数据版本的应用。', 'This app version cannot open the session database schema. Use an app version that supports this data.'],
  'retirement-unconfirmed': ['无法确认迁移进程已退出。请关闭迁移窗口，等待后台进程退出后重新打开应用。', 'A migration process could not be confirmed stopped. Close this window, wait for background processes to exit, then reopen the app.'],
};

const phaseReasons: Record<StorageMaintenancePhase, readonly [string, string]> = {
  [StorageMaintenancePhase.RetiringProcesses]: ['无法确认原应用与后台进程已经退出。请关闭仍在运行的相关程序，再检查退出状态。', 'The original app and its background processes could not be confirmed stopped. Close any that are still running and check exit status again.'],
  [StorageMaintenancePhase.PreparingData]: ['无法为原位置创建一致的会话数据库快照。请核对源目录和目标磁盘，必要时从原位置运行修复。', 'A consistent session database snapshot could not be prepared. Check the original folder and destination drive. Run repair in the original location if needed.'],
  [StorageMaintenancePhase.CopyingData]: ['无法完成复制或核对目标文件。请检查原目录的读取权限、目标目录的写入权限以及剩余磁盘空间。', 'Copying or verifying the files could not be completed. Check read access to the original folder, write access to the destination, and free disk space.'],
  [StorageMaintenancePhase.PreparingDestination]: ['无法在目标目录完成配置和会话数据库检查。请检查目标磁盘是否已连接，以及目标目录是否可写。', 'Configuration and session database preparation could not finish in the destination. Check that the drive is connected and the destination folder is writable.'],
  [StorageMaintenancePhase.SwitchingLocation]: ['无法完成数据位置记录的更新或迁移进程交接。请确认两个目录仍然可用。', 'The saved location update or the migration process handoff could not finish. Check that both folders are still available.'],
  [StorageMaintenancePhase.CleaningSource]: ['新位置已启用，但迁移完成记录未能保存。请核对配置目录权限和可用空间，再重试。', 'The new folder is active, but the completion record could not be saved. Check the configuration folder permissions and available space, then retry.'],
};

export function describeStorageRelocationFailure(
  code: string | undefined,
  phase: StorageMaintenanceStatus['phase'],
  language: StorageMaintenanceStatus['language'],
): string | undefined {
  const index = language === 'zh' ? 0 : 1;
  if (code) {
    const system = describeStorageSystemReason(code === 'SQLITE_FULL' ? 'ENOSPC' : code, language);
    if (system) return system;
    if (code.startsWith('SQLITE_READONLY')) return language === 'zh'
      ? '会话数据库以只读状态打开。请检查文件属性和当前账户的写入权限。'
      : 'The session database opened read-only. Check the file attributes and your account’s write permissions.';
    if (code.startsWith('SQLITE_CANTOPEN')) return language === 'zh'
      ? '无法打开会话数据库。请确认对应磁盘、文件和目录权限。'
      : 'The session database could not be opened. Check the drive, file, and folder permissions.';
    if (Object.hasOwn(reasons, code)) return reasons[code][index];
  }
  return phase && phaseReasons[phase][index];
}
