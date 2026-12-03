using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

public static class InstallerPayloadFiles
{
    private const uint ReadAttributes = 0x80;
    private const uint DeleteAccess = 0x10000;
    private const uint ShareReadWrite = 3;
    private const uint ShareDelete = 4;
    private const uint OpenExisting = 3;
    private const uint OpenDirectoryWithoutFollowingLinks = 0x02200000;
    private const uint DirectoryAttribute = 0x10;
    private const uint ReparseAttribute = 0x400;
    private const int FileDispositionInfoEx = 21;
    private const uint DeleteIgnoringReadOnly = 0x13;
    private static readonly int[] RenameRetryDelaysMs = { 250, 500, 1000, 1500 };

    [StructLayout(LayoutKind.Sequential)]
    private struct FileInformation
    {
        public uint Attributes;
        public uint CreationLow, CreationHigh, AccessLow, AccessHigh, WriteLow, WriteHigh;
        public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern SafeFileHandle CreateFileW(
        string path, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileInformation information);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetFileInformationByHandle(SafeFileHandle file, int informationClass, ref uint flags, uint size);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern bool MoveFileExW(string source, string destination, uint flags);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern bool RemoveDirectoryW(string path);

    private static SafeFileHandle OpenEntry(string path, uint share, uint access = ReadAttributes)
    {
        var handle = CreateFileW(
            path, access, share, IntPtr.Zero, OpenExisting,
            OpenDirectoryWithoutFollowingLinks, IntPtr.Zero);
        if (handle.IsInvalid)
        {
            int error = Marshal.GetLastWin32Error();
            handle.Dispose();
            throw new Win32Exception(error, path);
        }
        return handle;
    }

    private static FileInformation GetInformation(SafeFileHandle handle)
    {
        FileInformation information;
        if (!GetFileInformationByHandle(handle, out information))
            throw new Win32Exception(Marshal.GetLastWin32Error());
        return information;
    }

    public static string Identity(string path)
    {
        using (var handle = OpenEntry(path, ShareReadWrite | ShareDelete))
        {
            var information = GetInformation(handle);
            if ((information.Attributes & ReparseAttribute) != 0)
                throw new IOException("A payload path is a reparse point: " + path);
            var index = ((ulong)information.IndexHigh << 32) | information.IndexLow;
            if (index == 0)
                throw new IOException("The file system did not provide a file identity: " + path);
            return index.ToString(CultureInfo.InvariantCulture);
        }
    }

    public static void Rename(string source, string destination)
    {
        string originalIdentity = null;
        for (var attempt = 0; ; attempt++)
        {
            if (attempt != 0 && Identity(source) != originalIdentity)
                throw new IOException("The move source changed during retry: " + source);
            if (MoveFileExW(source, destination, 0))
                return;
            var error = Marshal.GetLastWin32Error();
            if (!IsRetryableRenameError(error) || attempt == RenameRetryDelaysMs.Length)
                throw new RenameException(error, source, destination);
            if (attempt == 0)
            {
                originalIdentity = Identity(source);
                Console.Error.WriteLine("rename-retry win32=" + error);
            }
            Thread.Sleep(RenameRetryDelaysMs[attempt]);
        }
    }

    public static bool IsRetryableRenameError(int error)
    {
        return error == 5 || IsSharingError(error);
    }

    public sealed class RenameException : Win32Exception
    {
        internal readonly string SourcePath;
        internal readonly string DestinationPath;

        public RenameException(int error, string source, string destination)
            : base(error, "Could not move " + source + " to " + destination)
        {
            SourcePath = source;
            DestinationPath = destination;
        }
    }

    public static void DeleteStagedTree(string root, string work, string path)
    {
        using (var rootHandle = OpenEntry(root, ShareReadWrite))
        using (var workHandle = OpenEntry(work, ShareReadWrite))
        {
            if ((GetInformation(rootHandle).Attributes & (DirectoryAttribute | ReparseAttribute)) != DirectoryAttribute ||
                (GetInformation(workHandle).Attributes & (DirectoryAttribute | ReparseAttribute)) != DirectoryAttribute)
                throw new IOException("The upgrade directory is no longer an ordinary directory.");
            DeleteTree(path);
        }
    }

