param(
    [Parameter(Mandatory = $true)][string]$RequestFile,
    [Parameter(Mandatory = $true)][string]$ResponseFile
)

$ErrorActionPreference = "Stop"

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class IfaWin32 {
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
    public delegate bool EnumChildProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr hWnd, ref POINT lpPoint);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessageW(IntPtr hWnd, uint Msg, IntPtr wParam, string lParam);
    [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr hWndParent, EnumChildProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint uCode, uint uMapType);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT Point);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, uint dwData, UIntPtr dwExtraInfo);
    [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);

    public const int  SW_SHOWNOACTIVATE     = 4;
    public const int  SW_RESTORE            = 9;
    public const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
    public const uint MOUSEEVENTF_RIGHTUP   = 0x0010;
    public const uint WM_ACTIVATE    = 0x0006;
    public const uint WM_SETFOCUS    = 0x0007;
    public const uint WM_SETTEXT     = 0x000C;
    public const uint WM_NCACTIVATE  = 0x0086;
    public const uint BM_CLICK       = 0x00F5;
    public const uint WM_KEYDOWN     = 0x0100;
    public const uint WM_KEYUP       = 0x0101;
    public const uint WM_CHAR        = 0x0102;
    public const uint WM_MOUSEMOVE   = 0x0200;
    public const uint WM_LBUTTONDOWN = 0x0201;
    public const uint WM_LBUTTONUP   = 0x0202;
    public const uint WM_RBUTTONDOWN = 0x0204;
    public const uint WM_RBUTTONUP   = 0x0205;
    public const uint WM_CONTEXTMENU = 0x007B;

    public static bool EnablePerMonitorDpiV2() {
        try { return SetProcessDpiAwarenessContext((IntPtr)(-4)); } catch { return false; }
    }

    public static bool IsPointOwnedByPid(int sx, int sy, int expectedPid) {
        IntPtr hit = WindowFromPoint(new POINT { X = sx, Y = sy });
        if (hit == IntPtr.Zero) return false;
        uint pid;
        GetWindowThreadProcessId(hit, out pid);
        return (int)pid == expectedPid;
    }

    public static bool EnsureWindowRestored(IntPtr hWnd) {
        if (hWnd != IntPtr.Zero && IsIconic(hWnd)) {
            ShowWindow(hWnd, SW_SHOWNOACTIVATE);
            System.Threading.Thread.Sleep(250);
            if (IsIconic(hWnd)) {
                ShowWindow(hWnd, SW_RESTORE);
                System.Threading.Thread.Sleep(350);
            }
            return true;
        }
        return false;
    }

    public static void ActivateWindow(IntPtr hWnd) {
        if (hWnd == IntPtr.Zero) return;
        EnsureWindowRestored(hWnd);
        IntPtr fg = GetForegroundWindow();
        if (fg == hWnd) {
            BringWindowToTop(hWnd);
            return;
        }
        uint fgPid;
        uint fgTid = (fg != IntPtr.Zero) ? GetWindowThreadProcessId(fg, out fgPid) : 0;
        uint myTid = GetCurrentThreadId();
        bool attached = false;
        if (fgTid != 0 && fgTid != myTid) {
            attached = AttachThreadInput(myTid, fgTid, true);
        }
        try {
            BringWindowToTop(hWnd);
            SetForegroundWindow(hWnd);
        } finally {
            if (attached) AttachThreadInput(myTid, fgTid, false);
        }
        System.Threading.Thread.Sleep(150);
    }

    public static IntPtr MakeLParam(int x, int y) {
        return (IntPtr)((y << 16) | (x & 0xFFFF));
    }

    public static void ActivateBackgroundFocus(IntPtr hWnd) {
        SendMessage(hWnd, WM_NCACTIVATE, (IntPtr)1, IntPtr.Zero);
        SendMessage(hWnd, WM_ACTIVATE, (IntPtr)1, IntPtr.Zero);
        SendMessage(hWnd, WM_SETFOCUS, IntPtr.Zero, IntPtr.Zero);
    }

    public static void FocusPointInBackground(IntPtr hWnd, int sx, int sy) {
        POINT p = new POINT { X = sx, Y = sy };
        ScreenToClient(hWnd, ref p);
        IntPtr lp = MakeLParam(p.X, p.Y);
        ActivateBackgroundFocus(hWnd);
        SendMessage(hWnd, WM_MOUSEMOVE, IntPtr.Zero, lp);
        SendMessage(hWnd, WM_LBUTTONDOWN, (IntPtr)1, lp);
        SendMessage(hWnd, WM_LBUTTONUP, IntPtr.Zero, lp);
    }

    public static void PostMouseMoveScreen(IntPtr hWnd, int sx, int sy) {
        POINT p = new POINT { X = sx, Y = sy };
        ScreenToClient(hWnd, ref p);
        IntPtr lp = MakeLParam(p.X, p.Y);
        PostMessage(hWnd, WM_MOUSEMOVE, IntPtr.Zero, lp);
    }

    public static void PostRightClickScreen(IntPtr hWnd, int sx, int sy) {
        POINT p = new POINT { X = sx, Y = sy };
        ScreenToClient(hWnd, ref p);
        IntPtr lp = MakeLParam(p.X, p.Y);
        SendMessage(hWnd, WM_NCACTIVATE, (IntPtr)1, IntPtr.Zero);
        SendMessage(hWnd, WM_ACTIVATE, (IntPtr)1, IntPtr.Zero);
        SendMessage(hWnd, WM_SETFOCUS, IntPtr.Zero, IntPtr.Zero);
        PostMessage(hWnd, WM_MOUSEMOVE, IntPtr.Zero, lp);
        System.Threading.Thread.Sleep(35);
        PostMessage(hWnd, WM_RBUTTONDOWN, (IntPtr)2, lp);
        System.Threading.Thread.Sleep(45);
        PostMessage(hWnd, WM_RBUTTONUP, IntPtr.Zero, lp);
    }

    public static void PostContextMenuScreen(IntPtr hWnd, int sx, int sy) {
        SendMessage(hWnd, WM_NCACTIVATE, (IntPtr)1, IntPtr.Zero);
        SendMessage(hWnd, WM_ACTIVATE, (IntPtr)1, IntPtr.Zero);
        PostMessage(hWnd, WM_CONTEXTMENU, hWnd, MakeLParam(sx, sy));
    }

    public static void RealRightClickScreenAndRestoreCursor(IntPtr hWnd, int sx, int sy) {
        POINT orig;
        bool hasOrig = GetCursorPos(out orig);
        try {
            ActivateWindow(hWnd);
            SetCursorPos(sx, sy);
            System.Threading.Thread.Sleep(45);
            // Guard against accidental hand-bump cursor drift immediately before click
            POINT cur;
            if (GetCursorPos(out cur) && (Math.Abs(cur.X - sx) > 2 || Math.Abs(cur.Y - sy) > 2)) {
                SetCursorPos(sx, sy);
                System.Threading.Thread.Sleep(25);
            }
            mouse_event(MOUSEEVENTF_RIGHTDOWN, 0, 0, 0, UIntPtr.Zero);
            System.Threading.Thread.Sleep(35);
            mouse_event(MOUSEEVENTF_RIGHTUP, 0, 0, 0, UIntPtr.Zero);
            System.Threading.Thread.Sleep(120);
        } finally {
            if (hasOrig) {
                SetCursorPos(orig.X, orig.Y);
            }
        }
    }

    public static void HoverPointAndRestoreCursor(int sx, int sy, int holdMs) {
        POINT orig;
        bool hasOrig = GetCursorPos(out orig);
        try {
            SetCursorPos(sx, sy);
            System.Threading.Thread.Sleep(holdMs);
        } finally {
            if (hasOrig) {
                SetCursorPos(orig.X, orig.Y);
            }
        }
    }

    public static void PostKey(IntPtr hWnd, int vk, bool sendChar) {
        SendMessage(hWnd, WM_ACTIVATE, (IntPtr)1, IntPtr.Zero);
        PostMessage(hWnd, WM_KEYDOWN, (IntPtr)vk, (IntPtr)1);
        if (sendChar) {
            PostMessage(hWnd, WM_CHAR, (IntPtr)vk, (IntPtr)1);
        }
        System.Threading.Thread.Sleep(40);
        PostMessage(hWnd, WM_KEYUP, (IntPtr)vk, (IntPtr)0xC0000001);
    }

    public static void PostKeyExt(IntPtr hWnd, uint vk, bool extended) {
        uint scan = MapVirtualKey(vk, 0);
        uint lDown = 1u | (scan << 16) | (extended ? (1u << 24) : 0u);
        uint lUp   = 1u | (scan << 16) | (extended ? (1u << 24) : 0u) | (1u << 30) | (1u << 31);
        SendMessage(hWnd, WM_ACTIVATE, (IntPtr)1, IntPtr.Zero);
        PostMessage(hWnd, WM_KEYDOWN, (IntPtr)vk, (IntPtr)unchecked((int)lDown));
        System.Threading.Thread.Sleep(50);
        PostMessage(hWnd, WM_KEYUP, (IntPtr)vk, (IntPtr)unchecked((int)lUp));
    }

    public static string GetWin32DialogConfirmText(IntPtr dlgHwnd) {
        string btnText = "";
        EnumChildWindows(dlgHwnd, (h, l) => {
            var cls = new StringBuilder(128);
            GetClassName(h, cls, 128);
            if (cls.ToString() == "Button" && GetDlgCtrlID(h) == 1) {
                var txt = new StringBuilder(128);
                GetWindowText(h, txt, 128);
                btnText = txt.ToString();
                return false;
            }
            return true;
        }, IntPtr.Zero);
        return btnText;
    }

    public static bool FillAndConfirmWin32Dialog(IntPtr dlgHwnd, string filePath) {
        IntPtr targetEdit = IntPtr.Zero;
        IntPtr targetBtn = IntPtr.Zero;
        EnumChildWindows(dlgHwnd, (h, l) => {
            var cls = new StringBuilder(128);
            GetClassName(h, cls, 128);
            int id = GetDlgCtrlID(h);
            string c = cls.ToString();
            if (c == "Edit" && (id == 1001 || id == 1148 || id == 1152)) {
                targetEdit = h;
            }
            if (c == "Button" && id == 1) {
                targetBtn = h;
            }
            return true;
        }, IntPtr.Zero);

        if (targetEdit != IntPtr.Zero && targetBtn != IntPtr.Zero) {
            SendMessageW(targetEdit, WM_SETTEXT, IntPtr.Zero, filePath);
            System.Threading.Thread.Sleep(300);
            PostMessage(targetBtn, BM_CLICK, IntPtr.Zero, IntPtr.Zero);
            return true;
        }
        return false;
    }
}
"@

# Enable Per-Monitor V2 DPI awareness so UIA BoundingRectangle & Win32 coordinates stay exact across mixed-DPI multi-monitor setups
[IfaWin32]::EnablePerMonitorDpiV2() | Out-Null

$UIA_AE   = [System.Windows.Automation.AutomationElement]
$UIA_CT   = [System.Windows.Automation.ControlType]
$UIA_TS   = [System.Windows.Automation.TreeScope]
$UIA_WALK = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$DESKTOP  = $UIA_AE::RootElement

$script:UsedRealMouse = $false
$script:LastMenuMethod = ""

function New-PropCond($prop, $val) {
    return New-Object System.Windows.Automation.PropertyCondition($prop, $val)
}

function Write-JsonResponse($obj) {
    $json = $obj | ConvertTo-Json -Depth 12
    [System.IO.File]::WriteAllText($ResponseFile, $json, (New-Object System.Text.UTF8Encoding($false)))
}

