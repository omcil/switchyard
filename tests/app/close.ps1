param([int]$id, [switch]$Tray)
# Closes the app's windows the way the X button does, or clicks its tray icon. Only for the process id given.
Add-Type @"
using System; using System.Runtime.InteropServices; using System.Text;
public class W { public delegate bool P(IntPtr h, IntPtr l);
 [DllImport("user32.dll")] public static extern bool EnumWindows(P p, IntPtr l);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint id);
 [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr h);
 [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
 [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l); }
"@
$script:n = 0
$cb = [W+P]{ param($h, $l) $p = 0; [void][W]::GetWindowThreadProcessId($h, [ref]$p)
  if ($p -eq $id) {
    $c = New-Object Text.StringBuilder 99; [void][W]::GetClassName($h, $c, 99)
    # The event loop has a visible window of its own, without a title. Closing that one would break the app.
    if ($Tray) { if ("$c" -eq 'tray_icon_app') { foreach ($m in 0x201, 0x202) { [void][W]::PostMessage($h, 6002, [IntPtr]::Zero, [IntPtr]$m) }; $script:n++ } }
    elseif ([W]::IsWindowVisible($h) -and [W]::GetWindowTextLength($h) -gt 0) { [void][W]::PostMessage($h, 0x10, [IntPtr]::Zero, [IntPtr]::Zero); $script:n++ }
  }
  $true }
[void][W]::EnumWindows($cb, [IntPtr]::Zero)
"closed $n"