    public static void DeletePayloadEntries(string root, string[] directories, string[] files)
    {
        using (var rootHandle = OpenEntry(root, ShareReadWrite))
        {
            if ((GetInformation(rootHandle).Attributes & (DirectoryAttribute | ReparseAttribute)) != DirectoryAttribute)
                throw new IOException("The installation is no longer an ordinary directory: " + root);

            // Acquire the actual deletion handles before removing any managed tree.
            // Deny rename of the held names while the managed trees are removed.
            var fileHandles = new List<SafeFileHandle>(files.Length);
            try
            {
                foreach (var name in files)
                {
                    var path = Path.Combine(root, name);
                    var handle = OpenEntry(path, ShareReadWrite, DeleteAccess);
                    fileHandles.Add(handle);
                    if ((GetInformation(handle).Attributes & (DirectoryAttribute | ReparseAttribute)) != 0)
                        throw new IOException("Expected an ordinary program file: " + path);
                }
                foreach (var name in directories)
                    DeleteTree(Path.Combine(root, name));
                for (var index = 0; index < files.Length; index++)
                {
                    DeleteFileByHandle(fileHandles[index], Path.Combine(root, files[index]));
                    fileHandles[index].Dispose();
                }
            }
            finally
            {
                foreach (var handle in fileHandles)
                    handle.Dispose();
            }
        }
    }

    private static void DeleteTree(string path)
    {
        // Keep each directory open without delete sharing while visiting its
        // children. A junction or mount point is removed as a leaf.
        using (var handle = OpenEntry(path, ShareReadWrite))
        {
            var information = GetInformation(handle);
            if ((information.Attributes & DirectoryAttribute) == 0)
                throw new IOException("Expected a cleanup directory: " + path);
            if ((information.Attributes & ReparseAttribute) == 0)
            {
                // Reuse the attributes returned by enumeration so deleting a
                // file needs no separate attribute lookup.
                foreach (var entry in new DirectoryInfo(path).EnumerateFileSystemInfos())
                {
                    var attributes = entry.Attributes;
                    if ((attributes & FileAttributes.Directory) != 0)
                        DeleteTree(entry.FullName);
                    else if ((attributes & FileAttributes.ReadOnly) != 0)
                        DeleteReadOnlyFile(entry.FullName);
                    else
                        File.Delete(entry.FullName);
                }
            }
        }
        if (!RemoveDirectoryW(path))
            throw new Win32Exception(Marshal.GetLastWin32Error(), "Could not remove " + path);
    }

    private static void DeleteReadOnlyFile(string path)
    {
        using (var handle = OpenEntry(path, ShareReadWrite | ShareDelete, DeleteAccess))
            DeleteFileByHandle(handle, path);
    }

    private static void DeleteFileByHandle(SafeFileHandle handle, string path)
    {
        uint flags = DeleteIgnoringReadOnly;
        if (!SetFileInformationByHandle(handle, FileDispositionInfoEx, ref flags, sizeof(uint)))
            throw new Win32Exception(Marshal.GetLastWin32Error(), "Could not remove file " + path);
    }