function Get-IfaSession() {
    # Iterate ALL iFA.exe processes so orphaned/headless background processes never shadow the real mainWindow!
    $procs = @(Get-Process -Name 'iFA' -ErrorAction SilentlyContinue)
    if ($procs.Count -eq 0) { return $null }

    $proc = $null
    $root = $null
    foreach ($p in $procs) {
        $condPid = New-PropCond $UIA_AE::ProcessIdProperty $p.Id
        foreach ($w in $DESKTOP.FindAll($UIA_TS::Children, $condPid)) {
            try {
                if ($w.Current.AutomationId -eq "mainWindow" -or $w.Current.Name -match '^iFA Evolution') {
                    $proc = $p
                    $root = $w
                    break
                }
            } catch {}
        }
        if ($root) { break }
    }
    if (-not $root) {
        foreach ($p in $procs) {
            if ($p.MainWindowHandle -ne 0) {
                try {
                    $root = $UIA_AE::FromHandle($p.MainWindowHandle)
                    $proc = $p
                    break
                } catch {}
            }
        }
    }
    if (-not $root -or -not $proc) { return $null }

    $hwnd = [IntPtr]$root.Current.NativeWindowHandle
    $tree = $root.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::AutomationIdProperty "projectTreeListControl"))
    $titleEl = $root.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::AutomationIdProperty "PART_HeaderBorder"))
    $titleText = if ($titleEl) { $titleEl.Current.Name } else { $root.Current.Name }
    $projPath = ""
    if ($titleText -match 'iFA Evolution-(.+)$') {
        $projPath = $Matches[1].Trim()
    }
    if (-not $projPath -or -not (Test-Path -LiteralPath $projPath)) {
        try {
            $cmdLine = (Get-CimInstance Win32_Process -Filter "ProcessId=$($proc.Id)" -ErrorAction SilentlyContinue).CommandLine
            if ($cmdLine -and $cmdLine -match '"([^"]+\.fasln)"') {
                $candProj = $Matches[1].Trim()
                if (Test-Path -LiteralPath $candProj) { $projPath = $candProj }
            }
        } catch {}
    }
    return @{
        Proc        = $proc
        Pid         = $proc.Id
        Hwnd        = $hwnd
        Root        = $root
        Tree        = $tree
        TitleBar    = $titleText
        ProjectPath = $projPath
    }
}

function Get-TreeItemLabel($ti) {
    $cell = $ti.FindFirst($UIA_TS::Children, (New-PropCond $UIA_AE::AutomationIdProperty "Name"))
    if ($cell) {
        $vp = $null
        if ($cell.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
            return $vp.Current.Value
        }
        return $cell.Current.Name
    }
    return $ti.Current.Name
}

function Get-VisibleTreeNodes($session) {
    $list = @()
    if (-not $session.Tree) { return $list }
    $tis = $session.Tree.FindAll($UIA_TS::Descendants, (New-PropCond $UIA_AE::ControlTypeProperty $UIA_CT::TreeItem))
    foreach ($ti in $tis) {
        $cell = $ti.FindFirst($UIA_TS::Children, (New-PropCond $UIA_AE::AutomationIdProperty "Name"))
        $lbl = ""
        if ($cell) {
            $vp = $null
            if ($cell.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
                $lbl = $vp.Current.Value
            } else {
                $lbl = $cell.Current.Name
            }
        }
        if ($lbl) {
            $list += @{
                Element  = $ti
                NameCell = $cell
                Label    = $lbl
            }
        }
    }
    return $list
}

function Get-ChildDialogs($session) {
    $condWin = New-PropCond $UIA_AE::ControlTypeProperty $UIA_CT::Window
    $res = @()
    foreach ($cw in $session.Root.FindAll($UIA_TS::Children, $condWin)) {
        $btns = @()
        foreach ($b in $cw.FindAll($UIA_TS::Descendants, (New-PropCond $UIA_AE::ControlTypeProperty $UIA_CT::Button))) {
            $bn = $b.Current.Name
            if ($bn) { $btns += $bn }
        }
        $texts = @()
        foreach ($t in $cw.FindAll($UIA_TS::Descendants, (New-PropCond $UIA_AE::ControlTypeProperty $UIA_CT::Text))) {
            $tn = $t.Current.Name
            if ($tn -and $tn.Length -gt 1) { $texts += $tn }
        }
        $res += @{
            Element   = $cw
            Name      = $cw.Current.Name
            ClassName = $cw.Current.ClassName
            Buttons   = $btns
            Texts     = ($texts | Select-Object -Unique | Select-Object -First 8)
        }
    }
    return $res
}

function Dismiss-StaleNoticeDialogs($session) {
    foreach ($d in (Get-ChildDialogs $session)) {
        if ($d.Name -match '^PLCopenXML$|^提示$|^信息$|^导出|^导入|同步') {
            $ok = $d.Element.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::NameProperty "确定"))
            if ($ok -and $ok.Current.IsEnabled) {
                try { $ok.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() } catch {}
                Start-Sleep -Milliseconds 400
            }
        }
    }
}

function Collapse-OtherTopDevices($session, $keepLabelRegex = "") {
    foreach ($n in (Get-VisibleTreeNodes $session)) {
        if ($n.Label -match '\[.+\]' -and (-not $keepLabelRegex -or $n.Label -notmatch $keepLabelRegex)) {
            $ecp = $null
            if ($n.Element.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$ecp)) {
                if ($ecp.Current.ExpandCollapseState -eq [System.Windows.Automation.ExpandCollapseState]::Expanded) {
                    try { $ecp.Collapse() } catch {}
                    Start-Sleep -Milliseconds 180
                }
            }
        }
    }
}

function Find-TreeNodeWithScroll($session, [scriptblock]$predicate, $collapseDevicesIfMissing = $false) {
    $nodes = Get-VisibleTreeNodes $session
    foreach ($n in $nodes) {
        if (& $predicate $n) { return $n }
    }
    if ($collapseDevicesIfMissing) {
        Collapse-OtherTopDevices $session ""
        Start-Sleep -Milliseconds 250
        $nodes = Get-VisibleTreeNodes $session
        foreach ($n in $nodes) {
            if (& $predicate $n) { return $n }
        }
    }
    # Fast keyboard scan: Home + up to 5 PageDowns
    if ($nodes.Count -gt 0) {
        try { $nodes[0].Element.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select() } catch {}
        try { $nodes[0].Element.SetFocus() } catch {}
        Start-Sleep -Milliseconds 120
    }
    [IfaWin32]::PostKeyExt($session.Hwnd, 0x24, $true) # Home
    Start-Sleep -Milliseconds 200
    $prevFirst = ""
    for ($pg = 0; $pg -lt 6; $pg++) {
        $nodes = Get-VisibleTreeNodes $session
        foreach ($n in $nodes) {
            if (& $predicate $n) { return $n }
        }
        $curFirst = if ($nodes.Count -gt 0) { $nodes[0].Label } else { "" }
        if ($pg -gt 0 -and $curFirst -eq $prevFirst) { break }
        $prevFirst = $curFirst
        [IfaWin32]::PostKeyExt($session.Hwnd, 0x22, $true) # PageDown
        Start-Sleep -Milliseconds 220
    }
    return $null
}

function Get-AllTreeLabelsWithScroll($session) {
    $seen = New-Object 'System.Collections.Generic.List[string]'
    foreach ($n in (Get-VisibleTreeNodes $session)) {
        if (-not $seen.Contains($n.Label)) { $seen.Add($n.Label) }
    }
    return @($seen.ToArray())
}

function Find-DeviceNode($session, $deviceName, $preferHmi = $false, $readOnly = $false) {
    if (-not $readOnly) {
        Dismiss-StaleNoticeDialogs $session
        Exit-TreeInlineEditIfActive $session
    }
    for ($attempt = 0; $attempt -lt 8; $attempt++) {
        if ((Get-VisibleTreeNodes $session).Count -gt 0) { break }
        if (-not $readOnly -and $attempt -eq 1 -and [IfaWin32]::IsIconic($session.Hwnd)) {
            [IfaWin32]::EnsureWindowRestored($session.Hwnd) | Out-Null
        }
        Start-Sleep -Milliseconds 350
    }
    if ($readOnly) {
        $vis = Get-VisibleTreeNodes $session
        if ($deviceName) {
            $hit = $vis | Where-Object { $_.Label -eq $deviceName -or $_.Label -like "$deviceName*" -or $_.Label -match [regex]::Escape($deviceName) } | Select-Object -First 1
            if ($hit) { return $hit }
        }
        if ($preferHmi) {
            return ($vis | Where-Object { $_.Label -match 'HMI|IT\d|JT\d|View_' } | Select-Object -First 1)
        }
        $plcHit = $vis | Where-Object { $_.Label -match '\[(EVO|APC|AC|AM|PLC|Ino)' -or $_.Label -match '^Device\[' } | Select-Object -First 1
        if ($plcHit) { return $plcHit }
        return ($vis | Where-Object { $_.Label -match '\[.+\]' -and $_.Label -notmatch 'HMI|IT\d|JT\d|View_' } | Select-Object -First 1)
    }
    if ($deviceName) {
        $hit = Find-TreeNodeWithScroll $session {
            param($n)
            ($n.Label -eq $deviceName -or $n.Label -like "$deviceName*" -or $n.Label -match [regex]::Escape($deviceName))
        } $true
        if ($hit) { return $hit }
    }
    if ($preferHmi) {
        return Find-TreeNodeWithScroll $session { param($n) ($n.Label -match 'HMI|IT\d|JT\d|View_') } $true
    }
    $plcHit = Find-TreeNodeWithScroll $session {
        param($n)
        ($n.Label -match '\[(EVO|APC|AC|AM|PLC|Ino)' -or $n.Label -match '^Device\[')
    } $true
    if ($plcHit) { return $plcHit }
    return Find-TreeNodeWithScroll $session {
        param($n)
        ($n.Label -match '\[.+\]' -and $n.Label -notmatch 'HMI|IT\d|JT\d|View_')
    } $true
}

function Expand-ProjectTreeNode($session, $nodeLabelRegex, $expectedChildRegex = "") {
    [IfaWin32]::EnsureWindowRestored($session.Hwnd) | Out-Null
    if ($expectedChildRegex) {
        $already = Get-VisibleTreeNodes $session | Where-Object { $_.Label -match $expectedChildRegex } | Select-Object -First 1
        if ($already) { return $true }
    }
    $target = Find-TreeNodeWithScroll $session { param($n) ($n.Label -match $nodeLabelRegex) } $false
    if (-not $target) { return $false }

    # Check native ExpandCollapsePattern first (pure UIA, zero mouse; allow up to ~5.6s for lazy HMI tree loads)
    $ecp = $null
    if ($target.Element.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$ecp)) {
        $st = $ecp.Current.ExpandCollapseState
        if ($st -eq [System.Windows.Automation.ExpandCollapseState]::LeafNode) { return $true }
        if ($st -eq [System.Windows.Automation.ExpandCollapseState]::Expanded -and (-not $expectedChildRegex)) { return $true }
        if ($st -eq [System.Windows.Automation.ExpandCollapseState]::Collapsed) {
            try {
                $beforeCnt = (Get-VisibleTreeNodes $session).Count
                $ecp.Expand()
                for ($w = 0; $w -lt 16; $w++) {
                    Start-Sleep -Milliseconds 350
                    if ($expectedChildRegex) {
                        $cf = Get-VisibleTreeNodes $session | Where-Object { $_.Label -match $expectedChildRegex } | Select-Object -First 1
                        if ($cf) { return $true }
                    } elseif ($ecp.Current.ExpandCollapseState -eq [System.Windows.Automation.ExpandCollapseState]::Expanded -or (Get-VisibleTreeNodes $session).Count -gt $beforeCnt) {
                        return $true
                    }
                }
            } catch {}
        }
    }

    for ($try = 0; $try -lt 2; $try++) {
        $target = Find-TreeNodeWithScroll $session { param($n) ($n.Label -match $nodeLabelRegex) } $false
        if (-not $target) { return $false }
        $before = (Get-VisibleTreeNodes $session).Count
        $target.Element.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()
        try { $target.Element.GetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern).ScrollIntoView() } catch {}
        $pt = Get-NodeClickPoint $session $target
        if ($pt.Valid) {
            [IfaWin32]::FocusPointInBackground($session.Hwnd, $pt.X, $pt.Y)
        } else {
            try { $target.Element.SetFocus() } catch {}
        }
        Start-Sleep -Milliseconds 150
        [IfaWin32]::PostKeyExt($session.Hwnd, 0x27, $true) # Extended VK_RIGHT
        for ($w = 0; $w -lt 8; $w++) {
            Start-Sleep -Milliseconds 300
            if ($expectedChildRegex) {
                $childFound = Get-VisibleTreeNodes $session | Where-Object { $_.Label -match $expectedChildRegex } | Select-Object -First 1
                if ($childFound) { return $true }
            }
            if ((Get-VisibleTreeNodes $session).Count -gt $before) { return $true }
        }
    }
    return $false
}

