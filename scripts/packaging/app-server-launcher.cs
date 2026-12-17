using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;

internal static class AppServerLauncher {
  [StructLayout(LayoutKind.Sequential)]
  private struct BasicJobLimits {
    public long ProcessTime, JobTime;
    public uint Flags;
    public UIntPtr MinWorkingSet, MaxWorkingSet;
    public uint ActiveProcesses;
    public UIntPtr Affinity;
    public uint Priority, Schedule;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct JobLimits {
    public BasicJobLimits Basic;
    public ulong ReadOperations, WriteOperations, OtherOperations, ReadBytes, WriteBytes, OtherBytes;
    public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
  }

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern IntPtr CreateJobObject(IntPtr attributes, string name);
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool SetInformationJobObject(IntPtr job, int kind, ref JobLimits value, uint length);
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr child);
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool CloseHandle(IntPtr handle);

  private const uint KillOnJobClose = 0x2000;
  // The console wrapper owns its relay, while a workspace-level Electron
  // coordinator started by that relay may still serve other clients.
  private const uint SilentBreakaway = 0x1000;

  private static int Main(string[] args) {
    IntPtr job = IntPtr.Zero;
    try {
      job = CreateJobObject(IntPtr.Zero, null);
      var limits = new JobLimits { Basic = new BasicJobLimits { Flags = KillOnJobClose | SilentBreakaway } };
      if (job == IntPtr.Zero || !SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(typeof(JobLimits))))
        throw new InvalidOperationException("Could not supervise the launcher.");
      var directory = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
      var product = "PRODUCT_NAME";
      var node = Path.Combine(directory, "resources", "node", "node.exe");
      var app = Path.Combine(directory, product + ".exe");
      var script = Path.Combine(directory, "resources", "app", "dist", "app-server-launcher.mjs");
      var entry = "";
      var appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
      const string profilePrefix = "--user-data-dir=";
      var profiles = args.Where(value => value.StartsWith(profilePrefix, StringComparison.Ordinal)).ToArray();
      if (profiles.Length > 1) throw new InvalidOperationException("Multiple app data paths.");
      if (profiles.Length == 1) {
        appData = Path.GetFullPath(profiles[0].Substring(profilePrefix.Length));
        args = args.Where(value => !value.StartsWith(profilePrefix, StringComparison.Ordinal)).ToArray();
      }
      var developmentNode = "DEV_NODE";
      if (developmentNode.Length > 0 && !File.Exists(node)) {
        var project = Path.GetFullPath(Path.Combine(directory, ".."));
        app = Path.Combine(project, "node_modules", "electron", "dist", "electron.exe");
        script = Path.Combine(directory, "app-server-launcher.mjs");
        entry = Path.Combine(directory, "main.cjs");
        node = developmentNode;
      }
      using (var child = Process.Start(new ProcessStartInfo {
        FileName = node,
        UseShellExecute = false,
        CreateNoWindow = true,
        RedirectStandardInput = true,
        RedirectStandardOutput = true,
        RedirectStandardError = true,
        Arguments = String.Join(" ", new[] { script, Path.Combine(appData, product), app, entry }
          .Concat(args).Concat(profiles.Length == 1 ? new[] { "isolated-profile" } : new string[0]).Select(Quote))
      })) {
        if (!AssignProcessToJobObject(job, child.Handle)) {
          if (!child.HasExited) child.Kill();
          throw new InvalidOperationException("Could not supervise the launcher.");
        }
        Forward(Console.OpenStandardInput(), child.StandardInput.BaseStream).ContinueWith(copy => {
          if (copy.IsFaulted) GC.KeepAlive(copy.Exception);
          try { child.StandardInput.Close(); } catch (IOException) { }
        });
        var stdout = Forward(child.StandardOutput.BaseStream, Console.OpenStandardOutput());
        var stderr = Forward(child.StandardError.BaseStream, Console.OpenStandardError());
        child.WaitForExit();
        Task.WaitAll(stdout, stderr);
        return child.ExitCode;
      }
    } catch (Exception) {
      Console.Error.WriteLine("Could not start the app-server launcher.");
      return 1;
    } finally {
      if (job != IntPtr.Zero) CloseHandle(job);
    }
  }

  private static async Task Forward(Stream source, Stream destination) {
    var buffer = new byte[8192];
    while (true) {
      var count = await source.ReadAsync(buffer, 0, buffer.Length);
      if (count == 0) return;
      await destination.WriteAsync(buffer, 0, count);
      // Short JSONL requests must reach the relay before its stdin closes.
      await destination.FlushAsync();
    }
  }

  private static string Quote(string value) {
    var output = new StringBuilder("\"");
    int slashes = 0;
    foreach (char ch in value) {
      if (ch == '\\') { slashes++; continue; }
      output.Append('\\', ch == '"' ? slashes * 2 + 1 : slashes);
      slashes = 0;
      output.Append(ch);
    }
    output.Append('\\', slashes * 2).Append('"');
    return output.ToString();
  }
}
