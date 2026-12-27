using System;
using System.Runtime.InteropServices;
using System.Threading;

public static class WinKeyLock {
    private const int WH_KEYBOARD_LL = 13;
    private const int WM_KEYDOWN = 0x0100;
    private const int WM_SYSKEYDOWN = 0x0104;
    private const uint WM_REFRESH_HOOK = 0x8001; // WM_APP + 1
    private const int VK_LWIN = 0x5B;
    private const int VK_RWIN = 0x5C;
    private const int KBD_TIME_OFFSET = 12; // KBDLLHOOKSTRUCT.time
    private const int POLL_MS = 500;
    // Windows silently drops a hook that answers too slowly and gives no way to notice, so renew it.
    private const int HOOK_REFRESH_MS = 30000;
    // Longer than the slowest key-repeat delay: a later key-down must be a new press.
    private const int MAX_REPEAT_GAP_MS = 1500;

    private delegate IntPtr HookProc(int code, IntPtr message, IntPtr data);

    [StructLayout(LayoutKind.Sequential)]
    private struct MSG { public IntPtr Window; public uint Message; public IntPtr WParam; public IntPtr LParam; public uint Time; public int X; public int Y; }

    [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr SetWindowsHookEx(int id, HookProc proc, IntPtr module, uint thread);
    [DllImport("user32.dll")] private static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("user32.dll")] private static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr message, IntPtr data);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr GetModuleHandle(string name);
    [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] private static extern int GetMessage(out MSG message, IntPtr window, uint min, uint max);
    [DllImport("user32.dll")] private static extern bool PostThreadMessage(uint thread, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int key);

    private class KeyState { public bool Down; public bool Swallowed; public int LastEvent; }
    private static readonly KeyState left = new KeyState();
    private static readonly KeyState right = new KeyState();

    private static readonly HookProc callback = OnKey; // Held here so it is never garbage collected.
    private static readonly AutoResetEvent configChanged = new AutoResetEvent(false);
    private static IntPtr hook;
    private static uint hookThreadId;
    private static volatile bool blockLeft, blockRight, onlyFullscreen;

    public static void Start() {
        var ready = new ManualResetEvent(false);
        int error = 0;
        var hookThread = new Thread(() => {
            ForegroundApp.UseRealPixels();
            hookThreadId = GetCurrentThreadId();
            error = InstallHook();
            NoteHeldKey(left, VK_LWIN);
            NoteHeldKey(right, VK_RWIN);
            ready.Set();
            MSG message;
            while (GetMessage(out message, IntPtr.Zero, 0, 0) > 0) {
                if (message.Message != WM_REFRESH_HOOK) continue;
                int refreshError = InstallHook();
                if (refreshError != 0) FailRefresh(refreshError);
            }
        });
        hookThread.IsBackground = true;
        hookThread.Priority = ThreadPriority.Highest;
        hookThread.Start();
        ready.WaitOne();
        if (error != 0) throw new Exception("Windows refused the keyboard hook (error " + error + ").");
    }

    // The first call also starts blocking; until then every key passes through.
    public static void Configure(string keys, string when) {
        onlyFullscreen = when == "fullscreen"; // First, so a key is never blocked under the old rule.
        blockLeft = keys != "right";
        blockRight = keys != "left";
        if (watcher == null) {
            watcher = new Thread(Watch);
            watcher.IsBackground = true;
            watcher.Start();
        }
        configChanged.Set();
    }
    private static Thread watcher;

    // Install the new hook before removing the old one, so no key press slips between them.
    private static int InstallHook() {
        IntPtr next = SetWindowsHookEx(WH_KEYBOARD_LL, callback, GetModuleHandle(null), 0);
        if (next == IntPtr.Zero) return Math.Max(1, Marshal.GetLastWin32Error());
        if (hook != IntPtr.Zero) UnhookWindowsHookEx(hook);
        hook = next;
        return 0;
    }

    // The old hook may be gone already, so do not go on claiming to block. DeskKit starts a new helper.
    private static void FailRefresh(int error) {
        Console.WriteLine("{\"type\":\"error\",\"message\":\"Windows refused to renew the keyboard hook (error " + error + ").\"}");
        Environment.Exit(1);
    }

    // Windows already saw this press, so it must also see the release.
    private static void NoteHeldKey(KeyState key, int code) {
        key.Down = (GetAsyncKeyState(code) & 0x8000) != 0;
        key.LastEvent = Environment.TickCount;
    }

    private static IntPtr OnKey(int code, IntPtr message, IntPtr data) {
        if (code >= 0) {
            int key = Marshal.ReadInt32(data);
            if (key == VK_LWIN || key == VK_RWIN) {
                bool isDown = (int)message == WM_KEYDOWN || (int)message == WM_SYSKEYDOWN;
                bool isLeft = key == VK_LWIN;
                bool chosen = isLeft ? blockLeft : blockRight;
                if (ShouldSwallow(isLeft ? left : right, isDown, Marshal.ReadInt32(data, KBD_TIME_OFFSET), chosen)) return (IntPtr)1;
            }
        }
        return CallNextHookEx(hook, code, message, data);
    }

    // Decide once per press. Repeats and the release follow that decision even if blocking changes meanwhile,
    // because hiding only the release would leave the Windows key stuck down.
    private static bool ShouldSwallow(KeyState key, bool isDown, int time, bool chosen) {
        bool isRepeat = key.Down && unchecked(time - key.LastEvent) <= MAX_REPEAT_GAP_MS;
        if (isDown && !isRepeat) key.Swallowed = chosen && IsLockActive();
        bool swallow = key.Swallowed;
        key.LastEvent = time;
        key.Down = isDown;
        if (!isDown) key.Swallowed = false;
        return swallow;
    }

    // Checked at the moment of each press, so switching apps takes effect at once.
    private static bool IsLockActive() {
        return !onlyFullscreen || ForegroundApp.IsFullscreen();
    }

    // Reports the state for display and keeps the hook fresh. It does not decide which presses are blocked.
    private static void Watch() {
        ForegroundApp.UseRealPixels();
        bool blocking = false;
        string reported = null;
        int lastRefresh = Environment.TickCount;
        while (true) {
            configChanged.WaitOne(POLL_MS);
            bool next = IsLockActive();
            bool starting = next && !blocking;
            if (starting || unchecked(Environment.TickCount - lastRefresh) >= HOOK_REFRESH_MS) {
                PostThreadMessage(hookThreadId, WM_REFRESH_HOOK, IntPtr.Zero, IntPtr.Zero);
                lastRefresh = Environment.TickCount;
            }
            blocking = next;
            string state = next ? "blocking" : "armed";
            if (state != reported) Console.WriteLine("{\"type\":\"state\",\"state\":\"" + state + "\"}");
            reported = state;
        }
    }
}