function Get-NodeClickPoint($session, $nodeObj) {
    $el = if ($nodeObj.NameCell) { $nodeObj.NameCell } else { $nodeObj.Element }
    $r = $el.Current.BoundingRectangle
    if ([double]::IsInfinity($r.X) -or [double]::IsNaN($r.X) -or $r.Width -le 0 -or $r.Height -le 0) {
        $r = $nodeObj.Element.Current.BoundingRectangle
    }
    $valid = (-not [double]::IsInfinity($r.X)) -and (-not [double]::IsNaN($r.X)) -and ($r.Width -gt 0) -and ($r.Height -gt 0)
    if (-not $valid) {
        return @{ X = 0; Y = 0; Left = 0; Right = 0; Valid = $false; Reason = "节点矩形无效" }
    }

    $left   = $r.X + 4
    $right  = $r.X + $r.Width - 4
    $top    = $r.Y + 2
    $bottom = $r.Y + $r.Height - 2

    # Intersect strictly with projectTreeListControl's visible bounds so clicks NEVER spill outside the tree pane!
    if ($session -and $session.Tree) {
        $tr = $session.Tree.Current.BoundingRectangle
        if ((-not [double]::IsInfinity($tr.X)) -and (-not [double]::IsNaN($tr.X))) {
            if ($tr.Width -lt 20 -or $tr.Height -lt 20) {
                return @{ X = 0; Y = 0; Left = 0; Right = 0; Valid = $false; Reason = "左侧项目树面板宽度过窄或已折叠，请展开项目树面板" }
            }
            $left   = [Math]::Max($left,   $tr.X + 4)
            $right  = [Math]::Min($right,  $tr.X + $tr.Width - 4)
            $top    = [Math]::Max($top,    $tr.Y + 4)
            $bottom = [Math]::Min($bottom, $tr.Y + $tr.Height - 4)
        }
    }

    if ($right -le $left -or $bottom -le $top) {
        return @{ X = 0; Y = 0; Left = 0; Right = 0; Valid = $false; Reason = "目标节点位于项目树可视区域之外" }
    }

    $cx = [int]($left + [Math]::Min(30, ($right - $left) / 2))
    $cy = [int](($top + $bottom) / 2)
    return @{ X = $cx; Y = $cy; Left = [int]$left; Right = [int]$right; Valid = $true; Reason = "" }
}

function Close-ContextMenus($session) {
    [IfaWin32]::PostKeyExt($session.Hwnd, 0x1B, $false)
    Start-Sleep -Milliseconds 100
    [IfaWin32]::PostKeyExt($session.Hwnd, 0x1B, $false)
    Start-Sleep -Milliseconds 100
}

function Find-ContextMenuItem($session, $itemName, $maxTries = 10, $preferType = "Any", $excludeElement = $null) {
    $condPid      = New-PropCond $UIA_AE::ProcessIdProperty $session.Pid
    $condName     = New-PropCond $UIA_AE::NameProperty $itemName
    $condMenu     = New-PropCond $UIA_AE::ControlTypeProperty $UIA_CT::Menu
    $condMenuItem = New-Object System.Windows.Automation.AndCondition(
        (New-PropCond $UIA_AE::ControlTypeProperty $UIA_CT::MenuItem),
        $condName
    )
    $condMenuBtn = New-Object System.Windows.Automation.AndCondition(
        (New-PropCond $UIA_AE::ControlTypeProperty $UIA_CT::Button),
        $condName
    )
    $condAnyItem = New-Object System.Windows.Automation.OrCondition($condMenuBtn, $condMenuItem)

    $searchOrder = switch ($preferType) {
        "MenuItem" { @($condMenuItem, $condMenuBtn) }
        "Button"   { @($condMenuBtn, $condMenuItem) }
        default    { @($condAnyItem) }
    }

    for ($try = 0; $try -lt $maxTries; $try++) {
        Start-Sleep -Milliseconds 150
        # 1) Search inside active DevExpress PopupMenus rendered as ControlType::Menu in mainWindow
        #    (In iFA Evolution DevExpress WPF, leaf commands are Button [BarButtonItemLink*] and submenus are MenuItem [BarSubItemLink*]!)
        try {
            $menus = $session.Root.FindAll($UIA_TS::Descendants, $condMenu)
            foreach ($cond in $searchOrder) {
                foreach ($menuEl in $menus) {
                    foreach ($cand in $menuEl.FindAll($UIA_TS::Descendants, $cond)) {
                        if ($excludeElement) {
                            try {
                                if ([System.Windows.Automation.Automation]::Compare($cand, $excludeElement)) { continue }
                            } catch {}
                        }
                        return $cand
                    }
                }
            }
        } catch {}

        # 2) Search external top-level popup windows owned by iFA.exe
        foreach ($w in $DESKTOP.FindAll($UIA_TS::Children, $condPid)) {
            try {
                if ($w.Current.NativeWindowHandle -eq [int]$session.Hwnd) { continue }
                foreach ($cond in $searchOrder) {
                    foreach ($cand in $w.FindAll($UIA_TS::Descendants, $cond)) {
                        if ($excludeElement) {
                            try {
                                if ([System.Windows.Automation.Automation]::Compare($cand, $excludeElement)) { continue }
                            } catch {}
                        }
                        return $cand
                    }
                }
                $byName = $w.FindFirst($UIA_TS::Descendants, $condName)
                if ($byName) {
                    if (-not $excludeElement -or -not [System.Windows.Automation.Automation]::Compare($byName, $excludeElement)) {
                        return $byName
                    }
                }
            } catch {}
        }
    }
    return $null
}

function Exit-TreeInlineEditIfActive($session) {
    if (-not $session -or -not $session.Tree) { return }
    try {
        $editBox = $session.Tree.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::ControlTypeProperty $UIA_CT::Edit))
        if ($editBox) {
            [IfaWin32]::ActivateBackgroundFocus($session.Hwnd)
            [IfaWin32]::PostKeyExt($session.Hwnd, 0x1B, $false)
            Start-Sleep -Milliseconds 180
        }
    } catch {}
}

function Focus-TreePaneInBackground($session, $nodeObj) {
    # Transfer WPF keyboard focus into projectTreeListControl WITHOUT clicking an already-selected Name cell
    # (which in DevExpress TreeListControl triggers inline rename!).
    $tr = if ($session.Tree) { $session.Tree.Current.BoundingRectangle } else { $null }
    if ($tr -and (-not [double]::IsInfinity($tr.X)) -and $tr.Width -gt 20 -and $tr.Height -gt 20) {
        # Click empty bottom-left margin of tree pane (safe, never hits a Name cell)
        $mx = [int]($tr.X + 6)
        $my = [int]($tr.Y + $tr.Height - 8)
        [IfaWin32]::FocusPointInBackground($session.Hwnd, $mx, $my)
        Start-Sleep -Milliseconds 80
    } else {
        [IfaWin32]::ActivateBackgroundFocus($session.Hwnd)
    }
    $nodeObj.Element.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()
    try { $nodeObj.Element.GetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern).ScrollIntoView() } catch {}
    try { $nodeObj.Element.SetFocus() } catch {}
    Start-Sleep -Milliseconds 100
}

