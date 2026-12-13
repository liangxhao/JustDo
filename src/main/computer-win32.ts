// Fixed C# compiled by the Windows PowerShell supplied with Windows. No user
// strings are substituted into source or into the command line.
export const windowDriver = String.raw`
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;

public static class WindowDriver {
  const string User = "user32.dll";
  [DllImport(User)] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport(User)] static extern IntPtr GetForegroundWindow();
  [DllImport(User)] static extern uint GetWindowThreadProcessId(IntPtr window, out int pid);
  [DllImport(User)] static extern IntPtr GetShellWindow();
  [DllImport(User)] static extern IntPtr GetDesktopWindow();
  [DllImport(User)] static extern bool IsWindowVisible(IntPtr window);
  [DllImport(User)] static extern bool IsIconic(IntPtr window);
  [DllImport(User)] static extern bool GetClientRect(IntPtr window, out Rectangle bounds);
  [DllImport(User)] static extern bool ClientToScreen(IntPtr window, ref Point point);
  [DllImport(User, CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder title, int count);
  [DllImport(User)] static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);
  [DllImport(User)] static extern IntPtr WindowFromPoint(Point point);
  [DllImport(User)] static extern IntPtr GetAncestor(IntPtr window, uint flags);
  [DllImport(User)] static extern int GetSystemMetrics(int index);
  [DllImport(User)] static extern short GetAsyncKeyState(int key);
  [DllImport(User)] static extern uint SendInput(uint count, Input[] inputs, int size);

  [StructLayout(LayoutKind.Sequential)]
  struct Mouse {
    public int x, y, data;
    public uint flags, time;
    public UIntPtr extra;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct Keyboard {
    public ushort key, scan;
    public uint flags, time;
    public UIntPtr extra;
  }
  [StructLayout(LayoutKind.Explicit)]
  struct Content {
    [FieldOffset(0)] public Mouse mouse;
    [FieldOffset(0)] public Keyboard keyboard;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct Input {
    public uint type;
    public Content data;
  }

  public class Target {
    public string token, label, image;
    public int width, height;
    internal IntPtr handle;
    internal Rectangle bounds;
  }

  static Target Inspect(int owner, int limit, string expected) {
    IntPtr window = GetForegroundWindow();
    int pid;
    Rectangle area;
    var origin = new Point();
    if (window == IntPtr.Zero || window == GetShellWindow() || window == GetDesktopWindow() ||
        !IsWindowVisible(window) || IsIconic(window) || GetWindowThreadProcessId(window, out pid) == 0 ||
        pid == owner || pid == Process.GetCurrentProcess().Id || !GetClientRect(window, out area) ||
        !ClientToScreen(window, ref origin) || area.Width <= 0 || area.Height <= 0 ||
        (long)area.Width * area.Height > 16777216) throw new InvalidOperationException();
    area.Location = origin;
    var title = new StringBuilder(32768);
    GetWindowText(window, title, title.Capacity);
    string identity, label;
    using (var process = Process.GetProcessById(pid)) {
      identity = String.Join("|", window, pid, process.StartTime.ToUniversalTime().Ticks,
        origin.X, origin.Y, area.Width, area.Height, title);
      label = process.ProcessName + " (" + pid + ") " + title;
    }
    string token;
    using (var hash = SHA256.Create()) {
      token = Convert.ToBase64String(hash.ComputeHash(Encoding.UTF8.GetBytes(identity)));
    }
    if (!String.IsNullOrEmpty(expected) && token != expected) throw new InvalidOperationException();
    double scale = Math.Min(1.0, (double)limit / Math.Max(area.Width, area.Height));
    return new Target {
      handle = window, token = token, label = label, bounds = area,
      width = Math.Max(1, (int)Math.Round(area.Width * scale)),
      height = Math.Max(1, (int)Math.Round(area.Height * scale))
    };
  }

  static string Capture(Target target) {
    using (var bitmap = new Bitmap(target.bounds.Width, target.bounds.Height, PixelFormat.Format24bppRgb)) {
      using (var g = Graphics.FromImage(bitmap)) {
        IntPtr dc = g.GetHdc();
        try {
          // PW_CLIENTONLY | PW_RENDERFULLCONTENT. Never fall back to copying screen pixels.
          if (!PrintWindow(target.handle, dc, 3)) throw new InvalidOperationException();
        } finally { g.ReleaseHdc(dc); }
      }
      using (var scaled = new Bitmap(target.width, target.height, PixelFormat.Format24bppRgb))
      using (var stream = new MemoryStream()) {
        using (var g = Graphics.FromImage(scaled)) {
          g.DrawImage(bitmap, 0, 0, target.width, target.height);
        }
        scaled.Save(stream, ImageFormat.Png);
        return Convert.ToBase64String(stream.ToArray());
      }
    }
  }

  static Input Pointer(uint flags, int x = 0, int y = 0, int data = 0) {
    return new Input { data = new Content { mouse = new Mouse { flags = flags, x = x, y = y, data = data } } };
  }

  static Input Key(ushort key, ushort scan, uint flags) {
    return new Input { type = 1, data = new Content { keyboard = new Keyboard { key = key, scan = scan, flags = flags } } };
  }

  static int Absolute(int pixel, int start, int length) {
    if (length <= 0 || length > 32768 || pixel < start || pixel - start >= length) throw new InvalidOperationException();
    return (int)(((pixel - start) + 0.5) * 65536 / length);
  }

  public static Target Perform(int owner, int limit, string action, string expected,
      int x, int y, int wheel, ushort key, string text) {
    if (SetThreadDpiAwarenessContext(new IntPtr(-4)) == IntPtr.Zero) throw new InvalidOperationException();
    if (action != "prepare" && String.IsNullOrEmpty(expected)) throw new InvalidOperationException();
    var target = Inspect(owner, limit, expected);
    if (action == "prepare") return target;
    if (action == "screenshot") {
      target.image = Capture(target);
      Inspect(owner, limit, expected);
      return target;
    }

    var batch = new List<Input>();
    Point? pointer = null;
    if (action == "press") {
      uint flags = (key >= 33 && key <= 40) || key == 46 ? 1u : 0u;
      batch.Add(Key(key, 0, flags));
      batch.Add(Key(key, 0, flags | 2));
    } else if (action == "type") {
      foreach (char ch in text) {
        batch.Add(Key(0, ch, 4));
        batch.Add(Key(0, ch, 6));
      }
    } else {
      if (x < 0 || y < 0 || x >= target.width || y >= target.height) throw new InvalidOperationException();
      int px = target.bounds.X + (int)((x + 0.5) * target.bounds.Width / target.width);
      int py = target.bounds.Y + (int)((y + 0.5) * target.bounds.Height / target.height);
      pointer = new Point(px, py);
      batch.Add(Pointer(0xc001, Absolute(px, GetSystemMetrics(76), GetSystemMetrics(78)),
                                Absolute(py, GetSystemMetrics(77), GetSystemMetrics(79))));
      switch (action) {
        case "double_click": batch.Add(Pointer(2)); batch.Add(Pointer(4)); goto case "click";
        case "click": batch.Add(Pointer(2)); batch.Add(Pointer(4)); break;
        case "right_click": batch.Add(Pointer(8)); batch.Add(Pointer(16)); break;
        case "scroll": batch.Add(Pointer(0x800, 0, 0, wheel)); break;
        case "move": break;
        default: throw new InvalidOperationException();
      }
    }

    // Refuse gestures while modifiers or mouse buttons are held. Dispatch one
    // batch to minimize time between the last target check and input.
    Input[] inputs = batch.ToArray();
    int size = Marshal.SizeOf(typeof(Input));
    Inspect(owner, limit, expected);
    foreach (int held in new int[] { 1, 2, 4, 5, 6, 16, 17, 18, 91, 92 }) {
      if (GetAsyncKeyState(held) < 0) throw new InvalidOperationException();
    }
    if (pointer.HasValue && GetAncestor(WindowFromPoint(pointer.Value), 2) != target.handle)
      throw new InvalidOperationException();
    if (GetForegroundWindow() != target.handle || SendInput((uint)inputs.Length, inputs, size) != inputs.Length)
      throw new InvalidOperationException();
    return target;
  }
}
`;

export const windowCommand = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
function ReadPayload {
  [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()))
}
Add-Type -TypeDefinition (ReadPayload) -ReferencedAssemblies System.Drawing
$r = ReadPayload | ConvertFrom-Json
$result = [WindowDriver]::Perform($r.owner, $r.limit, $r.action, $r.expected, $r.x, $r.y, $r.wheel, $r.key, $r.text)
[Console]::WriteLine(($result | ConvertTo-Json -Compress))
`;
