import childProcess from 'child_process';
import fs from 'fs';
import path from 'path';

export type WindowsLockingProcess = {
  name: string;
  pid: number;
  serviceName?: string;
  path?: string;
  /** Full Windows FILETIME, kept as a decimal string to preserve every bit. */
  creationTime?: string;
};

export type WindowsLockDiagnosticResult = {
  available: boolean;
  processes: WindowsLockingProcess[];
};

const RESTART_MANAGER_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class JustDoRestartManager {
  private const int CCH_RM_MAX_APP_NAME = 255;
  private const int CCH_RM_MAX_SVC_NAME = 63;

  [StructLayout(LayoutKind.Sequential)]
  public struct RM_UNIQUE_PROCESS {
    public int dwProcessId;
    public System.Runtime.InteropServices.ComTypes.FILETIME ProcessStartTime;
  }

  public enum RM_APP_TYPE {
    RmUnknownApp = 0,
    RmMainWindow = 1,
    RmOtherWindow = 2,
    RmService = 3,
    RmExplorer = 4,
    RmConsole = 5,
    RmCritical = 1000
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct RM_PROCESS_INFO {
    public RM_UNIQUE_PROCESS Process;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = CCH_RM_MAX_APP_NAME + 1)]
    public string strAppName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = CCH_RM_MAX_SVC_NAME + 1)]
    public string strServiceShortName;
    public RM_APP_TYPE ApplicationType;
    public uint AppStatus;
    public uint TSSessionId;
    [MarshalAs(UnmanagedType.Bool)]
    public bool bRestartable;
  }

  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
  public static extern int RmStartSession(out uint sessionHandle, int sessionFlags, string sessionKey);

  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
  public static extern int RmRegisterResources(
    uint sessionHandle,
    uint fileCount,
    string[] fileNames,
    uint applicationCount,
    RM_UNIQUE_PROCESS[] applications,
    uint serviceCount,
    string[] serviceNames);

  [DllImport("rstrtmgr.dll")]
  public static extern int RmGetList(
    uint sessionHandle,
    out uint processInfoNeeded,
    ref uint processInfoCount,
    [In, Out] RM_PROCESS_INFO[] affectedApps,
    ref uint rebootReasons);

  [DllImport("rstrtmgr.dll")]
  public static extern int RmEndSession(uint sessionHandle);
}

public static class JustDoHandleScanner {
  private const int SystemExtendedHandleInformation = 64;
  private const int StatusInfoLengthMismatch = unchecked((int)0xC0000004);
  private const int FileInternalInformation = 6;
  private const int FileProcessIdsUsingFileInformation = 47;
  private const int ErrorSharingViolation = 32;
  private const int TokenStatisticsInformation = 10;
  private const int TokenSessionId = 12;
  private const uint ProcessTerminate = 0x0001;
  private const uint ProcessDuplicateHandle = 0x0040;
  private const uint ProcessQueryLimitedInformation = 0x1000;
  private const uint Synchronize = 0x00100000;
  private const uint DuplicateSameAccess = 0x00000002;
  private const uint FileTypeDisk = 0x0001;
  private const uint WaitSignaled = 0;
  private const uint WaitTimeout = 258;
  private const uint ShareReadWriteDelete = 7;
  private const uint OpenExisting = 3;
  private const uint OpenDirectoryOrReparsePoint = 0x02200000;
  private const uint FileAttributeDirectory = 0x10;
  private const uint FileAttributeReparsePoint = 0x400;
  private const uint DeleteAccess = 0x00010000;
  private const uint DriveFixed = 3;
  private const uint TokenQuery = 0x0008;