function Open-ContextMenuAndInvoke($session, $nodeObj, $itemName, $subItemName = "") {
    # Restore minimized window without stealing foreground focus whenever possible
    [IfaWin32]::EnsureWindowRestored($session.Hwnd) | Out-Null
    Exit-TreeInlineEditIfActive $session

    $nodeObj.Element.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()
    try { $nodeObj.Element.GetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern).ScrollIntoView() } catch {}
    Start-Sleep -Milliseconds 100

    $firstPrefer = if ($subItemName) { "MenuItem" } else { "Any" }
    $firstItem = $null
    $pt = Get-NodeClickPoint $session $nodeObj

    # Tier 1a (BEST): Pure background activate messages + UIA Select/SetFocus + VK_APPS (zero clicks, zero inline-rename risk)
    [IfaWin32]::ActivateBackgroundFocus($session.Hwnd)
    try { $nodeObj.Element.SetFocus() } catch {}
    Start-Sleep -Milliseconds 90
    [IfaWin32]::PostKeyExt($session.Hwnd, 0x5D, $true)
    $firstItem = Find-ContextMenuItem $session $itemName 4 $firstPrefer
    if ($firstItem) {
        $script:LastMenuMethod = "vk_apps_bg"
    }

    # Tier 1b: If focus was in another dock panel (e.g. bottom Output tab), click empty bottom margin of tree pane
    #          to transfer WPF focus to projectTreeListControl without touching any row's Name cell, then Select + VK_APPS!
    if (-not $firstItem) {
        Close-ContextMenus $session
        Exit-TreeInlineEditIfActive $session
        Focus-TreePaneInBackground $session $nodeObj
        [IfaWin32]::PostKeyExt($session.Hwnd, 0x5D, $true)
        $firstItem = Find-ContextMenuItem $session $itemName 5 $firstPrefer
        if ($firstItem) {
            $script:LastMenuMethod = "vk_apps_bg_treefocus"
        }
    }

    # Tier 2: Zero-mouse, zero-foreground-stealing PostMessage right-click at tree-clamped node coordinates (never triggers rename)
    if (-not $firstItem -and $pt.Valid) {
        Close-ContextMenus $session
        Exit-TreeInlineEditIfActive $session
        $nodeObj.Element.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()
        Start-Sleep -Milliseconds 80
        [IfaWin32]::PostRightClickScreen($session.Hwnd, $pt.X, $pt.Y)
        $firstItem = Find-ContextMenuItem $session $itemName 5 $firstPrefer
        if (-not $firstItem) {
            [IfaWin32]::PostContextMenuScreen($session.Hwnd, $pt.X, $pt.Y)
            $firstItem = Find-ContextMenuItem $session $itemName 4 $firstPrefer
        }
        if ($firstItem) {
            $script:LastMenuMethod = "post_rclick_bg"
        }
    }

    # Tier 3 (LAST RESORT — disabled if IFA_NO_MOUSE=1): Activate window, verify no occlusion, real right-click & restore cursor
    if (-not $firstItem -and $env:IFA_NO_MOUSE -ne "1") {
        Close-ContextMenus $session
        [IfaWin32]::ActivateWindow($session.Hwnd)
        $nodeObj.Element.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()
        try { $nodeObj.Element.GetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern).ScrollIntoView() } catch {}
        Start-Sleep -Milliseconds 220
        $pt2 = Get-NodeClickPoint $session $nodeObj
        if (-not $pt2.Valid) {
            throw "无法定位节点 '$($nodeObj.Label)' 的可点击区域：$($pt2.Reason)"
        }
        $clickX = $pt2.X
        $clickY = $pt2.Y
        if (-not [IfaWin32]::IsPointOwnedByPid($clickX, $clickY, $session.Pid)) {
            $candXs = @([int](($pt2.Left + $pt2.Right) / 2), [int]($pt2.Left + 8), [int]([Math]::Max($pt2.Left, $pt2.Right - 8)))
            $unoccluded = $false
            foreach ($cx in $candXs) {
                if ([IfaWin32]::IsPointOwnedByPid($cx, $clickY, $session.Pid)) {
                    $clickX = $cx
                    $unoccluded = $true
                    break
                }
            }
            if (-not $unoccluded) {
                throw "节点 '$($nodeObj.Label)' 所在屏幕位置 ($clickX, $clickY) 被其他置顶窗口遮挡，已中止模拟右键以避免误点。"
            }
        }
        $script:UsedRealMouse = $true
        $script:LastMenuMethod = "real_rclick"
        [IfaWin32]::RealRightClickScreenAndRestoreCursor($session.Hwnd, $clickX, $clickY)
        $firstItem = Find-ContextMenuItem $session $itemName 10 $firstPrefer
    }

    if (-not $firstItem) {
        Close-ContextMenus $session
        throw "未在节点 '$($nodeObj.Label)' 右键菜单中找到 '$itemName'。"
    }

    if (-not $subItemName) {
        if (-not $firstItem.Current.IsEnabled) {
            Close-ContextMenus $session
            throw "菜单项 '$itemName' 当前处于禁用状态。"
        }
        $firstItem.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        return
    }

    # Submenu expansion: 1) Pure UIA ExpandCollapsePattern (zero mouse)
    $ecp = $null
    if ($firstItem.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$ecp)) {
        try { $ecp.Expand() } catch {}
    }
    $subBtn = Find-ContextMenuItem $session $subItemName 8 "Button" $firstItem

    # Submenu fallback 2: Zero-mouse keyboard VK_RIGHT
    if (-not $subBtn) {
        try { $firstItem.SetFocus() } catch {}
        [IfaWin32]::PostKeyExt($session.Hwnd, 0x27, $true)
        $subBtn = Find-ContextMenuItem $session $subItemName 6 "Button" $firstItem
    }

    # Submenu fallback 3: Zero-mouse background WM_MOUSEMOVE onto submenu item
    if (-not $subBtn) {
        try {
            $mr = $firstItem.Current.BoundingRectangle
            if (-not [double]::IsInfinity($mr.X) -and $mr.Width -gt 0 -and $mr.Height -gt 0) {
                [IfaWin32]::PostMouseMoveScreen($session.Hwnd, [int]($mr.X + $mr.Width / 2), [int]($mr.Y + $mr.Height / 2))
                $subBtn = Find-ContextMenuItem $session $subItemName 6 "Button" $firstItem
            }
        } catch {}
    }

    # Submenu fallback 4 (LAST RESORT — disabled if IFA_NO_MOUSE=1): hover, find & invoke while hovering, then restore cursor
    if (-not $subBtn -and $env:IFA_NO_MOUSE -ne "1") {
        $origPt = New-Object IfaWin32+POINT
        $hasOrig = [IfaWin32]::GetCursorPos([ref]$origPt)
        try {
            $mr = $firstItem.Current.BoundingRectangle
            if (-not [double]::IsInfinity($mr.X) -and $mr.Width -gt 0 -and $mr.Height -gt 0) {
                $hx = [int]($mr.X + $mr.Width / 2)
                $hy = [int]($mr.Y + $mr.Height / 2)
                if ([IfaWin32]::IsPointOwnedByPid($hx, $hy, $session.Pid)) {
                    $script:UsedRealMouse = $true
                    [IfaWin32]::SetCursorPos($hx, $hy) | Out-Null
                    Start-Sleep -Milliseconds 300
                    $subBtn = Find-ContextMenuItem $session $subItemName 6 "Button" $firstItem
                    if ($subBtn -and $subBtn.Current.IsEnabled) {
                        $subBtn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
                        return
                    }
                }
            }
        } catch {}
        finally {
            if ($hasOrig) { [IfaWin32]::SetCursorPos($origPt.X, $origPt.Y) | Out-Null }
        }
    }

    if (-not $subBtn) {
        Close-ContextMenus $session
        throw "未在子菜单 '$itemName' 中找到 '$subItemName'。"
    }
    if (-not $subBtn.Current.IsEnabled) {
        Close-ContextMenus $session
        throw "子菜单项 '$itemName -> $subItemName' 当前处于禁用状态。"
    }
    $subBtn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
}

function Set-DialogTreeNodeChecked($dlg, $ti) {
    # Prefer deterministic UIA TogglePattern on checkbox child so already-checked nodes are never unchecked!
    $chk = $ti.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::ControlTypeProperty $UIA_CT::CheckBox))
    $tp = $null
    if ($chk -and $chk.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$tp)) {
        if ($tp.Current.ToggleState -ne [System.Windows.Automation.ToggleState]::On) {
            $tp.Toggle()
            Start-Sleep -Milliseconds 250
        }
        return
    }
    if ($ti.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$tp)) {
        if ($tp.Current.ToggleState -ne [System.Windows.Automation.ToggleState]::On) {
            $tp.Toggle()
            Start-Sleep -Milliseconds 250
        }
        return
    }
    # Fallback: Select + Focus + Space key
    $ti.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()
    try { $ti.SetFocus() } catch {}
    Start-Sleep -Milliseconds 180
    [IfaWin32]::PostKey([IntPtr]$dlg.Current.NativeWindowHandle, 0x20, $true)
    Start-Sleep -Milliseconds 350
}

function Check-DialogTreeNodes($dlg, $targetNames) {
    $dlgTree = $null
    $tis = $null
    for ($w = 0; $w -lt 20; $w++) {
        $dlgTree = $dlg.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::AutomationIdProperty "treeListControl"))
        if ($dlgTree) {
            $tis = $dlgTree.FindAll($UIA_TS::Descendants, (New-PropCond $UIA_AE::ControlTypeProperty $UIA_CT::TreeItem))
            if ($tis -and $tis.Count -gt 0) { break }
        }
        Start-Sleep -Milliseconds 300
    }
    if (-not $dlgTree) { throw "弹窗 '$($dlg.Current.Name)' 中未找到 treeListControl。" }
    if (-not $tis -or $tis.Count -eq 0) { throw "弹窗对象树为空，无法勾选导出/导入对象。" }

    $checkedCount = 0
    foreach ($targetName in $targetNames) {
        $chosen = $null
        foreach ($ti in $tis) {
            $lbl = Get-TreeItemLabel $ti
            if ($lbl -eq $targetName -or $lbl -like "$targetName*") {
                $chosen = $ti
                break
            }
        }
        if ($chosen) {
            Set-DialogTreeNodeChecked $dlg $chosen
            $checkedCount++
        }
    }
    if ($checkedCount -eq 0 -and $tis.Count -gt 0) {
        Set-DialogTreeNodeChecked $dlg $tis[0]
    }
}

function Wait-ForDialog($session, $nameRegex, $className, $timeoutSec) {
    $condWin = New-PropCond $UIA_AE::ControlTypeProperty $UIA_CT::Window
    $endAt = (Get-Date).AddSeconds($timeoutSec)
    while ((Get-Date) -lt $endAt) {
        foreach ($parent in @($session.Root, $DESKTOP)) {
            foreach ($w in $parent.FindAll($UIA_TS::Children, $condWin)) {
                try {
                    if ($w.Current.ProcessId -ne $session.Pid) { continue }
                    if ($w.Current.NativeWindowHandle -eq [int]$session.Hwnd) { continue }
                    $matchName = (-not $nameRegex) -or ($w.Current.Name -match $nameRegex)
                    $matchCls  = (-not $className) -or ($w.Current.ClassName -eq $className)
                    if ($matchName -and $matchCls) { return $w }
                } catch {}
            }
        }
        Start-Sleep -Milliseconds 250
    }
    return $null
}

function Read-InspectorGrid($inspEl, $tabAid, $gridAid, $maxRows) {
    $rows = New-Object 'System.Collections.Generic.List[object]'
    $tab = $inspEl.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::AutomationIdProperty $tabAid))
    if ($tab) {
        try {
            $tab.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()
            Start-Sleep -Milliseconds 450
        } catch {}
    }
    $grid = $inspEl.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::AutomationIdProperty $gridAid))
    if (-not $grid) { return ,@() }
    $tis = $grid.FindAll($UIA_TS::Descendants, (New-PropCond $UIA_AE::ControlTypeProperty $UIA_CT::TreeItem))
    $count = 0
    foreach ($ti in $tis) {
        if ($count -ge $maxRows) { break }
        $rowObj = @{}
        $hasContent = $false
        $cells = $ti.FindAll($UIA_TS::Children, (New-PropCond $UIA_AE::ControlTypeProperty $UIA_CT::Custom))
        foreach ($c in $cells) {
            $aid = $c.Current.AutomationId
            if (-not $aid) { continue }
            $vp = $null
            $val = if ($c.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) { $vp.Current.Value } else { $c.Current.Name }
            $rowObj[$aid] = $val
            if (-not [string]::IsNullOrWhiteSpace([string]$val)) { $hasContent = $true }
        }
        if ($rowObj.Count -gt 0 -and $hasContent) {
            $rows.Add($rowObj) | Out-Null
            $count++
        }
    }
    return ,[object[]]@($rows.ToArray())
}

function Read-PrecheckGrid($inspEl) {
    $rows = New-Object 'System.Collections.Generic.List[object]'
    $pTab = $inspEl.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::AutomationIdProperty "预检查TabId"))
    if (-not $pTab) { return ,[object[]]@() }
    try {
        $pTab.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()
        Start-Sleep -Milliseconds 450
    } catch {}
    $trees = $inspEl.FindAll($UIA_TS::Descendants, (New-PropCond $UIA_AE::ControlTypeProperty $UIA_CT::Tree))
    $anyTree = $null
    foreach ($tr in $trees) {
        $aid = $tr.Current.AutomationId
        if ($aid -eq "compileGrid" -or $aid -eq "commonGrid") { continue }
        if (-not $tr.Current.IsOffscreen) { $anyTree = $tr; break }
    }
    if (-not $anyTree -and $trees.Count -gt 0) {
        foreach ($tr in $trees) {
            if (-not $tr.Current.IsOffscreen) { $anyTree = $tr; break }
        }
    }
    if (-not $anyTree) { return ,[object[]]@() }
    $tis = $anyTree.FindAll($UIA_TS::Descendants, (New-PropCond $UIA_AE::ControlTypeProperty $UIA_CT::TreeItem))
    $cnt = 0
    foreach ($ti in $tis) {
        if ($cnt -ge 120) { break }
        $rowObj = @{}
        $hasContent = $false
        foreach ($c in $ti.FindAll($UIA_TS::Children, (New-PropCond $UIA_AE::ControlTypeProperty $UIA_CT::Custom))) {
            $aid = $c.Current.AutomationId
            if (-not $aid) { continue }
            $vp = $null
            $v = if ($c.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) { $vp.Current.Value } else { $c.Current.Name }
            $rowObj[$aid] = $v
            if (-not [string]::IsNullOrWhiteSpace([string]$v)) { $hasContent = $true }
        }
        if ($rowObj.Count -gt 0 -and $hasContent) {
            $rows.Add($rowObj) | Out-Null
            $cnt++
        }
    }
    return ,[object[]]@($rows.ToArray())
}

