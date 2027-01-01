# Test driver for tests/windows/shell-e2e.cjs: presses real keys (injected with
# keybd_event, so YourMac's keyboard hook sees them like a keyboard) and reports
# Windows state the test needs to check independently of YourMac.
# Reads one command per line on stdin and answers one JSON line per command:
#   chord <vk>[+<vk>...]   press the keys in order, release them in reverse
#   down <vk> / up <vk>    hold or release one key
#   sleep <ms>
#   move <x> <y>           put the pointer there (physical pixels)
#   click <x> <y>          move there and click the left button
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

  public static void Move(int x, int y) { SetCursorPos(x, y); }

  public static void Click(int x, int y) {
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(40);
    mouse_event(0x0002 /* LEFTDOWN */, 0, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(40);
    mouse_event(0x0004 /* LEFTUP */, 0, 0, 0, UIntPtr.Zero);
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
      'shell' { $out = [YmInput]::Shell() }
      default { $out = '{"error":"unknown command"}' }
    }
  } catch {
    $out = '{"error":"' + ($_.Exception.Message -replace '"', "'") + '"}'
  }
  [Console]::Out.WriteLine($out)
  [Console]::Out.Flush()
}
