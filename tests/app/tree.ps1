param([int]$Root, [int]$Over = 0)
Add-Type @"
using System; using System.Runtime.InteropServices;
public class M { [StructLayout(LayoutKind.Sequential)] struct C { public uint cb, faults; public UIntPtr peakWs, ws, qpp, qp, qpnp, qnp, page, peakPage, priv, privWs; public ulong shared; }
 [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint a, bool b, int id); [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
 [DllImport("kernel32.dll", EntryPoint="K32GetProcessMemoryInfo")] static extern bool Get(IntPtr h, ref C c, uint n);
 public static double Ws(int id) { var h = OpenProcess(0x1000, false, id); if (h == IntPtr.Zero) return -1; var c = new C(); c.cb = (uint)Marshal.SizeOf(c); var ok = Get(h, ref c, c.cb); CloseHandle(h); return ok ? (double)c.privWs : -1; } }
"@
# Memory and processor time of a process and everything under it. WSP is the private working set, the figure Task Manager shows.
function Snap {
  $all = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CommandLine,KernelModeTime,UserModeTime,PrivatePageCount,WorkingSetSize
  $kids = @{}; foreach ($p in $all) { $k=[int]$p.ParentProcessId; if (!$kids[$k]) { $kids[$k]=@() }; $kids[$k] += $p }
  $q = @($all | Where-Object ProcessId -eq $Root); $out = @()
  while ($q.Count) { $p = $q[0]; $q = @($q | Select-Object -Skip 1) + @($kids[[int]$p.ProcessId] | Where-Object { $_ })
    $type = if ($p.CommandLine -match '--type=(\S+)') { $Matches[1] } elseif ($p.Name -like 'msedgewebview2*') { 'browser' } else { '' }
    $out += [pscustomobject]@{ pid=[int]$p.ProcessId; name=$p.Name; type=$type; wsp=[math]::Round([M]::Ws([int]$p.ProcessId)/1MB,1); priv=[math]::Round($p.PrivatePageCount/1MB,1); ws=[math]::Round($p.WorkingSetSize/1MB,1); cpu=($p.KernelModeTime+$p.UserModeTime)/1e7 } }
  ,$out
}
$a = Snap; $t = Get-Date
if ($Over) { Start-Sleep -Seconds $Over; $b = Snap; $s = ((Get-Date) - $t).TotalSeconds; $was = @{}; $a | ForEach-Object { $was[$_.pid] = $_.cpu }; $cpu = ($b | Where-Object { $_.name -match 'switchyard|msedgewebview2' -and $was.ContainsKey($_.pid) } | ForEach-Object { $_.cpu - $was[$_.pid] } | Measure-Object -Sum).Sum; $a = $b } else { $cpu = $null; $s = 0 }
[pscustomobject]@{ started=((Get-Process -Id $Root).StartTime.ToUniversalTime() - [datetime]'1970-01-01').TotalMilliseconds; cpuSeconds=$cpu; seconds=$s; procs=$a } | ConvertTo-Json -Depth 4 -Compress