function Read-CompileResult($session) {
    $inspEl = $session.Root.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::AutomationIdProperty "DocumentGroupInspector"))
    if (-not $inspEl) {
        return @{ summary = ""; errorCount = -1; warningCount = -1; messages = @(); precheck = @(); output = @() }
    }
    $compileRows = Read-InspectorGrid $inspEl "编译TabId" "compileGrid" 200
    $summaryBtn = $inspEl.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::AutomationIdProperty "BarItemLinkbCommon"))
    $summary = if ($summaryBtn) { $summaryBtn.Current.Name } else { "" }

    # Wait briefly if summary already reports completion/errors/warnings but compileGrid rows are still flushing
    if ($compileRows.Count -eq 0 -and $summary -match '完成|错误|失败|警告') {
        for ($retry = 0; $retry -lt 5; $retry++) {
            Start-Sleep -Milliseconds 450
            $compileRows = Read-InspectorGrid $inspEl "编译TabId" "compileGrid" 200
            if ($compileRows.Count -gt 0) { break }
        }
    }

    $errCnt = 0
    $warnCnt = 0
    foreach ($r in $compileRows) {
        $d = [string]$r["Description"]
        if ($d -match '(\d+)\s*错误[，,]\s*(\d+)\s*警告') {
            $errCnt = [int]$Matches[1]
            $warnCnt = [int]$Matches[2]
        }
    }
    if ($summary -match '错误[：:]\s*(\d+)') { $errCnt = [int]$Matches[1] }
    if ($summary -match '警告[：:]\s*(\d+)') { $warnCnt = [int]$Matches[1] }

    $precheckRows = Read-PrecheckGrid $inspEl
    $outputRows = Read-InspectorGrid $inspEl "输出TabId" "commonGrid" 80
    $cTab = $inspEl.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::AutomationIdProperty "编译TabId"))
    if ($cTab) { try { $cTab.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select() } catch {} }

    return @{
        summary      = $summary
        errorCount   = $errCnt
        warningCount = $warnCnt
        success      = ($errCnt -eq 0 -and ($summary -match '完成' -or $compileRows.Count -gt 0))
        messages     = $compileRows
        precheck     = $precheckRows
        output       = $outputRows
    }
}

function Wait-FileStable($filePath, $timeoutSec = 30) {
    $lastSz = -1
    $stable = 0
    $loops = $timeoutSec * 2
    for ($k = 0; $k -lt $loops; $k++) {
        Start-Sleep -Milliseconds 500
        if (Test-Path $filePath) {
            $sz = (Get-Item $filePath).Length
            if ($sz -gt 0 -and $sz -eq $lastSz) {
                $stable++
                if ($stable -ge 2) { return $true }
            } else {
                $lastSz = $sz
                $stable = 0
            }
        }
    }
    return $false
}

