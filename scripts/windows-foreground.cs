using System;
using System.Runtime.InteropServices;
using System.Text;

// What the app in front is doing. Shared by the keyboard helpers.
public static class ForegroundApp {
    private const int GWL_STYLE = -16;
    private const int WS_CAPTION = 0x00C00000;
    private const uint MONITOR_DEFAULTTONEAREST = 2;

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    private struct MONITORINFO { public int Size; public RECT Monitor; public RECT Work; public uint Flags; }

    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window, out RECT rect);
    [DllImport("user32.dll")] private static extern bool IsZoomed(IntPtr window);
    [DllImport("user32.dll")] private static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder name, int capacity);
    [DllImport("user32.dll")] private static extern IntPtr MonitorFromWindow(IntPtr window, uint flags);
    [DllImport("user32.dll")] private static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFO info);
    [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);

    // The desktop and Task View cover the whole monitor but are not apps.
    private static readonly string[] ShellClasses = { "Progman", "WorkerW", "XamlExplorerHostIslandWindow", "MultitaskingViewFrame" };

    // Compare real pixels on monitors with different scaling. Missing before Windows 10 1607.
    public static void UseRealPixels() {
        try { SetThreadDpiAwarenessContext((IntPtr)(-4)); } catch (EntryPointNotFoundException) { }
    }

    public static bool IsFullscreen() {
        IntPtr window = GetForegroundWindow();
        RECT rect;
        if (window == IntPtr.Zero || !GetWindowRect(window, out rect)) return false;
        // With an auto-hidden taskbar, an ordinary maximized window covers the monitor too.
        if (IsZoomed(window) && (GetWindowLong(window, GWL_STYLE) & WS_CAPTION) == WS_CAPTION) return false;
        var name = new StringBuilder(256);
        GetClassName(window, name, name.Capacity);
        if (Array.IndexOf(ShellClasses, name.ToString()) >= 0) return false;
        var info = new MONITORINFO();
        info.Size = Marshal.SizeOf(typeof(MONITORINFO));
        if (!GetMonitorInfo(MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST), ref info)) return false;
        RECT screen = info.Monitor;
        return rect.Left <= screen.Left && rect.Top <= screen.Top && rect.Right >= screen.Right && rect.Bottom >= screen.Bottom;
    }
}
