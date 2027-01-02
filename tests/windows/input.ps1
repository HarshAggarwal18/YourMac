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
#   watch-start            start noting every foreground window class, every 15 ms
#   watch-stop             stop, and list the classes seen in between
#   anim                   Windows' own minimize animation (SPI_GETANIMATION iMinAnimate)
#   anim-set <0|1>         set it for this session only (fWinIni 0, never saved to the profile)
#   caption-button <hwnd> <min|max|close>
#                          centre of that caption button of the window, found by
#                          WM_NCHITTEST, else by UI Automation (for the test to click)
#   find-class <class>     every top-level window of that class, shown or not, with
#                          its process (the helper's traffic-light overlays)
#   drag                   "Show window contents while dragging" (SPI_GETDRAGFULLWINDOWS)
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
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);

  // Per-monitor DPI aware (v2), like YourMac, so coordinates are physical pixels.
  public static bool DpiAware() { return SetProcessDpiAwarenessContext(new IntPtr(-4)); }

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
      string k = c.ToString();
      // The classic console, and Windows Terminal (the default console on Windows 11 and Server 2025).
      if (IsWindowVisible(h) && !IsIconic(h) && (k == "ConsoleWindowClass" || k == "CASCADIA_HOSTING_WINDOW_CLASS")) { ShowWindow(h, 6); n++; }
      return true;
    }, IntPtr.Zero);
    return "{\"minimized\":" + n + "}";
  }

  static string Esc(string s) {
    return s.Replace("\\", "\\\\").Replace("\"", "\\\"");
  }

  [StructLayout(LayoutKind.Sequential)] public struct GUITHREADINFO {
    public uint cbSize; public uint flags; public IntPtr hwndActive, hwndFocus, hwndCapture, hwndMenuOwner, hwndMoveSize, hwndCaret; public RECT rcCaret;
  }
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref GUITHREADINFO info);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);

  static string Describe(IntPtr h) {
    if (h == IntPtr.Zero) return "null";
    var t = new StringBuilder(256); GetWindowText(h, t, 256);
    var c = new StringBuilder(256); GetClassName(h, c, 256);
    var root = GetAncestor(h, 2);
    var rt = new StringBuilder(256); GetWindowText(root, rt, 256);
    return "{\"hwnd\":" + h.ToInt64() + ",\"class\":\"" + Esc(c.ToString()) + "\",\"title\":\"" + Esc(t.ToString()) + "\",\"topLevel\":\"" + Esc(rt.ToString()) + "\"}";
  }

  // The foreground window, and which window of its thread gets the keys
  // (Windows sends key presses to the focus window, which can differ).
  public static string Foreground() {
    IntPtr h = GetForegroundWindow();
    var t = new StringBuilder(256); GetWindowText(h, t, 256);
    var c = new StringBuilder(256); GetClassName(h, c, 256);
    uint pid; uint thread = GetWindowThreadProcessId(h, out pid);
    var gui = new GUITHREADINFO(); gui.cbSize = (uint)Marshal.SizeOf(typeof(GUITHREADINFO));
    string keys = GetGUIThreadInfo(thread, ref gui)
      ? ",\"focus\":" + Describe(gui.hwndFocus) + ",\"active\":" + Describe(gui.hwndActive) + ",\"capture\":" + Describe(gui.hwndCapture) + ",\"menuMode\":" + ((gui.flags & 4) != 0 ? "true" : "false")
      : "";
    return "{\"hwnd\":" + h.ToInt64() + ",\"pid\":" + pid + ",\"title\":\"" + Esc(t.ToString()) + "\",\"className\":\"" + Esc(c.ToString()) + "\"" + keys + "}";
  }

  // A single look at the foreground window can miss the Start menu flashing open
  // and shut again, so this samples it in the background until stopped.
  static System.Threading.Thread watcher;
  static volatile bool watching;
  static readonly System.Collections.Generic.List<string> seen = new System.Collections.Generic.List<string>();

  public static string WatchStart() {
    WatchStop();
    lock (seen) seen.Clear();
    watching = true;
    watcher = new System.Threading.Thread(() => {
      while (watching) {
        var c = new StringBuilder(128); GetClassName(GetForegroundWindow(), c, 128);
        string k = c.ToString();
        lock (seen) if (!seen.Contains(k)) seen.Add(k);
        System.Threading.Thread.Sleep(15);
      }
    });
    watcher.IsBackground = true;
    watcher.Start();
    return "{\"ok\":true}";
  }

  public static string WatchStop() {
    watching = false;
    if (watcher != null) { watcher.Join(500); watcher = null; }
    var sb = new StringBuilder("{\"classes\":[");
    lock (seen) for (int i = 0; i < seen.Count; i++) sb.Append((i > 0 ? "," : "") + "\"" + Esc(seen[i]) + "\"");
    return sb.Append("]}").ToString();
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

# Added for the Genie checks. Compiled on its own, so that if it ever fails to
# compile only the commands that need it fail (with the reason), not the driver.
$extraError = $null
try {
  Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;

public static class YmExtra {
  [StructLayout(LayoutKind.Sequential)] public struct ANIMATIONINFO { public uint cbSize; public int iMinAnimate; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll", EntryPoint = "SystemParametersInfoW", SetLastError = true)]
  static extern bool SpiAnimation(uint action, uint param, ref ANIMATIONINFO info, uint winIni);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW")]
  static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, IntPtr w, IntPtr l, uint flags, uint timeout, out IntPtr result);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);

  // SPI_GETANIMATION: whether Windows animates minimizing and restoring windows.
  public static int MinAnimate() {
    ANIMATIONINFO a = new ANIMATIONINFO();
    a.cbSize = (uint)Marshal.SizeOf(typeof(ANIMATIONINFO));
    if (!SpiAnimation(0x0048, a.cbSize, ref a, 0)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    return a.iMinAnimate;
  }

  // SPI_SETANIMATION with fWinIni 0: for this session only, never written to the profile.
  public static int SetMinAnimate(int on) {
    ANIMATIONINFO a = new ANIMATIONINFO();
    a.cbSize = (uint)Marshal.SizeOf(typeof(ANIMATIONINFO));
    a.iMinAnimate = on;
    if (!SpiAnimation(0x0049, a.cbSize, ref a, 0)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    return MinAnimate();
  }

  // Asks the window itself (WM_NCHITTEST) which part of it is where, over the
  // top right of its frame, and returns the centre of the points that answer
  // `code` (8 minimize, 9 maximize, 20 close), or "null". Points another window
  // covers (an always-on-top bar, say) do not count, unless all of them are
  // covered ("covered":true): a click there would not reach the button.
  public static string HitTest(long hwnd, int code) {
    IntPtr h = new IntPtr(hwnd);
    RECT r;
    if (!GetWindowRect(h, out r)) return "null";
    Stopwatch clock = Stopwatch.StartNew();
    int[] all = { 0, int.MaxValue, int.MaxValue, int.MinValue, int.MinValue };
    int[] open = { 0, int.MaxValue, int.MaxValue, int.MinValue, int.MinValue };
    int bottom = Math.Min(r.Bottom, r.Top + 90);
    int left = Math.Max(r.Left, r.Right - 600);
    for (int y = r.Top; y < bottom; y += 3) {
      for (int x = r.Right - 1; x >= left; x -= 4) {
        if (clock.ElapsedMilliseconds > 4000) return "null";
        IntPtr res;
        long lp = (long)(((uint)(y & 0xFFFF) << 16) | (uint)(x & 0xFFFF));
        if (SendMessageTimeout(h, 0x0084, IntPtr.Zero, new IntPtr(lp), 0x0002, 200, out res) == IntPtr.Zero) continue;
        if (res.ToInt64() != code) continue;
        Grow(all, x, y);
        POINT p; p.X = x; p.Y = y;
        if (GetAncestor(WindowFromPoint(p), 2 /* GA_ROOT */) == h) Grow(open, x, y);
      }
    }
    int[] b = open[0] > 0 ? open : all;
    if (b[0] == 0) return "null";
    return "{\"x\":" + ((b[1] + b[3]) / 2) + ",\"y\":" + ((b[2] + b[4]) / 2) + ",\"points\":" + b[0] + ",\"box\":[" + b[1] + "," + b[2] + "," + b[3] + "," + b[4] + "],\"covered\":" + (open[0] > 0 ? "false" : "true") + "}";
  }

  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);

  // The caption buttons where Windows really draws them. DWM draws the buttons
  // of a classic window (Notepad) wider than the old metrics that its
  // WM_NCHITTEST answers with, and real clicks follow the drawn buttons: the
  // hit-test centre of "minimize" lands on the edge of "maximize". The DWM
  // caption-button bounds (window-relative) hold minimize, maximize and close
  // side by side in equal parts. Returns "null" when the bounds are missing or
  // implausible (apps that draw their own title bar report wrong bounds).
  public static string DwmButton(long hwnd, int code) {
    IntPtr h = new IntPtr(hwnd);
    RECT w, b;
    if (!GetWindowRect(h, out w)) return "null";
    if (DwmGetWindowAttribute(h, 5 /* DWMWA_CAPTION_BUTTON_BOUNDS */, out b, Marshal.SizeOf(typeof(RECT))) != 0) return "null";
    int bw = b.Right - b.Left, bh = b.Bottom - b.Top;
    if (bw < 60 || bh < 12 || bh > 80 || b.Left < 0 || b.Right > w.Right - w.Left + 1) return "null";
    int slot = code == 8 ? 0 : code == 9 ? 1 : 2;
    int left = w.Left + b.Left + bw * slot / 3, right = w.Left + b.Left + bw * (slot + 1) / 3;
    int top = w.Top + b.Top, bottom = w.Top + b.Bottom;
    POINT p; p.X = (left + right) / 2; p.Y = (top + bottom) / 2;
    bool covered = GetAncestor(WindowFromPoint(p), 2 /* GA_ROOT */) != h;
    return "{\"x\":" + p.X + ",\"y\":" + p.Y + ",\"box\":[" + left + "," + top + "," + right + "," + bottom + "],\"bounds\":[" + b.Left + "," + b.Top + "," + b.Right + "," + b.Bottom + "],\"window\":[" + w.Left + "," + w.Top + "," + w.Right + "," + w.Bottom + "],\"covered\":" + (covered ? "true" : "false") + "}";
  }

  // box: count, minX, minY, maxX, maxY
  static void Grow(int[] box, int x, int y) {
    box[0]++;
    if (x < box[1]) box[1] = x;
    if (y < box[2]) box[2] = y;
    if (x > box[3]) box[3] = x;
    if (y > box[4]) box[4] = y;
  }
}
'@
} catch {
  $extraError = ($_.Exception.Message -replace '[\x00-\x1f]+', ' ')
}

function Need-Extra {
  if ($null -ne $extraError) { throw "the driver's Genie helpers did not compile: $extraError" }
}

# Added for the Phase 3a checks (Mac window buttons, Windows settings), compiled
# on its own for the same reason as the Genie helpers above.
$lookError = $null
try {
  Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public static class YmLook {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", EntryPoint = "SystemParametersInfoW", SetLastError = true)]
  static extern bool SpiGetInt(uint action, uint param, ref int value, uint winIni);

  static string ProcessName(uint pid) {
    try { return Process.GetProcessById((int)pid).ProcessName; } catch { return ""; }
  }

  // Every top-level window of the class, shown or not (the first 20 listed).
  public static string FindClass(string cls) {
    var sb = new StringBuilder();
    int n = 0, shown = 0;
    EnumWindows((h, l) => {
      var c = new StringBuilder(256); GetClassName(h, c, 256);
      if (c.ToString() != cls) return true;
      bool vis = IsWindowVisible(h);
      if (vis) shown++;
      if (n < 20) {
        RECT r; GetWindowRect(h, out r);
        uint pid; GetWindowThreadProcessId(h, out pid);
        string name = ProcessName(pid).Replace("\\", "/").Replace("\"", "'");
        if (n > 0) sb.Append(",");
        sb.Append("{\"hwnd\":" + h.ToInt64() + ",\"pid\":" + pid + ",\"process\":\"" + name + "\",\"visible\":" + (vis ? "true" : "false") + ",\"rect\":[" + r.Left + "," + r.Top + "," + r.Right + "," + r.Bottom + "]}");
      }
      n++;
      return true;
    }, IntPtr.Zero);
    return "{\"count\":" + n + ",\"visible\":" + shown + ",\"windows\":[" + sb.ToString() + "]}";
  }

  // SPI_GETDRAGFULLWINDOWS: 1 when windows show their contents while dragged.
  public static int DragFullWindows() {
    int v = 0;
    if (!SpiGetInt(0x0026, 0, ref v, 0)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    return v;
  }
}
'@
} catch {
  $lookError = ($_.Exception.Message -replace '[\x00-\x1f]+', ' ')
}

function Need-Look {
  if ($null -ne $lookError) { throw "the driver's window-look helpers did not compile: $lookError" }
}

# A caption button found by UI Automation (windows that draw their own title
# bar, such as the Windows 11 Store Notepad): the centre of the first button
# whose name or automation id matches, or $null.
function Find-UiaButton([long]$hwnd, [string]$pattern) {
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]::new($hwnd))
  $cond = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
  foreach ($b in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)) {
    $name = [string]$b.Current.Name
    $id = [string]$b.Current.AutomationId
    if (($name -match $pattern) -or ($id -match $pattern)) {
      $r = $b.Current.BoundingRectangle
      if ((-not $r.IsEmpty) -and $r.Width -gt 0 -and $r.Height -gt 0) {
        $label = (($name + ' / ' + $id) -replace '["\\\x00-\x1f]', '')
        return '{"x":' + [int]($r.X + $r.Width / 2) + ',"y":' + [int]($r.Y + $r.Height / 2) + ',"via":"UI Automation: ' + $label + '"}'
      }
    }
  }
  return $null
}