# =============================================================================
# Main Dispatcher
# =============================================================================
try {
    $reqRaw = [System.IO.File]::ReadAllText($RequestFile, [System.Text.Encoding]::UTF8)
    $req = $reqRaw | ConvertFrom-Json
    $action = [string]$req.action

    switch ($action) {
        "status" {
            $s = Get-IfaSession
            if (-not $s) {
                Write-JsonResponse @{ ok = $true; running = $false; message = "未检测到运行中的 iFA.exe 窗口。" }
                exit 0
            }
            $nodes = Get-VisibleTreeNodes $s
            $labels = @($nodes | ForEach-Object { $_.Label })
            $dev = Find-DeviceNode $s $null $false $true
            $hmi = Find-DeviceNode $s $null $true $true
            $compBtn = $s.Root.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::NameProperty "编译"))
            $saveBtn = $s.Root.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::NameProperty "保存项目"))
            $dlgs = @(Get-ChildDialogs $s | ForEach-Object { @{ name = $_.Name; className = $_.ClassName; buttons = $_.Buttons; texts = $_.Texts } })
            Write-JsonResponse @{
                ok              = $true
                running         = $true
                pid             = $s.Pid
                titleBar        = $s.TitleBar
                projectPath     = $s.ProjectPath
                defaultDevice   = if ($dev) { $dev.Label } else { $null }
                defaultHmi      = if ($hmi) { $hmi.Label } else { $null }
                visibleNodes    = $labels
                compileEnabled  = if ($compBtn) { $compBtn.Current.IsEnabled } else { $false }
                saveEnabled     = if ($saveBtn) { $saveBtn.Current.IsEnabled } else { $false }
                modalDialogs    = $dlgs
            }
        }

        "launch" {
            $ifaExe = if ($req.ifaExe) { [string]$req.ifaExe } else { "" }
            if (-not $ifaExe -or -not (Test-Path $ifaExe)) {
                $cands = @(
                    "C:\Program Files\Inovance\iFA Evolution\Bin\iFA.exe",
                    "C:\Program Files (x86)\Inovance\iFA Evolution\Bin\iFA.exe",
                    "C:\Inovance\iFA Evolution\Bin\iFA.exe",
                    "D:\Inovance\iFA Evolution\Bin\iFA.exe",
                    "E:\Inovance\iFA Evolution\Bin\iFA.exe",
                    "C:\Program Files\Inovance\iFA Evolution\iFA.exe",
                    "C:\Program Files (x86)\Inovance\iFA Evolution\iFA.exe",
                    "C:\Inovance\iFA Evolution\iFA.exe",
                    "D:\Inovance\iFA Evolution\iFA.exe",
                    "E:\Inovance\iFA Evolution\iFA.exe"
                )
                $detected = ($cands | Where-Object { Test-Path $_ } | Select-Object -First 1)
                if ($detected) { $ifaExe = $detected }
                elseif (-not $ifaExe) { $ifaExe = $cands[0] }
            }
            $proj   = if ($req.projectPath) { [string]$req.projectPath } else { "" }
            $timeout = if ($req.timeoutSec) { [int]$req.timeoutSec } else { 50 }

            $s = Get-IfaSession
            if ($s) {
                Write-JsonResponse @{
                    ok          = $true
                    reused      = $true
                    pid         = $s.Pid
                    projectPath = $s.ProjectPath
                    titleBar    = $s.TitleBar
                    message     = "已复用正在运行的 iFA 实例（遵循安全铁律：绝不强杀已有进程）。"
                }
                exit 0
            }

            if (-not (Test-Path $ifaExe)) { throw "找不到 iFA 可执行文件：$ifaExe" }
            if ($proj -and -not (Test-Path $proj)) { throw "找不到指定工程文件：$proj" }
            if ($proj) { Start-Process -FilePath $ifaExe -ArgumentList "`"$proj`"" }
            else { Start-Process -FilePath $ifaExe }

            $deadline = (Get-Date).AddSeconds($timeout)
            $loaded = $null
            while ((Get-Date) -lt $deadline) {
                $sTry = Get-IfaSession
                if ($sTry -and $sTry.Tree -and $null -ne $UIA_WALK.GetFirstChild($sTry.Tree)) {
                    Start-Sleep -Seconds 3
                    $loaded = Get-IfaSession
                    break
                }
                Start-Sleep -Seconds 1
            }
            if (-not $loaded) { throw "启动 iFA 超时（>${timeout}s），请检查是否弹出授权或更新提示框。" }
            $dev = Find-DeviceNode $loaded $null $false
            $hmi = Find-DeviceNode $loaded $null $true
            Write-JsonResponse @{
                ok            = $true
                reused        = $false
                pid           = $loaded.Pid
                projectPath   = $loaded.ProjectPath
                titleBar      = $loaded.TitleBar
                defaultDevice = if ($dev) { $dev.Label } else { $null }
                defaultHmi    = if ($hmi) { $hmi.Label } else { $null }
            }
        }

        "add_device" {
            $s = Get-IfaSession
            if (-not $s) { throw "未检测到运行中的 iFA.exe。" }
            $category = if ($req.category) { [string]$req.category } else { "PLC" }
            $model    = [string]$req.model
            if (-not $model) { throw "缺少 model 参数（如 EVO523-0808TN(TP) 或 IT9070E）。" }
            $devName  = if ($req.deviceName) { [string]$req.deviceName } else { "" }

            # Always scroll to top of project tree first so $projRoot is the actual solution root (not a scrolled-down device!)
            Collapse-OtherTopDevices $s ""
            $nodes = Get-VisibleTreeNodes $s
            if ($nodes.Count -eq 0) { throw "项目树为空，请确认已打开工程。" }
            $projNameHint = if ($s.ProjectPath) { [System.IO.Path]::GetFileNameWithoutExtension($s.ProjectPath) } else { "" }
            $projRoot = $null
            if ($projNameHint) {
                $projRoot = Find-TreeNodeWithScroll $s { param($n) ($n.Label -eq $projNameHint) } $false
            }
            if (-not $projRoot) {
                # Scroll to very top via Home key and take first node
                try { $nodes[0].Element.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select() } catch {}
                [IfaWin32]::ActivateBackgroundFocus($s.Hwnd)
                [IfaWin32]::PostKeyExt($s.Hwnd, 0x24, $true) # Home
                Start-Sleep -Milliseconds 220
                $nodes = Get-VisibleTreeNodes $s
                $projRoot = $nodes[0]
            }
            $beforeLabels = @(Get-VisibleTreeNodes $s | ForEach-Object { $_.Label })

            Open-ContextMenuAndInvoke $s $projRoot "添加设备"
            $dlg = Wait-ForDialog $s "添加新设备" $null 10
            if (-not $dlg) { throw "未弹出 [添加新设备] 对话框。" }
            $dlgHwnd = [IntPtr]$dlg.Current.NativeWindowHandle

            # 1. Select category in lbxMenu (PLC / HMI / PC系统)
            $lbx = $dlg.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::AutomationIdProperty "lbxMenu"))
            if ($lbx) {
                $catItems = $lbx.FindAll($UIA_TS::Children, (New-PropCond $UIA_AE::ControlTypeProperty $UIA_CT::ListItem))
                foreach ($ci in $catItems) {
                    $tx = $ci.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::ControlTypeProperty $UIA_CT::Text))
                    if ($tx -and ($tx.Current.Name -eq $category -or $tx.Current.Name -match [regex]::Escape($category))) {
                        $ci.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()
                        Start-Sleep -Milliseconds 600
                        break
                    }
                }
            }

            # 2. Locate model in treeList FIRST (auto-expand collapsed series folders if needed!)
            #    Note: selecting a model resets the device-name TextBox in iFA, so custom deviceName MUST be written AFTER model selection!
            $tl = $dlg.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::AutomationIdProperty "treeList"))
            if (-not $tl) { throw "添加新设备弹窗中未找到 treeList。" }
            $okBtn = $dlg.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::NameProperty "确定"))

            $foundModel = $null
            $availableModels = @()
            $expandedLabels = @{}
            for ($pass = 0; $pass -lt 4; $pass++) {
                $tis = $tl.FindAll($UIA_TS::Descendants, (New-PropCond $UIA_AE::ControlTypeProperty $UIA_CT::TreeItem))
                $availableModels = @()
                # First try exact/partial match among currently visible items
                foreach ($ti in $tis) {
                    $lbl = Get-TreeItemLabel $ti
                    if ($lbl) { $availableModels += $lbl }
                    if ($lbl -eq $model -or $lbl -like "$model*" -or $lbl -match [regex]::Escape($model)) {
                        try { $ti.GetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern).ScrollIntoView() } catch {}
                        $ti.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()
                        Start-Sleep -Milliseconds 450
                        if ($okBtn.Current.IsEnabled) {
                            $foundModel = $lbl
                            break
                        } else {
                            $ecp = $null
                            if ($ti.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$ecp)) {
                                try { $ecp.Expand() } catch {}
                            }
                            try { $ti.SetFocus() } catch {}
                            [IfaWin32]::PostKeyExt($dlgHwnd, 0x27, $true)
                            $expandedLabels[$lbl] = $true
                            Start-Sleep -Milliseconds 400
                        }
                    }
                }
                if ($foundModel) { break }
                # If not found yet, expand all collapsed non-leaf category/series folders in treeList
                $didExpand = $false
                foreach ($ti in $tis) {
                    $lbl = Get-TreeItemLabel $ti
                    if (-not $lbl -or $expandedLabels.ContainsKey($lbl)) { continue }
                    try { $ti.GetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern).ScrollIntoView() } catch {}
                    $ti.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()
                    Start-Sleep -Milliseconds 180
                    if (-not $okBtn.Current.IsEnabled) {
                        $ecp = $null
                        if ($ti.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$ecp)) {
                            try { $ecp.Expand() } catch {}
                        }
                        try { $ti.SetFocus() } catch {}
                        [IfaWin32]::PostKeyExt($dlgHwnd, 0x27, $true)
                        $expandedLabels[$lbl] = $true
                        $didExpand = $true
                        Start-Sleep -Milliseconds 280
                    }
                }
                if (-not $didExpand) { break }
            }

            if (-not $foundModel -or -not $okBtn.Current.IsEnabled) {
                $cancelBtn = $dlg.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::NameProperty "取消"))
                if ($cancelBtn) { try { $cancelBtn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() } catch {} }
                $sample = ($availableModels | Select-Object -First 25) -join ", "
                throw "未在分类 '$category' 中找到可用型号 '$model'。可选型号示例：[$sample]"
            }

            # 3. Optional custom device name in TextBox (set AFTER model selection so iFA does not overwrite it!)
            if ($devName) {
                $edits = $dlg.FindAll($UIA_TS::Descendants, (New-PropCond $UIA_AE::ControlTypeProperty $UIA_CT::Edit))
                $targetEdit = $null
                foreach ($ed in $edits) {
                    if (-not $ed.Current.IsEnabled) { continue }
                    $vp0 = $null
                    if ($ed.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp0)) {
                        $curVal = [string]$vp0.Current.Value
                        if ($curVal -match '^(Device|PLC|HMI|PC|Ino)') {
                            $targetEdit = $ed
                            break
                        }
                        if (-not $targetEdit -and $curVal) { $targetEdit = $ed }
                    }
                }
                if (-not $targetEdit -and $edits.Count -gt 0) { $targetEdit = $edits[$edits.Count - 1] }
                if ($targetEdit) {
                    $vp = $null
                    if ($targetEdit.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
                        $vp.SetValue($devName)
                        Start-Sleep -Milliseconds 250
                    }
                }
            }

            # Uncheck "打开设备视图" if checked so workspace stays clean
            $chkView = $dlg.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::NameProperty "打开设备视图"))
            if ($chkView -and $chkView.Current.IsEnabled) {
                $tp = $null
                if ($chkView.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$tp)) {
                    if ($tp.Current.ToggleState -eq [System.Windows.Automation.ToggleState]::On) {
                        $tp.Toggle()
                        Start-Sleep -Milliseconds 200
                    }
                }
            }

            $okBtn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
            # Wait for device creation (can take 3~15 seconds for PLC/HMI initialization)
            $addedNode = $null
            for ($sec = 0; $sec -lt 30; $sec++) {
                Start-Sleep -Seconds 1
                if ($sec -eq 3 -or $sec -eq 8 -or $sec -eq 15) {
                    Collapse-OtherTopDevices $s ""
                }
                $afterLabels = @(Get-VisibleTreeNodes $s | ForEach-Object { $_.Label })
                $diff = @($afterLabels | Where-Object { $beforeLabels -notcontains $_ -and $_ -match '\[.+\]' })
                if ($diff.Count -gt 0) {
                    $namedHit = if ($devName) { @($diff | Where-Object { $_ -like "$devName*" -or $_ -match [regex]::Escape($devName) }) } else { @() }
                    $addedNode = if ($namedHit.Count -gt 0) { $namedHit[-1] } else { $diff[-1] }
                    Start-Sleep -Seconds 2
                    break
                }
            }
            Dismiss-StaleNoticeDialogs $s
            Write-JsonResponse @{
                ok           = $true
                category     = $category
                matchedModel = $foundModel
                addedDevice  = $addedNode
                visibleNodes = @(Get-VisibleTreeNodes $s | ForEach-Object { $_.Label })
                mouseUsed    = [bool]$script:UsedRealMouse
                menuMethod   = $script:LastMenuMethod
            }
        }

        "dialogs" {
            $s = Get-IfaSession
            if (-not $s) { throw "未检测到运行中的 iFA.exe。" }
            $dismiss = [bool]$req.dismiss
            $dlgs = Get-ChildDialogs $s
            $dismissed = @()
            if ($dismiss) {
                foreach ($d in $dlgs) {
                    if ($d.Name -match 'PLCopenXML|提示|信息|完成|导入|导出') {
                        $btn = $d.Element.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::NameProperty "确定"))
                        if ($btn -and $btn.Current.IsEnabled) {
                            $btn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
                            $dismissed += $d.Name
                            Start-Sleep -Milliseconds 300
                        }
                    }
                }
            }
            Write-JsonResponse @{
                ok        = $true
                dialogs   = @($dlgs | ForEach-Object { @{ name = $_.Name; className = $_.ClassName; buttons = $_.Buttons; texts = $_.Texts } })
                dismissed = $dismissed
            }
        }

        "save" {
            $s = Get-IfaSession
            if (-not $s) { throw "未检测到运行中的 iFA.exe。" }
            $saveBtn = $s.Root.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::NameProperty "保存项目"))
            if (-not $saveBtn) { throw "未找到工具栏 [保存项目] 按钮。" }
            if (-not $saveBtn.Current.IsEnabled) {
                Write-JsonResponse @{ ok = $true; saved = $false; message = "当前工程无未保存修改（保存按钮未使能）。" }
                exit 0
            }
            $saveBtn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
            Start-Sleep -Seconds 2
            Write-JsonResponse @{ ok = $true; saved = $true; projectPath = $s.ProjectPath }
        }

        "export_xml" {
            $s = Get-IfaSession
            if (-not $s) { throw "未检测到运行中的 iFA.exe，请先打开工程或调用 ifa_launch。" }
            $dev = Find-DeviceNode $s $req.deviceName $false
            if (-not $dev) { throw "未找到可用的 PLC 设备节点。" }
            $outPath = [string]$req.exportPath
            if (-not $outPath) { throw "缺少 exportPath 参数。" }
            $scopeNode = if ($req.scopeNode) { [string]$req.scopeNode } else { "编程" }

            $outDir = Split-Path -Parent $outPath
            if ($outDir -and -not (Test-Path $outDir)) { New-Item -ItemType Directory -Path $outDir -Force | Out-Null }
            if (Test-Path $outPath) { Remove-Item $outPath -Force }

            Open-ContextMenuAndInvoke $s $dev "PLCopenXML" "从设备导出"

            $expDlg = Wait-ForDialog $s "导出PLCopenXML" $null 10
            if (-not $expDlg) { throw "未弹出 [导出PLCopenXML] 对话框。" }

            Check-DialogTreeNodes $expDlg @($scopeNode)

            $okBtn = $expDlg.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::NameProperty "确定"))
            if (-not $okBtn -or -not $okBtn.Current.IsEnabled) {
                throw "勾选 '$scopeNode' 后，[确定] 按钮仍未使能。"
            }
            $okBtn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()

            $saveDlg = Wait-ForDialog $s "请选择导出路径|保存|另存为|Save" "#32770" 10
            if (-not $saveDlg) { throw "未弹出系统保存路径对话框。" }

            $filled = [IfaWin32]::FillAndConfirmWin32Dialog([IntPtr]$saveDlg.Current.NativeWindowHandle, $outPath)
            if (-not $filled) { throw "无法向保存对话框写入目标路径。" }

            $exported = Wait-FileStable $outPath 30
            Start-Sleep -Milliseconds 600
            $doneDlg = Wait-ForDialog $s "^PLCopenXML$" $null 8
            if ($doneDlg) {
                $okDone = $doneDlg.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::NameProperty "确定"))
                if ($okDone -and $okDone.Current.IsEnabled) {
                    $okDone.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
                    Start-Sleep -Milliseconds 500
                }
            }

            if (-not $exported) { throw "导出超时，未生成有效 XML 文件：$outPath" }
            $fi = Get-Item $outPath
            Write-JsonResponse @{
                ok          = $true
                device      = $dev.Label
                projectPath = $s.ProjectPath
                scopeNode   = $scopeNode
                exportPath  = $fi.FullName
                bytes       = $fi.Length
                mouseUsed   = [bool]$script:UsedRealMouse
                menuMethod  = $script:LastMenuMethod
            }
        }

        "import_xml" {
            $s = Get-IfaSession
            if (-not $s) { throw "未检测到运行中的 iFA.exe，请先打开工程或调用 ifa_launch。" }
            $dev = Find-DeviceNode $s $req.deviceName $false
            if (-not $dev) {
                $vis = @(Get-VisibleTreeNodes $s | ForEach-Object { $_.Label }) -join ", "
                $dlgs = @(Get-ChildDialogs $s | ForEach-Object { "$($_.Name)($($_.ClassName))" }) -join ", "
                throw "未找到可用的 PLC 设备节点。(TreeFound=$($null -ne $s.Tree), Visible=[$vis], Dialogs=[$dlgs])"
            }
            $impPath = [string]$req.importPath
            if (-not $impPath -or -not (Test-Path $impPath)) { throw "待导入 XML 文件不存在：$impPath" }

            $conflictMode = if ($req.conflictMode) { [string]$req.conflictMode } else { "overwrite" }
            $conflictRadioName = switch ($conflictMode) {
                "overwrite" { "全部覆盖" }
                "rename"    { "全部重命名" }
                "skip"      { "全部跳过" }
                default     { "全部覆盖" }
            }
            $scopeNodes = @()
            if ($req.scopeNodes -and $req.scopeNodes.Count -gt 0) {
                foreach ($sn in $req.scopeNodes) { $scopeNodes += [string]$sn }
            } elseif ($req.scopeNode) {
                $scopeNodes += [string]$req.scopeNode
            } else {
                $scopeNodes += "编程"
            }

            Open-ContextMenuAndInvoke $s $dev "PLCopenXML" "从外部导入"

            $openDlg = Wait-ForDialog $s "请选择文件|打开|Open" "#32770" 10
            if (-not $openDlg) { throw "未弹出系统文件选择对话框。" }

            $filled = [IfaWin32]::FillAndConfirmWin32Dialog([IntPtr]$openDlg.Current.NativeWindowHandle, $impPath)
            if (-not $filled) { throw "无法向文件选择框写入 XML 路径。" }

            $impDlg = Wait-ForDialog $s "导入PLCopenXML" $null 15
            if (-not $impDlg) { throw "未弹出 [导入PLCopenXML] 对象选择窗口（请检查 XML 合法性）。" }

            $okBtn = $impDlg.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::NameProperty "确定"))
            if (-not $okBtn.Current.IsEnabled) {
                Check-DialogTreeNodes $impDlg $scopeNodes
            }
            if (-not $okBtn.Current.IsEnabled) {
                Check-DialogTreeNodes $impDlg @("Device")
            }
            if (-not $okBtn.Current.IsEnabled) {
                throw "勾选 '$($scopeNodes -join ',')' 后，[确定] 按钮仍未使能。"
            }
            $okBtn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()

            Start-Sleep -Seconds 2
            $handledConflict = $false
            $conflictDlg = Wait-ForDialog $s "导入PLCopenXML" $null 4
            if ($conflictDlg) {
                $radio = $conflictDlg.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::NameProperty $conflictRadioName))
                if ($radio) {
                    $sip = $null
                    if ($radio.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$sip)) {
                        $sip.Select()
                        $handledConflict = $true
                        Start-Sleep -Milliseconds 300
                    }
                }
                $ok2 = $conflictDlg.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::NameProperty "确定"))
                if ($ok2 -and $ok2.Current.IsEnabled) {
                    $ok2.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
                }
            }

            $doneDlg = Wait-ForDialog $s "^PLCopenXML$" $null 20
            $doneTexts = @()
            if ($doneDlg) {
                foreach ($t in $doneDlg.FindAll($UIA_TS::Descendants, (New-PropCond $UIA_AE::ControlTypeProperty $UIA_CT::Text))) {
                    if ($t.Current.Name) { $doneTexts += $t.Current.Name }
                }
                $okDone = $doneDlg.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::NameProperty "确定"))
                if ($okDone -and $okDone.Current.IsEnabled) {
                    $okDone.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
                    Start-Sleep -Milliseconds 600
                }
            }

            Start-Sleep -Milliseconds 600
            $inspEl = $s.Root.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::AutomationIdProperty "DocumentGroupInspector"))
            $outRows = if ($inspEl) { Read-InspectorGrid $inspEl "输出TabId" "commonGrid" 30 } else { @() }

            Write-JsonResponse @{
                ok              = $true
                device          = $dev.Label
                importPath      = $impPath
                scopeNodes      = $scopeNodes
                conflictMode    = $conflictMode
                handledConflict = $handledConflict
                dialogTexts     = $doneTexts
                outputLog       = $outRows
                mouseUsed       = [bool]$script:UsedRealMouse
                menuMethod      = $script:LastMenuMethod
            }
        }

        "export_io_mapping" {
            $s = Get-IfaSession
            if (-not $s) { throw "未检测到运行中的 iFA.exe。" }
            $dev = Find-DeviceNode $s $req.deviceName $false
            if (-not $dev) { throw "未找到可用的 PLC 设备节点。" }
            $outPath = [string]$req.exportPath
            if (-not $outPath) { throw "缺少 exportPath 参数。" }
            $outDir = Split-Path -Parent $outPath
            if ($outDir -and -not (Test-Path $outDir)) { New-Item -ItemType Directory -Path $outDir -Force | Out-Null }
            if (Test-Path $outPath) { Remove-Item $outPath -Force }

            Open-ContextMenuAndInvoke $s $dev "导出IO映射"
            $saveDlg = Wait-ForDialog $s "路径|保存|另存为|导出|Save|选择" "#32770" 10
            if (-not $saveDlg) { throw "未弹出导出 IO 映射保存对话框。" }
            $dlgHwnd = [IntPtr]$saveDlg.Current.NativeWindowHandle
            $btnTxt = [IfaWin32]::GetWin32DialogConfirmText($dlgHwnd)
            if ($btnTxt -match '选择文件夹|确定|Select') {
                $tmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("ifa_io_exp_" + [Guid]::NewGuid().ToString("N").Substring(0,8))
                New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null
                [IfaWin32]::FillAndConfirmWin32Dialog($dlgHwnd, $tmpDir) | Out-Null
                $foundFile = $null
                for ($k = 0; $k -lt 40; $k++) {
                    Start-Sleep -Milliseconds 500
                    $cands = @(Get-ChildItem -Path $tmpDir -File -ErrorAction SilentlyContinue | Where-Object { $_.Length -gt 0 })
                    if ($cands.Count -gt 0) {
                        Start-Sleep -Milliseconds 700
                        $foundFile = $cands[0]
                        break
                    }
                }
                Dismiss-StaleNoticeDialogs $s
                if (-not $foundFile) { throw "导出 IO 映射超时（文件夹模式未生成文件）：$tmpDir" }
                Copy-Item $foundFile.FullName $outPath -Force
                Remove-Item $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
            } else {
                [IfaWin32]::FillAndConfirmWin32Dialog($dlgHwnd, $outPath) | Out-Null
                $ok = Wait-FileStable $outPath 20
                Start-Sleep -Milliseconds 500
                Dismiss-StaleNoticeDialogs $s
                if (-not $ok) { throw "导出 IO 映射超时或未生成文件：$outPath" }
            }
            $fi = Get-Item $outPath
            Write-JsonResponse @{ ok = $true; device = $dev.Label; exportPath = $fi.FullName; bytes = $fi.Length; dialogConfirmBtn = $btnTxt; mouseUsed = [bool]$script:UsedRealMouse; menuMethod = $script:LastMenuMethod }
        }

        "compile" {
            $s = Get-IfaSession
            if (-not $s) { throw "未检测到运行中的 iFA.exe。" }
            $preferHmi = [bool]$req.isHmi
            $dev = Find-DeviceNode $s $req.deviceName $preferHmi
            if (-not $dev) { throw "未找到指定的目标设备节点（isHmi=$preferHmi）。" }
            $timeout = if ($req.timeoutSec) { [int]$req.timeoutSec } else { 60 }

            $dev.Element.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()
            Start-Sleep -Milliseconds 350

            $compBtn = $s.Root.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::NameProperty "编译"))
            $inspEl = $s.Root.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::AutomationIdProperty "DocumentGroupInspector"))

            # Snapshot previous compile summary so we never mistake stale results for a finished compile
            $prevSumTxt = ""
            if ($inspEl) {
                $prevSumBtn = $inspEl.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::AutomationIdProperty "BarItemLinkbCommon"))
                if ($prevSumBtn) { $prevSumTxt = [string]$prevSumBtn.Current.Name }
            }

            if ([bool]$req.rebuild -or $preferHmi) {
                $subCmd = if ([bool]$req.rebuild) { "重新编译" } else { "编译" }
                Open-ContextMenuAndInvoke $s $dev "编译" $subCmd
            } else {
                if (-not $compBtn -or -not $compBtn.Current.IsEnabled) {
                    Open-ContextMenuAndInvoke $s $dev "编译" "编译"
                } else {
                    $script:LastMenuMethod = "uia_toolbar"
                    $compBtn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
                }
            }

            $sawBusy = $false
            $sawStatusChange = $false
            for ($p = 0; $p -lt 12; $p++) {
                Start-Sleep -Milliseconds 300
                if ($compBtn -and -not $compBtn.Current.IsEnabled) { $sawBusy = $true; break }
                if ($inspEl) {
                    $sb0 = $inspEl.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::AutomationIdProperty "BarItemLinkbCommon"))
                    $st0 = if ($sb0) { [string]$sb0.Current.Name } else { "" }
                    if ($st0 -and $st0 -ne $prevSumTxt) {
                        $sawStatusChange = $true
                        if ($st0 -match '正在|编译中') { $sawBusy = $true; break }
                    }
                }
            }
            $deadline = (Get-Date).AddSeconds($timeout)
            $minDoneAt = (Get-Date).AddSeconds(2)
            $finished = $false
            while ((Get-Date) -lt $deadline) {
                Start-Sleep -Milliseconds 650
                $btnEn = if ($compBtn) { $compBtn.Current.IsEnabled } else { $true }
                if (-not $btnEn) { $sawBusy = $true; continue }
                $cTab = if ($inspEl) { $inspEl.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::AutomationIdProperty "编译TabId")) } else { $null }
                if ($cTab) { try { $cTab.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select() } catch {} }
                $sumBtn = if ($inspEl) { $inspEl.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::AutomationIdProperty "BarItemLinkbCommon")) } else { $null }
                $sumTxt = if ($sumBtn) { [string]$sumBtn.Current.Name } else { "" }
                if ($sumTxt -match '正在|编译中') { $sawBusy = $true; continue }
                if ($sumTxt -and $sumTxt -ne $prevSumTxt) { $sawStatusChange = $true }
                if ($btnEn -and ($sawBusy -or $sawStatusChange -or ((Get-Date) -ge $minDoneAt -and $sumTxt -match '完成|错误|失败|警告'))) {
                    Start-Sleep -Milliseconds 800
                    $finished = $true
                    break
                }
            }

            $res = Read-CompileResult $s
            $res["ok"] = $true
            $res["device"] = $dev.Label
            $res["isHmi"] = $preferHmi
            $res["timedOut"] = (-not $finished)
            $res["mouseUsed"] = [bool]$script:UsedRealMouse
            $res["menuMethod"] = $script:LastMenuMethod
            Write-JsonResponse $res
        }

        "diagnostics" {
            $s = Get-IfaSession
            if (-not $s) { throw "未检测到运行中的 iFA.exe。" }
            $res = Read-CompileResult $s
            Write-JsonResponse @{
                ok       = $true
                compile  = $res
                precheck = $res.precheck
            }
        }

        "sim_control" {
            $s = Get-IfaSession
            if (-not $s) { throw "未检测到运行中的 iFA.exe。" }
            $cmd = [string]$req.command
            $btnName = switch ($cmd) {
                "start_sim"        { "启动仿真" }
                "start_pc_runtime" { "在PC上启动运行系统" }
                "run"              { "启动" }
                "stop"             { "停止" }
                "go_offline"       { "离线" }
                default            { throw "不支持的仿真命令 '$cmd'（仅允许 start_sim / start_pc_runtime / run / stop / go_offline）。" }
            }
            $dev = Find-DeviceNode $s $req.deviceName $false
            if ($dev) {
                $dev.Element.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()
                Start-Sleep -Milliseconds 300
            }
            $btn = $s.Root.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::NameProperty $btnName))
            if (-not $btn) { throw "未找到工具栏 [$btnName] 按钮。" }
            if (-not $btn.Current.IsEnabled) {
                Write-JsonResponse @{ ok = $true; invoked = $false; button = $btnName; message = "按钮 [$btnName] 当前未使能（请确认已选中设备或处于对应仿真状态）。" }
                exit 0
            }
            $btn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
            Start-Sleep -Seconds 2
            $dlgs = @(Get-ChildDialogs $s | ForEach-Object { @{ name = $_.Name; buttons = $_.Buttons; texts = $_.Texts } })
            Write-JsonResponse @{ ok = $true; invoked = $true; button = $btnName; device = if ($dev) { $dev.Label } else { $null }; modalDialogs = $dlgs }
        }

        "hmi_tree" {
            $s = Get-IfaSession
            if (-not $s) { throw "未检测到运行中的 iFA.exe。" }
            $hmi = Find-DeviceNode $s $req.hmiName $true
            if (-not $hmi) { throw "工程中未找到 HMI 设备节点（可先调用 ifa_add_device 添加如 IT9070E）。" }
            $hmiPat = [regex]::Escape($hmi.Label)
            Expand-ProjectTreeNode $s "^$hmiPat$" "^画面$" | Out-Null
            if ([bool]$req.expandSubnodes) {
                foreach ($sub in @("画面", "变量", "脚本")) {
                    Expand-ProjectTreeNode $s "^$sub$" | Out-Null
                }
            }
            $all = Get-AllTreeLabelsWithScroll $s
            Write-JsonResponse @{ ok = $true; hmi = $hmi.Label; visibleNodes = $all }
        }

        "hmi_add_item" {
            $s = Get-IfaSession
            if (-not $s) { throw "未检测到运行中的 iFA.exe。" }
            $hmi = Find-DeviceNode $s $req.hmiName $true
            if (-not $hmi) { throw "工程中未找到 HMI 设备节点。" }
            $parentNode = [string]$req.parentNode   # 画面 / 变量 / 脚本
            $menuItem   = [string]$req.menuItem     # 添加画面 / 添加变量表 / 添加脚本 / 添加组

            $hmiPat = [regex]::Escape($hmi.Label)
            Expand-ProjectTreeNode $s "^$hmiPat$" "^$([regex]::Escape($parentNode))$" | Out-Null
            Expand-ProjectTreeNode $s "^$([regex]::Escape($parentNode))$" | Out-Null

            $before = Get-AllTreeLabelsWithScroll $s
            $target = Find-TreeNodeWithScroll $s { param($n) ($n.Label -eq $parentNode) }
            if (-not $target) { throw "未在 HMI 下找到 '$parentNode' 节点。" }

            Open-ContextMenuAndInvoke $s $target $menuItem
            Start-Sleep -Seconds 2
            Dismiss-StaleNoticeDialogs $s
            $after = Get-AllTreeLabelsWithScroll $s
            $added = @($after | Where-Object { $before -notcontains $_ })
            Write-JsonResponse @{ ok = $true; hmi = $hmi.Label; parentNode = $parentNode; menuItem = $menuItem; addedNodes = $added; visibleNodes = $after; mouseUsed = [bool]$script:UsedRealMouse; menuMethod = $script:LastMenuMethod }
        }

        "hmi_sync_plc_vars" {
            $s = Get-IfaSession
            if (-not $s) { throw "未检测到运行中的 iFA.exe。" }
            $hmi = Find-DeviceNode $s $req.hmiName $true
            if (-not $hmi) { throw "工程中未找到 HMI 设备节点。" }
            $hmiPat = [regex]::Escape($hmi.Label)
            Expand-ProjectTreeNode $s "^$hmiPat$" "^变量$" | Out-Null
            $varNode = Find-TreeNodeWithScroll $s { param($n) ($n.Label -eq "变量") }
            if (-not $varNode) { throw "未在 HMI 下找到 [变量] 节点。" }

            Open-ContextMenuAndInvoke $s $varNode "同步PLC变量"
            Start-Sleep -Seconds 2
            $dlg = Wait-ForDialog $s "同步|变量|提示|PLC" $null 5
            $dlgTexts = @()
            $dlgButtons = @()
            $clickedBtn = ""
            if ($dlg) {
                foreach ($t in $dlg.FindAll($UIA_TS::Descendants, (New-PropCond $UIA_AE::ControlTypeProperty $UIA_CT::Text))) {
                    if ($t.Current.Name) { $dlgTexts += $t.Current.Name }
                }
                $allBtns = $dlg.FindAll($UIA_TS::Descendants, (New-PropCond $UIA_AE::ControlTypeProperty $UIA_CT::Button))
                $confirmBtn = $null
                foreach ($b in $allBtns) {
                    $bn = $b.Current.Name
                    if ($bn) { $dlgButtons += $bn }
                    if (-not $confirmBtn -and $bn -match '^(同步|开始同步|确定|应用|是|OK)' -and $b.Current.IsEnabled) {
                        $confirmBtn = $b
                    }
                }
                if ($confirmBtn) {
                    $clickedBtn = $confirmBtn.Current.Name
                    $confirmBtn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
                    # Wait for sync to finish and dismiss any follow-up completion dialog
                    Start-Sleep -Seconds 3
                    for ($w = 0; $w -lt 8; $w++) {
                        $subDlg = Wait-ForDialog $s "同步|提示|完成|信息|PLC" $null 2
                        if (-not $subDlg) { break }
                        $subOk = $null
                        foreach ($b2 in $subDlg.FindAll($UIA_TS::Descendants, (New-PropCond $UIA_AE::ControlTypeProperty $UIA_CT::Button))) {
                            if ($b2.Current.Name -match '^(确定|关闭|是|OK)' -and $b2.Current.IsEnabled) {
                                $subOk = $b2
                                break
                            }
                        }
                        if ($subOk) {
                            $subOk.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
                            Start-Sleep -Seconds 1
                        } else {
                            # If original dialog stayed open with no confirm button, close it cleanly so it never blocks
                            $cls = $subDlg.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::NameProperty "取消"))
                            if ($cls -and $cls.Current.IsEnabled) {
                                $cls.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
                                Start-Sleep -Milliseconds 500
                            }
                            break
                        }
                    }
                } else {
                    # Close dialog cleanly if no matching confirm button found
                    $cls = $dlg.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::NameProperty "取消"))
                    if ($cls -and $cls.Current.IsEnabled) {
                        $cls.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
                        Start-Sleep -Milliseconds 500
                    }
                }
            }
            Dismiss-StaleNoticeDialogs $s
            $inspEl = $s.Root.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::AutomationIdProperty "DocumentGroupInspector"))
            $outRows = if ($inspEl) { Read-InspectorGrid $inspEl "输出TabId" "commonGrid" 25 } else { @() }
            Write-JsonResponse @{ ok = $true; hmi = $hmi.Label; clickedButton = $clickedBtn; dialogButtons = $dlgButtons; dialogTexts = $dlgTexts; outputLog = $outRows; mouseUsed = [bool]$script:UsedRealMouse; menuMethod = $script:LastMenuMethod }
        }

        "hmi_vars_export" {
            $s = Get-IfaSession
            if (-not $s) { throw "未检测到运行中的 iFA.exe。" }
            $hmi = Find-DeviceNode $s $req.hmiName $true
            if (-not $hmi) { throw "工程中未找到 HMI 设备节点。" }
            $outPath = [string]$req.exportPath
            if (-not $outPath) { throw "缺少 exportPath 参数。" }
            $outDir = Split-Path -Parent $outPath
            if ($outDir -and -not (Test-Path $outDir)) { New-Item -ItemType Directory -Path $outDir -Force | Out-Null }
            if (Test-Path $outPath) { Remove-Item $outPath -Force }

            $hmiPat = [regex]::Escape($hmi.Label)
            Expand-ProjectTreeNode $s "^$hmiPat$" "^变量$" | Out-Null
            $varNode = Find-TreeNodeWithScroll $s { param($n) ($n.Label -eq "变量") }
            if (-not $varNode) { throw "未在 HMI 下找到 [变量] 节点。" }

            Open-ContextMenuAndInvoke $s $varNode "导出变量表"
            # Handle either direct #32770 Save/Folder dialog (often titled "路径") or table-picker + #32770
            $saveDlg = Wait-ForDialog $s "路径|保存|另存为|导出|Save|选择" "#32770" 6
            if (-not $saveDlg) {
                $pickDlg = Wait-ForDialog $s "导出" $null 4
                if ($pickDlg) {
                    $okBtn = $pickDlg.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::NameProperty "确定"))
                    if ($okBtn -and $okBtn.Current.IsEnabled) { $okBtn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }
                    $saveDlg = Wait-ForDialog $s "路径|保存|另存为|导出|Save|选择" "#32770" 8
                }
            }
            if (-not $saveDlg) { throw "未弹出 HMI 导出变量表保存对话框。" }
            $dlgHwnd = [IntPtr]$saveDlg.Current.NativeWindowHandle
            $dlgTitle = $saveDlg.Current.Name
            $btnTxt = [IfaWin32]::GetWin32DialogConfirmText($dlgHwnd)
            $exportedFiles = @()
            if ($btnTxt -match '选择文件夹|确定|Select' -or $dlgTitle -eq "路径") {
                # Folder-picker mode: iFA exports one or more .xlsx files into the chosen directory
                $tmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("ifa_hmi_exp_" + [Guid]::NewGuid().ToString("N").Substring(0,8))
                New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null
                [IfaWin32]::FillAndConfirmWin32Dialog($dlgHwnd, $tmpDir) | Out-Null
                $cands = @()
                for ($k = 0; $k -lt 45; $k++) {
                    Start-Sleep -Milliseconds 500
                    $cands = @(Get-ChildItem -Path $tmpDir -Filter "*.xlsx" -File -ErrorAction SilentlyContinue | Where-Object { $_.Length -gt 0 })
                    if ($cands.Count -gt 0) {
                        Start-Sleep -Milliseconds 900
                        $cands = @(Get-ChildItem -Path $tmpDir -Filter "*.xlsx" -File -ErrorAction SilentlyContinue | Where-Object { $_.Length -gt 0 })
                        break
                    }
                }
                Dismiss-StaleNoticeDialogs $s
                if ($cands.Count -eq 0) {
                    # Maybe "路径" was actually a File Save dialog despite title! Check if dialog is still open
                    throw "HMI 导出变量表超时（路径模式未在 $tmpDir 中生成 .xlsx，confirmBtn='$btnTxt'）"
                }
                $exportedFiles = @()
                $destDir = Split-Path -Parent $outPath
                if (-not $destDir) { $destDir = [System.IO.Path]::GetTempPath() }
                $subOutDir = Join-Path $destDir ("hmi_tables_" + [Guid]::NewGuid().ToString("N").Substring(0,6))
                New-Item -ItemType Directory -Path $subOutDir -Force | Out-Null
                foreach ($cf in $cands) {
                    $dst = Join-Path $subOutDir $cf.Name
                    Copy-Item $cf.FullName $dst -Force
                    $exportedFiles += @{ tableName = [System.IO.Path]::GetFileNameWithoutExtension($cf.Name); path = $dst; bytes = $cf.Length }
                }
                # Copy largest table (most data) to $outPath for backward compatibility
                $chosen = $cands | Sort-Object Length -Descending | Select-Object -First 1
                Copy-Item $chosen.FullName $outPath -Force
                Remove-Item $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
            } else {
                [IfaWin32]::FillAndConfirmWin32Dialog($dlgHwnd, $outPath) | Out-Null
                $ok = Wait-FileStable $outPath 25
                Start-Sleep -Milliseconds 600
                Dismiss-StaleNoticeDialogs $s
                if (-not $ok) { throw "HMI 导出变量表超时：$outPath" }
            }
            $fi = Get-Item $outPath
            Write-JsonResponse @{ ok = $true; hmi = $hmi.Label; exportPath = $fi.FullName; bytes = $fi.Length; dialogTitle = $dlgTitle; dialogConfirmBtn = $btnTxt; exportedTables = $exportedFiles; mouseUsed = [bool]$script:UsedRealMouse; menuMethod = $script:LastMenuMethod }
        }

        "hmi_vars_import" {
            $s = Get-IfaSession
            if (-not $s) { throw "未检测到运行中的 iFA.exe。" }
            $hmi = Find-DeviceNode $s $req.hmiName $true
            if (-not $hmi) { throw "工程中未找到 HMI 设备节点。" }
            $impPath = [string]$req.importPath
            if (-not $impPath -or -not (Test-Path $impPath)) { throw "待导入 xlsx 文件不存在：$impPath" }

            $hmiPat = [regex]::Escape($hmi.Label)
            Expand-ProjectTreeNode $s "^$hmiPat$" "^变量$" | Out-Null
            $varNode = Find-TreeNodeWithScroll $s { param($n) ($n.Label -eq "变量") }
            if (-not $varNode) { throw "未在 HMI 下找到 [变量] 节点。" }

            Open-ContextMenuAndInvoke $s $varNode "导入变量表"
            $openDlg = Wait-ForDialog $s "路径|打开|选择|导入|Open" "#32770" 8
            if (-not $openDlg) { throw "未弹出 HMI 导入变量表文件选择对话框。" }
            [IfaWin32]::FillAndConfirmWin32Dialog([IntPtr]$openDlg.Current.NativeWindowHandle, $impPath) | Out-Null
            Start-Sleep -Seconds 2

            # Confirm any intermediate import confirmation dialog
            $dlgTexts = @()
            for ($k = 0; $k -lt 3; $k++) {
                $dlg = Wait-ForDialog $s "导入|提示|变量|覆盖|确认" $null 3
                if (-not $dlg) { break }
                foreach ($t in $dlg.FindAll($UIA_TS::Descendants, (New-PropCond $UIA_AE::ControlTypeProperty $UIA_CT::Text))) {
                    if ($t.Current.Name) { $dlgTexts += $t.Current.Name }
                }
                $ok = $dlg.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::NameProperty "确定"))
                if (-not $ok) { $ok = $dlg.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::NameProperty "是")) }
                if ($ok -and $ok.Current.IsEnabled) {
                    $ok.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
                    Start-Sleep -Seconds 1
                } else { break }
            }
            Dismiss-StaleNoticeDialogs $s
            $inspEl = $s.Root.FindFirst($UIA_TS::Descendants, (New-PropCond $UIA_AE::AutomationIdProperty "DocumentGroupInspector"))
            $outRows = if ($inspEl) { Read-InspectorGrid $inspEl "输出TabId" "commonGrid" 25 } else { @() }
            Write-JsonResponse @{ ok = $true; hmi = $hmi.Label; importPath = $impPath; dialogTexts = $dlgTexts; outputLog = $outRows; mouseUsed = [bool]$script:UsedRealMouse; menuMethod = $script:LastMenuMethod }
        }

        default {
            throw "未知 action: $action"
        }
    }
} catch {
    Write-JsonResponse @{
        ok    = $false
        error = $_.Exception.Message
        stack = $_.ScriptStackTrace
    }
    exit 1
}