  [StructLayout(LayoutKind.Sequential)]
  private struct SYSTEM_HANDLE_TABLE_ENTRY_INFO_EX {
    public IntPtr Object;
    public IntPtr UniqueProcessId;
    public IntPtr HandleValue;
    public uint GrantedAccess;
    public ushort CreatorBackTraceIndex;
    public ushort ObjectTypeIndex;
    public uint HandleAttributes;
    public uint Reserved;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct FileInformation {
    public uint Attributes;
    public System.Runtime.InteropServices.ComTypes.FILETIME CreationTime;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastAccessTime;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWriteTime;
    public uint VolumeSerialNumber;
    public uint FileSizeHigh;
    public uint FileSizeLow;
    public uint NumberOfLinks;
    public uint FileIndexHigh;
    public uint FileIndexLow;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct IoStatusBlock {
    public IntPtr Status;
    public UIntPtr Information;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct TokenStatistics {
    public long TokenId;
    public long AuthenticationId;
    public long ExpirationTime;
    public uint TokenType;
    public uint ImpersonationLevel;
    public uint DynamicCharged;
    public uint DynamicAvailable;
    public uint GroupCount;
    public uint PrivilegeCount;
    public long ModifiedId;
  }

  public sealed class LockingProcess {
    public string name { get; set; }
    public int pid { get; set; }
    public string path { get; set; }
    public string creationTime { get; set; }
  }

  [DllImport("ntdll.dll")]
  private static extern int NtQuerySystemInformation(
    int systemInformationClass,
    IntPtr systemInformation,
    int systemInformationLength,
    out int returnLength);

  [DllImport("ntdll.dll")]
  private static extern int NtQueryInformationFile(IntPtr file, out IoStatusBlock ioStatus,
    IntPtr information, int length, int informationClass);

  [DllImport("ntdll.dll", EntryPoint = "NtQueryInformationFile")]
  private static extern int NtQueryFileIndex(IntPtr file, out IoStatusBlock ioStatus,
    out ulong fileIndex, int length, int informationClass);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern IntPtr OpenProcess(uint desiredAccess, bool inheritHandle, int processId);

  [DllImport("advapi32.dll")]
  private static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);

  [DllImport("advapi32.dll", EntryPoint = "GetTokenInformation")]
  private static extern bool GetTokenStatistics(IntPtr token, int informationClass,
    out TokenStatistics statistics, int length, out int written);

  [DllImport("advapi32.dll", EntryPoint = "GetTokenInformation")]
  private static extern bool GetTokenSessionId(IntPtr token, int informationClass,
    out uint sessionId, int length, out int written);

  [DllImport("user32.dll")]
  private static extern IntPtr GetShellWindow();

  [DllImport("user32.dll")]
  private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern IntPtr CreateFile(string name, uint access, uint share, IntPtr security,
    uint disposition, uint flags, IntPtr template);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern IntPtr ReOpenFile(IntPtr file, uint access, uint share, uint flags);

  [DllImport("kernel32.dll")]
  private static extern bool GetFileInformationByHandle(IntPtr handle, out FileInformation information);

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
  private static extern bool GetVolumePathName(string path, StringBuilder volume, int length);

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
  private static extern uint GetDriveType(string rootPath);

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
  private static extern bool GetVolumeInformationByHandleW(IntPtr handle, IntPtr volumeName,
    int volumeNameLength, out uint serial, out uint maxComponentLength, out uint flags,
    StringBuilder fileSystemName, int fileSystemNameLength);

  [DllImport("kernel32.dll")]
  private static extern bool GetProcessTimes(IntPtr process, out long creation, out long exit, out long kernel, out long user);

  [DllImport("kernel32.dll")]
  private static extern bool IsProcessCritical(IntPtr process, out bool critical);

  [DllImport("kernel32.dll")]
  private static extern bool TerminateProcess(IntPtr process, uint exitCode);

  [DllImport("kernel32.dll")]
  private static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
  private static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder name, ref uint length);

