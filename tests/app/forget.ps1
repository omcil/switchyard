# Removes the keys that test copies saved in Windows Credential Manager: only names that end with one of the test data folders.
# (cmdkey can't delete names with letters outside the system's code page.)
Add-Type @"
using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public class Keys {
 [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CredEnumerate(string f, int fl, out int n, out IntPtr p);
 [DllImport("advapi32.dll")] static extern void CredFree(IntPtr p);
 [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool CredDelete(string t, int type, int fl);
 [StructLayout(LayoutKind.Sequential)] struct C { public int Flags; public int Type; public IntPtr Target; }
 public static List<string> Names() { var l = new List<string>(); int n; IntPtr p; if (!CredEnumerate(null, 0, out n, out p)) return l;
  for (int i = 0; i < n; i++) { var c = (C)Marshal.PtrToStructure(Marshal.ReadIntPtr(p, i * IntPtr.Size), typeof(C)); if (c.Type == 1) l.Add(Marshal.PtrToStringUni(c.Target)); }
  CredFree(p); return l; } }
"@
$n = 0
foreach ($k in [Keys]::Names()) { foreach ($d in $env:TEST_DATA -split '\|') { if ($d -and $k.EndsWith(".Switchyard in $d") -and [Keys]::CredDelete($k, 1, 0)) { $n++ } } }
"$n test keys removed"