function Vk([string]$s) { [byte]([Convert]::ToInt32($s, 16)) }
[void][YmInput]::DpiAware()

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
      'watch-start' { $out = [YmInput]::WatchStart() }
      'watch-stop' { $out = [YmInput]::WatchStop() }
      'anim' { Need-Extra; $out = '{"minAnimate":' + [YmExtra]::MinAnimate() + '}' }
      'anim-set' { Need-Extra; $out = '{"minAnimate":' + [YmExtra]::SetMinAnimate([int]$parts[1]) + '}' }
      'caption-button' {
        Need-Extra
        $which = $parts[2]
        if ($which -eq 'min') { $code = 8; $pattern = '^Minimi[sz]e' }
        elseif ($which -eq 'max') { $code = 9; $pattern = '^(Maximi[sz]e|Restore)' }
        elseif ($which -eq 'close') { $code = 20; $pattern = '^Close' }
        else { throw "unknown caption button: $which" }
        # Where the button is drawn first; WM_NCHITTEST answers with older, narrower
        # metrics for classic windows (reported alongside, for comparison).
        $hit = [YmExtra]::HitTest([long]$parts[1], $code)
        $dwm = [YmExtra]::DwmButton([long]$parts[1], $code)
        if ($dwm -ne 'null') { $out = $dwm.Substring(0, $dwm.Length - 1) + ',"via":"DWM caption-button bounds","hitTest":' + $hit + '}' }
        elseif ($hit -ne 'null') { $out = $hit.Substring(0, $hit.Length - 1) + ',"via":"WM_NCHITTEST"}' }
        else {
          $found = Find-UiaButton ([long]$parts[1]) $pattern
          if ($found) { $out = $found }
          else { $out = '{"error":"no ' + $which + ' button at the top of window ' + $parts[1] + ' (neither WM_NCHITTEST nor UI Automation found one)"}' }
        }
      }
      'find-class' { Need-Look; $out = [YmLook]::FindClass((($parts | Select-Object -Skip 1) -join ' ')) }
      'drag' { Need-Look; $out = '{"dragFullWindows":' + [YmLook]::DragFullWindows() + '}' }
      default { $out = '{"error":"unknown command"}' }
    }
  } catch {
    # One line of valid JSON whatever the message holds (line breaks, quotes, backslashes).
    $out = '{"error":"' + ($_.Exception.Message -replace '[\x00-\x1f]+', ' ' -replace '\\', '/' -replace '"', "'") + '"}'
  }
  [Console]::Out.WriteLine($out)
  [Console]::Out.Flush()
}
