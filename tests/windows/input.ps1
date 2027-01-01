# Test driver for tests/windows/shell-e2e.cjs: presses real keys (injected with
# keybd_event, so YourMac's keyboard hook sees them like a keyboard) and reports
# Windows state the test needs to check independently of YourMac.
# Reads one command per line on stdin and answers one JSON line per command:
#   chord <vk>[+<vk>...]   press the keys in order, release them in reverse
#   down <vk> / up <vk>    hold or release one key
#   sleep <ms>
#   move <x> <y>           glide the pointer there (physical pixels), as mouse input
#   click <x> <y>          glide there and click the left button
#   windows                visible top-level windows, front to back
#   minimize-consoles      minimize console windows (the CI runner's log window)
#   fg                     the foreground window
#   shell                  taskbar visibility, auto-hide and the primary work area
#   proc <name>            working set and CPU time of the processes with that name
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class YmInput {
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint mapType);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string cls, string title);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint action, uint param, ref RECT r, uint winIni);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
  [DllImport("shell32.dll")] static extern UIntPtr SHAppBarMessage(uint msg, ref APPBARDATA d);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, int dx, int dy, uint data, UIntPtr extra);

  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct APPBARDATA {
    public uint cbSize; public IntPtr hWnd; public uint uCallbackMessage; public uint uEdge; public RECT rc; public IntPtr lParam;
  }

  static bool Extended(byte vk) {
    return vk == 0x5B || vk == 0x5C || vk == 0xA3 || vk == 0xA5 || (vk >= 0x21 && vk <= 0x2E);
  }

  public static void Key(byte vk, bool down) {
    uint flags = (down ? 0u : 2u) | (Extended(vk) ? 1u : 0u);
    keybd_event(vk, (byte)MapVirtualKey(vk, 0), flags, UIntPtr.Zero);
  }

  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }

  // Real mouse input (MOUSEEVENTF_MOVE | ABSOLUTE | VIRTUALDESK), not SetCursorPos:
  // low-level mouse hooks, which Electron uses to forward the pointer to
  // click-through windows, only see input events.
  static void MoveOnce(int x, int y) {
    int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = GetSystemMetrics(78), vh = GetSystemMetrics(79);
    int nx = (int)(((long)(x - vx) * 65535) / Math.Max(1, vw - 1));
    int ny = (int)(((long)(y - vy) * 65535) / Math.Max(1, vh - 1));
    mouse_event(0x0001 | 0x8000 | 0x4000, nx, ny, 0, UIntPtr.Zero);
  }

  public static void Move(int x, int y) {
    POINT p; GetCursorPos(out p);
    for (int i = 1; i <= 10; i++) {
      MoveOnce(p.X + (x - p.X) * i / 10, p.Y + (y - p.Y) * i / 10);
      System.Threading.Thread.Sleep(15);
    }
  }

  public static void Click(int x, int y) {
    Move(x, y);
    System.Threading.Thread.Sleep(60);
    mouse_event(0x0002 /* LEFTDOWN */, 0, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(50);
    mouse_event(0x0004 /* LEFTUP */, 0, 0, 0, UIntPtr.Zero);
  }

  public static string Windows() {
    var sb = new StringBuilder("[");
    int n = 0;
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h) || n >= 14) return true;
      RECT r; GetWindowRect(h, out r);
      if (r.Right - r.Left <= 0 || r.Bottom - r.Top <= 0) return true;
      var t = new StringBuilder(64); GetWindowText(h, t, 64);
      var c = new StringBuilder(64); GetClassName(h, c, 64);
      uint pid; GetWindowThreadProcessId(h, out pid);
      bool top = (GetWindowLong(h, -20) & 0x8) != 0;
      if (n++ > 0) sb.Append(",");
      sb.Append("{\"hwnd\":" + h.ToInt64() + ",\"pid\":" + pid + ",\"class\":\"" + Esc(c.ToString()) + "\",\"title\":\"" + Esc(t.ToString()) + "\",\"topmost\":" + (top ? "true" : "false") + ",\"min\":" + (IsIconic(h) ? "true" : "false") + ",\"rect\":[" + r.Left + "," + r.Top + "," + r.Right + "," + r.Bottom + "]}");
      return true;
    }, IntPtr.Zero);
    return sb.Append("]").ToString();
  }

  public static string MinimizeConsoles() {
    int n = 0;
    EnumWindows((h, l) => {
      var c = new StringBuilder(64); GetClassName(h, c, 64);
      if (IsWindowVisible(h) && !IsIconic(h) && c.ToString() == "ConsoleWindowClass") { ShowWindow(h, 6); n++; }
      return true;
    }, IntPtr.Zero);
    return "{\"minimized\":" + n + "}";
  }

  static string Esc(string s) {
    return s.Replace("\\", "\\\\").Replace("\"", "\\\"");
  }

  public static string Foreground() {
    IntPtr h = GetForegroundWindow();
    var t = new StringBuilder(256); GetWindowText(h, t, 256);
    var c = new StringBuilder(256); GetClassName(h, c, 256);
    uint pid; GetWindowThreadProcessId(h, out pid);
    return "{\"hwnd\":" + h.ToInt64() + ",\"pid\":" + pid + ",\"title\":\"" + Esc(t.ToString()) + "\",\"className\":\"" + Esc(c.ToString()) + "\"}";
  }

  public static string Shell() {
    IntPtr tray = FindWindow("Shell_TrayWnd", null);
    var d = new APPBARDATA(); d.cbSize = (uint)Marshal.SizeOf(typeof(APPBARDATA));
    uint state = (uint)SHAppBarMessage(4 /* ABM_GETSTATE */, ref d);
    var r = new RECT(); SystemParametersInfo(0x30 /* SPI_GETWORKAREA */, 0, ref r, 0);
    return "{\"taskbarFound\":" + (tray != IntPtr.Zero ? "true" : "false")
      + ",\"taskbarVisible\":" + (tray != IntPtr.Zero && IsWindowVisible(tray) ? "true" : "false")
      + ",\"autoHide\":" + ((state & 1) != 0 ? "true" : "false")
      + ",\"workArea\":[" + r.Left + "," + r.Top + "," + r.Right + "," + r.Bottom + "]"
      + ",\"screen\":[" + GetSystemMetrics(0) + "," + GetSystemMetrics(1) + "]}";
  }
}
'@