    private const int DiagnosticTimeoutMs = 2500;
    private const int MaxEntriesToProbe = 96;
    private const uint AddFileAccess = 0x2;
    private const uint AddSubdirectoryAccess = 0x4;
    private const int SharingViolation = 32;
    private const int LockViolation = 33;
    private const int MoreData = 234;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct RestartManagerProcess
    {
        public uint Pid;
        public System.Runtime.InteropServices.ComTypes.FILETIME StartTime;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)]
        public string AppName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)]
        public string ServiceName;
        public uint AppType, Status, SessionId;
        public int Restartable;
    }

    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int RmStartSession(out uint session, int flags, StringBuilder sessionKey);

    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int RmRegisterResources(
        uint session, uint fileCount, string[] files, uint appCount, IntPtr apps, uint serviceCount, IntPtr services);

    [DllImport("rstrtmgr.dll", ExactSpelling = true)]
    private static extern int RmGetList(
        uint session, out uint needed, ref uint count, [In, Out] RestartManagerProcess[] apps, ref uint reasons);

    [DllImport("rstrtmgr.dll", ExactSpelling = true)]
    private static extern int RmEndSession(uint session);

    private sealed class RenameDiagnostic
    {
        public volatile string Detail;
    }

    public static string DescribeRenameFailure(RenameException failure)
    {
        var diagnostic = new RenameDiagnostic {
            Detail = "rename-entry=" + QuoteLogValue(Path.GetFileName(failure.SourcePath), 72)
        };
        // The switch helper runs this after rollback. A slow file-system or
        // Restart Manager call can only delay collection until this deadline.
        var worker = new Thread(() => {
            try { InspectRenameFailure(failure, diagnostic); }
            catch { diagnostic.Detail += " rename-diagnostic=unavailable"; }
        });
        worker.IsBackground = true;
        worker.Start();
        return worker.Join(DiagnosticTimeoutMs) ? diagnostic.Detail : diagnostic.Detail + " rename-diagnostic=timeout";
    }

    private static void InspectRenameFailure(RenameException failure, RenameDiagnostic diagnostic)
    {
        var source = failure.SourcePath;
        var sourceCode = ProbeAccess(source, DeleteAccess);
        diagnostic.Detail += " source-delete-win32=" + sourceCode;
        var attributes = File.GetAttributes(source);
        if ((attributes & FileAttributes.ReparsePoint) != 0)
            throw new IOException("The rename source became a reparse point.");
        bool isDirectory = (attributes & FileAttributes.Directory) != 0;
        var destinationCode = ProbeAccess(Path.GetDirectoryName(failure.DestinationPath),
            isDirectory ? AddSubdirectoryAccess : AddFileAccess);
        diagnostic.Detail += " destination-add-win32=" + destinationCode;

        var remaining = MaxEntriesToProbe;
        var blocked = isDirectory ? FindBlockedFile(source, ref remaining)
            : IsSharingError(sourceCode) ? source : null;
        if (blocked == null)
        {
            if (isDirectory)
                diagnostic.Detail += remaining == 0 ? " descendant-scan=sample-limit" : " descendant-scan=no-sharing-error-observed";
            return;
        }
        var relative = blocked.Substring(Path.GetDirectoryName(source).Length + 1);
        diagnostic.Detail += " blocked-file=" + QuoteLogValue(relative.Replace(Path.DirectorySeparatorChar, '/'), 124);
        diagnostic.Detail += " " + LookupFileUser(blocked);
    }

    private static int ProbeAccess(string path, uint access)
    {
        try
        {
            using (OpenEntry(path, ShareReadWrite | ShareDelete, access))
                return 0;
        }
        catch (Win32Exception error) { return error.NativeErrorCode; }
    }

    private static bool IsSharingError(int error)
    {
        return error == SharingViolation || error == LockViolation;
    }

    private static string FindBlockedFile(string path, ref int remaining)
    {
        var pending = new Queue<string>();
        var guards = new List<SafeFileHandle>();
        pending.Enqueue(path);
        try
        {
            // Visit shallow entries first. Keep visited parents in place until
            // the scan finishes so a queued path cannot cross a swapped link.
            while (pending.Count > 0 && remaining > 0)
            {
                var directory = pending.Dequeue();
                var guard = OpenEntry(directory, ShareReadWrite);
                guards.Add(guard);
                if ((GetInformation(guard).Attributes & (DirectoryAttribute | ReparseAttribute)) != DirectoryAttribute)
                    continue;
                foreach (var entry in new DirectoryInfo(directory).EnumerateFileSystemInfos())
                {
                    if (remaining == 0) break;
                    remaining--;
                    var attributes = entry.Attributes;
                    if ((attributes & FileAttributes.ReparsePoint) != 0) continue;
                    if ((attributes & FileAttributes.Directory) != 0)
                        pending.Enqueue(entry.FullName);
                    else if (IsSharingError(ProbeAccess(entry.FullName, DeleteAccess)))
                        return entry.FullName;
                }
            }
        }
        finally
        {
            foreach (var guard in guards) guard.Dispose();
        }
        return null;
    }

    private static string LookupFileUser(string file)
    {
        uint session;
        var result = RmStartSession(out session, 0, new StringBuilder(33));
        if (result != 0) return "file-user-query-win32=" + result;
        try
        {
            result = RmRegisterResources(session, 1, new[] { file }, 0, IntPtr.Zero, 0, IntPtr.Zero);
            if (result != 0) return "file-user-query-win32=" + result;
            var apps = new RestartManagerProcess[8];
            uint needed, count = (uint)apps.Length, reasons = 0;
            result = RmGetList(session, out needed, ref count, apps, ref reasons);
            if (result == MoreData) return "file-user-query-win32=" + result + " file-user-count=" + needed;
            if (result != 0) return "file-user-query-win32=" + result;
            if (count == 0) return "file-user-query=none-reported";
            var user = apps[0];
            return "file-user-count=" + count + " file-user-pid=" + user.Pid +
                " file-user-name=" + QuoteLogValue(user.AppName, 80);
        }
        finally { RmEndSession(session); }
    }

    // nsExec transports ANSI text. Escape non-ASCII names and control characters
    // so the diagnostic survives any code page and occupies one log line.
    private static string QuoteLogValue(string value, int limit)
    {
        var result = new StringBuilder("\"");
        foreach (char character in value ?? "")
        {
            var part = character >= 32 && character <= 126 && character != '"' && character != '\\'
                ? character.ToString() : "\\u" + ((int)character).ToString("x4", CultureInfo.InvariantCulture);
            if (result.Length + part.Length >= limit)
            {
                result.Append("...");
                break;
            }
            result.Append(part);
        }
        return result.Append('"').ToString();
    }
}