  [DllImport("kernel32.dll", SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static extern bool DuplicateHandle(
    IntPtr sourceProcessHandle,
    IntPtr sourceHandle,
    IntPtr targetProcessHandle,
    out IntPtr targetHandle,
    uint desiredAccess,
    bool inheritHandle,
    uint options);

  [DllImport("kernel32.dll")]
  private static extern IntPtr GetCurrentProcess();

  [DllImport("kernel32.dll", SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static extern bool CloseHandle(IntPtr handle);

  [DllImport("kernel32.dll")]
  private static extern uint GetFileType(IntPtr handle);

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern uint GetFinalPathNameByHandle(
    IntPtr fileHandle,
    [Out] StringBuilder filePath,
    uint filePathLength,
    uint flags);

  private static string NormalizePath(string value) {
    if (String.IsNullOrWhiteSpace(value)) return String.Empty;
    if (value.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase)) {
      value = @"\\" + value.Substring(8);
    } else if (value.StartsWith(@"\\?\", StringComparison.OrdinalIgnoreCase)) {
      value = value.Substring(4);
    }
    return value.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
  }

  private static bool IsWithinTarget(string candidate, string target, bool exact,
    StringComparison comparison = StringComparison.OrdinalIgnoreCase) {
    if (candidate.Equals(target, comparison)) return true;
    return !exact && candidate.StartsWith(target + Path.DirectorySeparatorChar, comparison);
  }

  private static IntPtr ReadHandleTable() {
    int bufferLength = 1024 * 1024;
    while (true) {
      var buffer = Marshal.AllocHGlobal(bufferLength);
      int requiredLength;
      int status = NtQuerySystemInformation(SystemExtendedHandleInformation, buffer, bufferLength, out requiredLength);
      if (status == 0) return buffer;
      Marshal.FreeHGlobal(buffer);
      if (status != StatusInfoLengthMismatch) return IntPtr.Zero;
      bufferLength = Math.Max(bufferLength * 2, requiredLength + 65536);
    }
  }

  private static string ReadHandlePath(IntPtr process, IntPtr handle) {
    FileInformation ignored;
    return ReadHandlePath(process, handle, false, out ignored);
  }

  private static string ReadHandlePath(IntPtr process, IntPtr handle, bool readIdentity, out FileInformation identity) {
    identity = new FileInformation();
    IntPtr duplicate;
    if (!DuplicateHandle(process, handle, GetCurrentProcess(), out duplicate, 0, false, DuplicateSameAccess)) return null;
    try {
      if (GetFileType(duplicate) != FileTypeDisk ||
          (readIdentity && !ReadHeldFileIdentity(duplicate, out identity))) return null;
      return ReadFilePath(duplicate);
    } finally {
      CloseHandle(duplicate);
    }
  }

  private static bool ReadHeldFileIdentity(IntPtr file, out FileInformation identity) {
    if (GetFileInformationByHandle(file, out identity)) return true;
    // Current-directory handles lack FILE_READ_ATTRIBUTES. The same handle can still report its NTFS index and volume.
    IoStatusBlock io;
    ulong inode;
    uint device, maxLength, flags;
    if (NtQueryFileIndex(file, out io, out inode, sizeof(ulong), FileInternalInformation) != 0 ||
        io.Information.ToUInt64() != sizeof(ulong) ||
        !GetVolumeInformationByHandleW(file, IntPtr.Zero, 0, out device, out maxLength, out flags, null, 0)) return false;
    identity = new FileInformation();
    identity.VolumeSerialNumber = device;
    identity.FileIndexHigh = (uint)(inode >> 32);
    identity.FileIndexLow = (uint)inode;
    return true;
  }

  private static string ReadFilePath(IntPtr handle) {
    var pathBuffer = new StringBuilder(32768);
    uint length = GetFinalPathNameByHandle(handle, pathBuffer, (uint)pathBuffer.Capacity, 0);
    return length == 0 || length >= pathBuffer.Capacity ? null : NormalizePath(pathBuffer.ToString());
  }

  private static bool HasExpectedDirectoryIdentity(string directory, string canonicalPath, uint device, ulong inode) {
    // Metadata access and full sharing leave other processes free to use the directory.
    IntPtr handle = CreateFile(directory, 0, ShareReadWriteDelete, IntPtr.Zero, OpenExisting,
      OpenDirectoryOrReparsePoint, IntPtr.Zero);
    if (handle == new IntPtr(-1)) return false;
    try {
      FileInformation information;
      return GetFileInformationByHandle(handle, out information) &&
        (information.Attributes & (FileAttributeDirectory | FileAttributeReparsePoint)) == FileAttributeDirectory &&
        information.VolumeSerialNumber == device &&
        ((ulong)information.FileIndexHigh << 32 | information.FileIndexLow) == inode &&
        String.Equals(ReadFilePath(handle), canonicalPath, StringComparison.Ordinal);
    } finally {
      CloseHandle(handle);
    }
  }

  private static bool IsSameFile(FileInformation observed, FileInformation current) {
    return ((observed.Attributes | current.Attributes) & FileAttributeReparsePoint) == 0 &&
      observed.VolumeSerialNumber == current.VolumeSerialNumber &&
      (observed.FileIndexHigh != 0 || observed.FileIndexLow != 0) &&
      observed.FileIndexHigh == current.FileIndexHigh && observed.FileIndexLow == current.FileIndexLow;
  }

  private static bool IsLocalNtfs(IntPtr file, string path) {
    var volume = new StringBuilder(32768);
    if (!GetVolumePathName(path, volume, volume.Capacity) || GetDriveType(volume.ToString()) != DriveFixed) return false;
    var type = new StringBuilder(32);
    uint serial, maxLength, flags;
    return GetVolumeInformationByHandleW(file, IntPtr.Zero, 0, out serial, out maxLength, out flags, type, type.Capacity) &&
      type.ToString() == "NTFS";
  }

  private static bool HasSoleOwner(IntPtr file, int pid) {
    // The system query returns all process IDs using this file, not their share modes.
    int length = 2 * IntPtr.Size;
    var data = Marshal.AllocHGlobal(length);
    try {
      IoStatusBlock io;
      return NtQueryInformationFile(file, out io, data, length, FileProcessIdsUsingFileInformation) == 0 &&
        io.Information.ToUInt64() == (ulong)length && Marshal.ReadInt32(data) == 1 &&
        Marshal.ReadIntPtr(data, IntPtr.Size).ToInt64() == pid;
    } finally {
      Marshal.FreeHGlobal(data);
    }
  }

  private static bool ConfirmsDeleteBlocker(string observed, FileInformation identity, int pid, bool holdsDescendant) {
    if (observed.Length < 3 || observed[1] != ':') return false;
    string absolute = @"\\?\" + observed;
    IntPtr metadata = CreateFile(absolute, 0, ShareReadWriteDelete, IntPtr.Zero, OpenExisting,
      OpenDirectoryOrReparsePoint, IntPtr.Zero);
    if (metadata == new IntPtr(-1)) return false;
    try {
      FileInformation current;
      if (!GetFileInformationByHandle(metadata, out current) || !IsSameFile(identity, current) ||
          !String.Equals(ReadFilePath(metadata), observed, StringComparison.Ordinal) ||
          !IsLocalNtfs(metadata, absolute)) return false;
      if (holdsDescendant) return true;
      if (!HasSoleOwner(metadata, pid)) return false;
      // Reopen files by handle. Windows requires a pathname open for directory sharing checks.
      bool directory = (current.Attributes & FileAttributeDirectory) != 0;
      IntPtr delete = directory
        ? CreateFile(absolute, DeleteAccess, ShareReadWriteDelete, IntPtr.Zero, OpenExisting, OpenDirectoryOrReparsePoint, IntPtr.Zero)
        : ReOpenFile(metadata, DeleteAccess, ShareReadWriteDelete, OpenDirectoryOrReparsePoint);
      if (delete != new IntPtr(-1)) {
        CloseHandle(delete);
        return false;
      }
      return Marshal.GetLastWin32Error() == ErrorSharingViolation && HasSoleOwner(metadata, pid) &&
        String.Equals(ReadFilePath(metadata), observed, StringComparison.Ordinal) &&
        (!directory || HasExpectedDirectoryIdentity(absolute, observed, identity.VolumeSerialNumber,
          (ulong)identity.FileIndexHigh << 32 | identity.FileIndexLow));
    } finally {
      CloseHandle(metadata);
    }
  }

  private static string ReadProcessImage(IntPtr process) {
    var image = new StringBuilder(32768);
    uint length = (uint)image.Capacity;
    return QueryFullProcessImageName(process, 0, image, ref length) ? NormalizePath(image.ToString()) : null;
  }

  private static string ReadProcessName(IntPtr process, int pid) {
    if (process != IntPtr.Zero) {
      string image = ReadProcessImage(process);
      if (image != null) return Path.GetFileNameWithoutExtension(image);
    }
    try {
      using (var fallback = Process.GetProcessById(pid)) return fallback.ProcessName;
    } catch { return "PID " + pid; }
  }

  private static string ReadCreationTime(IntPtr process) {
    long creation, exit, kernel, user;
    return GetProcessTimes(process, out creation, out exit, out kernel, out user)
      ? creation.ToString(CultureInfo.InvariantCulture) : null;
  }

  private static bool ReadInteractiveLogon(IntPtr process, out long authenticationId, out uint sessionId) {
    authenticationId = 0;
    sessionId = 0;
    IntPtr token;
    if (!OpenProcessToken(process, TokenQuery, out token)) return false;
    try {
      TokenStatistics statistics;
      int written;
      if (!GetTokenStatistics(token, TokenStatisticsInformation, out statistics,
          Marshal.SizeOf(typeof(TokenStatistics)), out written) ||
          !GetTokenSessionId(token, TokenSessionId, out sessionId, sizeof(uint), out written) || sessionId == 0) return false;
      authenticationId = statistics.AuthenticationId;
      return true;
    } finally {
      CloseHandle(token);
    }
  }

  private static bool CanTerminateAutomatically(IntPtr process, int pid) {
    IntPtr shell = GetShellWindow();
    uint shellPid;
    if (shell != IntPtr.Zero && (GetWindowThreadProcessId(shell, out shellPid) == 0 || shellPid == (uint)pid)) return false;
    // The helper inherits Main's primary token. Compare logon identities, not process names or account display names.
    long currentLogon, candidateLogon;
    uint currentSession, candidateSession;
    return ReadInteractiveLogon(GetCurrentProcess(), out currentLogon, out currentSession) &&
      ReadInteractiveLogon(process, out candidateLogon, out candidateSession) &&
      currentLogon == candidateLogon && currentSession == candidateSession;
  }

  public static bool Find(string targetPath, int priorityPid, bool exact, bool includeIdentity, Action<LockingProcess> report) {
    string target = NormalizePath(Path.GetFullPath(targetPath));
    IntPtr buffer = ReadHandleTable();
    if (buffer == IntPtr.Zero) return false;
    var processHandles = new Dictionary<int, IntPtr>();
    var matches = new HashSet<int>();
    try {
      long handleCount = Marshal.ReadIntPtr(buffer).ToInt64();
      int entrySize = Marshal.SizeOf(typeof(SYSTEM_HANDLE_TABLE_ENTRY_INFO_EX));
      int scannerPid = Process.GetCurrentProcess().Id;
      // Report the application's own handles before unrelated path queries can stall.
      for (int pass = 0; pass < 2; pass++) {
        long offset = IntPtr.Size * 2L;
        for (long index = 0; index < handleCount; index++, offset += entrySize) {
          IntPtr entryPointer = new IntPtr(buffer.ToInt64() + offset);
          var entry = (SYSTEM_HANDLE_TABLE_ENTRY_INFO_EX)Marshal.PtrToStructure(
            entryPointer, typeof(SYSTEM_HANDLE_TABLE_ENTRY_INFO_EX));
          int pid;
          try { pid = checked((int)entry.UniqueProcessId.ToInt64()); }
          catch { continue; }
          if (pid <= 0 || pid == scannerPid || matches.Contains(pid) ||
              ((pass == 0) != (pid == priorityPid))) continue;

          IntPtr sourceProcess;
          if (!processHandles.TryGetValue(pid, out sourceProcess)) {
            sourceProcess = includeIdentity
              ? OpenProcess(ProcessDuplicateHandle | ProcessQueryLimitedInformation, false, pid)
              : IntPtr.Zero;
            if (sourceProcess == IntPtr.Zero) sourceProcess = OpenProcess(ProcessDuplicateHandle, false, pid);
            processHandles[pid] = sourceProcess;
          }
          if (sourceProcess == IntPtr.Zero) continue;

          string heldPath = ReadHandlePath(sourceProcess, entry.HandleValue);
          if (heldPath == null || !IsWithinTarget(heldPath, target, exact)) continue;
          matches.Add(pid);
          report(new LockingProcess {
            name = ReadProcessName(includeIdentity ? sourceProcess : IntPtr.Zero, pid),
            pid = pid,
            path = includeIdentity ? heldPath : null,
            creationTime = includeIdentity ? ReadCreationTime(sourceProcess) : null
          });
        }
      }
      return true;
    } finally {
      foreach (IntPtr processHandle in processHandles.Values) {
        if (processHandle != IntPtr.Zero) CloseHandle(processHandle);
      }
      Marshal.FreeHGlobal(buffer);
    }
  }

  public static string Terminate(string targetPath, string directory, uint device, ulong inode,
    string observedPath, int pid, string creationTime, int applicationPid, bool automatic,
    bool ancestorRenameRefused) {
    if (pid <= 4 || pid == applicationPid || pid == Process.GetCurrentProcess().Id) return null;
    string target = NormalizePath(Path.GetFullPath(targetPath));
    string observed = NormalizePath(Path.GetFullPath(observedPath));
    if (!IsWithinTarget(observed, target, false, StringComparison.Ordinal)) return null;

    IntPtr process = OpenProcess(ProcessDuplicateHandle | ProcessQueryLimitedInformation | ProcessTerminate | Synchronize, false, pid);
    if (process == IntPtr.Zero) return null;
    try {
      bool critical;
      if (ReadCreationTime(process) != creationTime || !IsProcessCritical(process, out critical) || critical) return null;
      if (automatic && !CanTerminateAutomatically(process, pid)) return null;
      IntPtr buffer = ReadHandleTable();
      if (buffer == IntPtr.Zero) return null;
      try {
        long handleCount = Marshal.ReadIntPtr(buffer).ToInt64();
        int entrySize = Marshal.SizeOf(typeof(SYSTEM_HANDLE_TABLE_ENTRY_INFO_EX));
        long offset = IntPtr.Size * 2L;
        for (long index = 0; index < handleCount; index++, offset += entrySize) {
          var entry = (SYSTEM_HANDLE_TABLE_ENTRY_INFO_EX)Marshal.PtrToStructure(
            new IntPtr(buffer.ToInt64() + offset), typeof(SYSTEM_HANDLE_TABLE_ENTRY_INFO_EX));
          if (entry.UniqueProcessId.ToInt64() != pid) continue;
          FileInformation identity;
          string heldPath = ReadHandlePath(process, entry.HandleValue, automatic, out identity);
          if (heldPath == null || !IsWithinTarget(heldPath, target, false, StringComparison.Ordinal)) continue;
          if (automatic) {
            // The scan reports one handle per PID. A different descendant held by the
            // same process can block the rename even when its reported root allows it.
            bool holdsDescendant = ancestorRenameRefused && !String.Equals(heldPath, target, StringComparison.Ordinal);
            if (!ConfirmsDeleteBlocker(heldPath, identity, pid, holdsDescendant)) continue;
          }
          return WaitForSingleObject(process, 0) == WaitTimeout &&
            HasExpectedDirectoryIdentity(directory, target, device, inode) && TerminateProcess(process, 1) &&
            WaitForSingleObject(process, 5000) == WaitSignaled ? heldPath : null;
        }
        return null;
      } finally {
        Marshal.FreeHGlobal(buffer);
      }
    } finally {
      CloseHandle(process);
    }
  }
}
'@

if ($env:FILE_LOCK_OPERATION -eq 'terminate-blockers') {
  $culture = [Globalization.CultureInfo]::InvariantCulture
  $device = [uint32]::Parse($env:FILE_LOCK_DIRECTORY_DEVICE, $culture)
  $inode = [uint64]::Parse($env:FILE_LOCK_DIRECTORY_INODE, $culture)
  $owners = ConvertFrom-Json $env:FILE_LOCK_PROCESS_OWNERS
  foreach ($owner in $owners) {
    $blocked = [JustDoHandleScanner]::Terminate($env:JUSTDO_LOCK_TARGET, $env:FILE_LOCK_DIRECTORY, $device, $inode,
      $owner.path, $owner.pid, $owner.creationTime, [int]$env:FILE_LOCK_PRIORITY_PID, $true,
      ($env:FILE_LOCK_ANCESTOR_RENAME_REFUSED -eq '1'))
    if ($blocked) {
      [Console]::Out.WriteLine((ConvertTo-Json -InputObject @{ pid = $owner.pid; path = $blocked } -Compress))
      [Console]::Out.Flush()
    }
  }
  return
}

if ($env:FILE_LOCK_OPERATION -eq 'terminate') {
  $culture = [Globalization.CultureInfo]::InvariantCulture
  $terminated = [JustDoHandleScanner]::Terminate($env:JUSTDO_LOCK_TARGET, $env:FILE_LOCK_DIRECTORY,
    [uint32]::Parse($env:FILE_LOCK_DIRECTORY_DEVICE, $culture),
    [uint64]::Parse($env:FILE_LOCK_DIRECTORY_INODE, $culture), $env:FILE_LOCK_OBSERVED_PATH,
    [int]$env:FILE_LOCK_OWNER_PID, $env:FILE_LOCK_CREATION_TIME, [int]$env:FILE_LOCK_PRIORITY_PID, $false, $false)
  if ($terminated) { [Console]::Out.WriteLine('{"terminated":true}') }
  return
}

$emitProcess = {
  param($entry)
  [Console]::Out.WriteLine((ConvertTo-Json -InputObject $entry -Compress))
  [Console]::Out.Flush()
}

$handle = 0
$sessionStarted = $false
try {
  $key = [Guid]::NewGuid().ToString('N')
  $started = [JustDoRestartManager]::RmStartSession([ref]$handle, 0, $key)
  if ($started -ne 0) { throw "RmStartSession failed: $started" }
  $sessionStarted = $true
  $resources = [string[]]@($env:JUSTDO_LOCK_TARGET)
  $registered = [JustDoRestartManager]::RmRegisterResources(
    $handle, $resources.Length, $resources, 0, $null, 0, $null)
  if ($registered -ne 0) { throw "RmRegisterResources failed: $registered" }

  $needed = 0
  $count = 0
  $rebootReasons = 0
  $result = [JustDoRestartManager]::RmGetList(
    $handle, [ref]$needed, [ref]$count, $null, [ref]$rebootReasons)
  if ($result -eq 234) {
    $apps = New-Object JustDoRestartManager+RM_PROCESS_INFO[] $needed
    $count = $needed
    $result = [JustDoRestartManager]::RmGetList(
      $handle, [ref]$needed, [ref]$count, $apps, [ref]$rebootReasons)
  }
  if ($result -ne 0) {
    $count = 0
    $apps = @()
  }

  $restartManagerProcesses = @($apps | Select-Object -First $count | ForEach-Object {
    [pscustomobject]@{
      name = $_.strAppName
      pid = $_.Process.dwProcessId
      serviceName = $_.strServiceShortName
    }
  })
  foreach ($entry in $restartManagerProcesses) { & $emitProcess $entry }
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
} finally {
  if ($sessionStarted) { [void][JustDoRestartManager]::RmEndSession($handle) }
}

# Restart Manager does not support directory resources; its failure must not skip handles.
try {
  $report = [System.Action[JustDoHandleScanner+LockingProcess]] {
    param($entry)
    & $emitProcess $entry
  }
  $complete = [JustDoHandleScanner]::Find($env:JUSTDO_LOCK_TARGET, [int]$env:FILE_LOCK_PRIORITY_PID, ($env:FILE_LOCK_EXACT_PATH -eq '1'),
    ($env:FILE_LOCK_INCLUDE_IDENTITY -eq '1'), $report)
  if ($complete) { [Console]::Out.WriteLine('{"complete":true}') }
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
}
`;

const resolveWindowsPowerShell = (): string => {
  const systemRoot = process.env.SystemRoot ?? process.env.WINDIR;
  return systemRoot
    ? path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : 'powershell.exe';
};

// Feed the script through stdin so the helper can stay below Windows' command-line limit.
const encodedCommand = Buffer.from(
  '& ([ScriptBlock]::Create([Console]::In.ReadToEnd()))', 'utf16le',
).toString('base64');

type LockHelperResult = { stdout: string; stderr: string; error?: Error };

const runLockHelper = (env: Record<string, string>, signal?: AbortSignal): Promise<LockHelperResult> =>
  new Promise(resolve => {
    let reported: LockHelperResult | undefined;
    let closed = false;
    const finish = () => { if (closed && reported) resolve(reported); };
    try {
      const child = childProcess.execFile(
        resolveWindowsPowerShell(),
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodedCommand],
        {
          encoding: 'utf8',
          env: { ...process.env, ...env, FILE_LOCK_PRIORITY_PID: String(process.pid) },
          timeout: 10_000,
          windowsHide: true,
          maxBuffer: 1024 * 1024,
          ...(signal ? { signal } : {}),
        },
        (error, stdout, stderr) => {
          reported = { stdout, stderr, ...(error ? { error } : {}) };
          finish();
        },
      );
      // AbortError can reach execFile's callback before the owned child closes.
      child.once('close', () => { closed = true; finish(); });
      child.stdin?.on('error', () => { /* The child exit reports failure if the pipe closes early. */ });
      child.stdin?.end(RESTART_MANAGER_SCRIPT);
    } catch (error) {
      resolve({ stdout: '', stderr: '', error: error instanceof Error ? error : new Error('Lock helper could not start.') });
    }
  });

const creationTimePattern = /^[1-9][0-9]{0,18}$/u;

export const findWindowsLockingProcesses = async (
  targetPath: string,
  options: { signal?: AbortSignal; exact?: boolean; includeProcessIdentity?: boolean } = {},
): Promise<WindowsLockDiagnosticResult> => {
  if (process.platform !== 'win32' || options.signal?.aborted) return { available: false, processes: [] };

  const resolvedTarget = path.resolve(targetPath);
  try {
    fs.lstatSync(resolvedTarget);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // Let native publication validate absent destinations without starting a
    // scanner. Absence is not proof of no locks: Windows can hide a directory
    // pending deletion, so retain an unknown diagnostic result.
    if (code === 'ENOENT' || code === 'ENOTDIR') return { available: false, processes: [] };
  }

  let lookupTarget = resolvedTarget;
  if (!options.exact) {
    try { lookupTarget = fs.realpathSync.native(resolvedTarget); } catch { /* Keep inaccessible aliases unknown. */ }
  }

  const result = await runLockHelper({
    FILE_LOCK_OPERATION: 'scan',
    JUSTDO_LOCK_TARGET: lookupTarget,
    FILE_LOCK_EXACT_PATH: options.exact ? '1' : '0',
    FILE_LOCK_INCLUDE_IDENTITY: options.includeProcessIdentity ? '1' : '0',
  }, options.signal);
  if (options.signal?.aborted) return { available: false, processes: [] };
  // Each complete line is independent evidence. A later timeout cannot erase it.
  const entries: unknown[] = [];
  let completed = false;
  for (const line of result.stdout.split(/\r?\n/u)) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line) as unknown;
      if (entry && typeof entry === 'object' && !Array.isArray(entry) &&
          Object.keys(entry).length === 1 && (entry as { complete?: unknown }).complete === true) completed = true;
      else entries.push(entry);
    } catch { /* A killed lookup can leave a truncated final record. */ }
  }
  const owners = new Map<number, WindowsLockingProcess>();
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const { name, pid, serviceName, path: observedPath, creationTime } = entry as Record<string, unknown>;
    if (typeof name !== 'string' || !name.trim() || typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0)
      continue;
    const previous = owners.get(pid);
    const owner: WindowsLockingProcess = { name: name.trim(), pid, ...previous };
    if (typeof serviceName === 'string' && serviceName.trim()) owner.serviceName = serviceName.trim();
    if (options.includeProcessIdentity && typeof observedPath === 'string' && path.win32.isAbsolute(observedPath)) {
      owner.path = observedPath;
      if (typeof creationTime === 'string' && creationTimePattern.test(creationTime)) {
        owner.name = name.trim();
        owner.creationTime = creationTime;
      } else {
        delete owner.creationTime;
      }
    }
    owners.set(pid, owner);
  }
  const uniqueProcesses = [...owners.values()];
  const available = uniqueProcesses.length > 0 || (!result.error && completed);
  if (result.error || !available) {
    console.warn('[WindowsFileLockDiagnostics] Lock owner lookup incomplete:', {
      code: (result.error as NodeJS.ErrnoException | undefined)?.code,
      detail: result.stderr.trim().slice(0, 2048) || 'no completed scan',
      observedProcesses: uniqueProcesses.length,
    });
  }
  return { available, processes: uniqueProcesses };
};

type DirectoryIdentity = { device: bigint; inode: bigint };
type VerifiedLockOwner = { pid: number; path: string; creationTime: string };

const terminationTarget = (
  targetPath: string,
  { device, inode }: DirectoryIdentity,
) => {
  if (process.platform !== 'win32' || device < 0n || device > 0xffffffffn || inode <= 0n ||
      inode > 0xffffffffffffffffn) return;
  try {
    return {
      JUSTDO_LOCK_TARGET: fs.realpathSync.native(targetPath),
      FILE_LOCK_DIRECTORY: path.win32.toNamespacedPath(targetPath),
      FILE_LOCK_DIRECTORY_DEVICE: String(device),
      FILE_LOCK_DIRECTORY_INODE: String(inode),
    };
  } catch {
    // The exact installed directory no longer resolves.
  }
};

const isWithinPhysicalTarget = (physicalTarget: string, candidate: string) => {
  if (!path.win32.isAbsolute(candidate)) return false;
  const relative = path.win32.relative(physicalTarget, candidate);
  return !path.win32.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..\\');
};

const verifiedLockOwner = (physicalTarget: string, owner: WindowsLockingProcess): VerifiedLockOwner | undefined => {
  if (owner.serviceName || !Number.isSafeInteger(owner.pid) || owner.pid <= 4 || owner.pid > 0x7fffffff ||
      owner.pid === process.pid || !owner.path || !isWithinPhysicalTarget(physicalTarget, owner.path) ||
      !owner.creationTime || !creationTimePattern.test(owner.creationTime)) return;
  return { pid: owner.pid, path: owner.path, creationTime: owner.creationTime };
};

/** Terminate only the selected, still-observed process instance. The caller owns user authorization. */
export const terminateWindowsLockingProcess = async (
  targetPath: string,
  owner: WindowsLockingProcess,
  expectedDirectory: DirectoryIdentity,
): Promise<boolean> => {
  const target = terminationTarget(targetPath, expectedDirectory);
  const selected = target && verifiedLockOwner(target.JUSTDO_LOCK_TARGET, owner);
  if (!selected) return false;
  const result = await runLockHelper({
    ...target,
    FILE_LOCK_OPERATION: 'terminate',
    FILE_LOCK_OBSERVED_PATH: selected.path,
    FILE_LOCK_OWNER_PID: String(selected.pid),
    FILE_LOCK_CREATION_TIME: selected.creationTime,
  });
  return !result.error && result.stdout.trim() === '{"terminated":true}';
};

/** End current-logon delete blockers, or confirmed descendant holders after a refused ancestor rename. */
export const terminateWindowsBlockingProcesses = async (
  targetPath: string,
  owners: readonly WindowsLockingProcess[],
  expectedDirectory: DirectoryIdentity,
  options?: { ancestorRenameRefused: true },
): Promise<Set<number>> => {
  const ended = new Set<number>();
  if (!owners.length) return ended;
  const target = terminationTarget(targetPath, expectedDirectory);
  if (!target) return ended;
  const selected = new Map<number, VerifiedLockOwner>();
  for (const owner of owners) {
    const verified = verifiedLockOwner(target.JUSTDO_LOCK_TARGET, owner);
    if (verified) selected.set(verified.pid, verified);
  }
  if (!selected.size) return ended;

  const result = await runLockHelper({
    ...target,
    FILE_LOCK_OPERATION: 'terminate-blockers',
    FILE_LOCK_PROCESS_OWNERS: JSON.stringify([...selected.values()]),
    FILE_LOCK_ANCESTOR_RENAME_REFUSED: options?.ancestorRenameRefused ? '1' : '0',
  });
  // A timeout on a later candidate does not erase a completed exit receipt.
  for (const line of result.stdout.split(/\r?\n/u)) {
    try {
      const record = JSON.parse(line) as { pid?: unknown; path?: unknown } | null;
      if (typeof record?.pid === 'number' && typeof record.path === 'string' &&
          selected.has(record.pid) && isWithinPhysicalTarget(target.JUSTDO_LOCK_TARGET, record.path)) {
        ended.add(record.pid);
      }
    } catch {
      // A terminated helper can leave its final line incomplete.
    }
  }
  return ended;
};