function Vk([string]$s) { [byte]([Convert]::ToInt32($s, 16)) }

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $parts = $line.Trim().Split(' ')
  try {
    switch ($parts[0]) {
      'chord' {
        $keys = @($parts[1].Split('+') | ForEach-Object { Vk $_ })
        foreach ($k in $keys) { [YmInput]::Key($k, $true); Start-Sleep -Milliseconds 30 }
        [array]::Reverse($keys)
        foreach ($k in $keys) { [YmInput]::Key($k, $false); Start-Sleep -Milliseconds 30 }
        $out = '{"ok":true}'
      }
      'down' { [YmInput]::Key((Vk $parts[1]), $true); $out = '{"ok":true}' }
      'up' { [YmInput]::Key((Vk $parts[1]), $false); $out = '{"ok":true}' }
      'sleep' { Start-Sleep -Milliseconds ([int]$parts[1]); $out = '{"ok":true}' }
      'move' { [YmInput]::Move([int]$parts[1], [int]$parts[2]); $out = '{"ok":true}' }
      'click' { [YmInput]::Click([int]$parts[1], [int]$parts[2]); $out = '{"ok":true}' }
      'proc' {
        $ps = @(Get-Process -Name $parts[1] -ErrorAction SilentlyContinue)
        $ws = ($ps | Measure-Object -Property WorkingSet64 -Sum).Sum
        $cpu = ($ps | Measure-Object -Property CPU -Sum).Sum
        $out = '{"count":' + $ps.Count + ',"workingSet":' + [long]$ws + ',"cpuSeconds":' + [double]$cpu + '}'
      }
      'fg' { $out = [YmInput]::Foreground() }
      'windows' { $out = '{"windows":' + [YmInput]::Windows() + '}' }
      'minimize-consoles' { $out = [YmInput]::MinimizeConsoles() }
      'shell' { $out = [YmInput]::Shell() }
      default { $out = '{"error":"unknown command"}' }
    }
  } catch {
    $out = '{"error":"' + ($_.Exception.Message -replace '"', "'") + '"}'
  }
  [Console]::Out.WriteLine($out)
  [Console]::Out.Flush()
}
