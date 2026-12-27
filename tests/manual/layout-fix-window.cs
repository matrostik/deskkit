using System;
using System.Collections.Generic;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

// Types into its own window with the layout fix running, and compares the text. See layout-fix-window.ps1.
public class LayoutFixWindow : Form {
    [StructLayout(LayoutKind.Sequential)] private struct KEY { public ushort Vk, Scan; public uint Flags, Time; public IntPtr Extra; public long Padding; }
    [StructLayout(LayoutKind.Sequential)] private struct INPUT { public uint Type; public KEY Key; }
    [DllImport("user32.dll")] private static extern uint SendInput(uint count, INPUT[] inputs, int size);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern IntPtr GetKeyboardLayout(uint thread);
    [DllImport("user32.dll")] private static extern int GetKeyboardLayoutList(int count, IntPtr[] layouts);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr window, uint message, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, IntPtr process);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);

    private const string Keys = "qwertyuiop[]asdfghjkl;'zxcvbnm,./";
    private static readonly int[] Scans = { 0x10,0x11,0x12,0x13,0x14,0x15,0x16,0x17,0x18,0x19,0x1A,0x1B,0x1E,0x1F,0x20,0x21,0x22,0x23,0x24,0x25,0x26,0x27,0x28,0x2C,0x2D,0x2E,0x2F,0x30,0x31,0x32,0x33,0x34,0x35 };
    private readonly TextBox box = new TextBox { Multiline = true, Dock = DockStyle.Fill, Font = new Font("Segoe UI", 14) };
    private IntPtr boxHandle;
    private uint uiThread;
    private string startAt = ""; // Skip the cases before this one.
    public readonly List<string> Results = new List<string>();

    public LayoutFixWindow() {
        Text = "DeskKit layout fix test";
        TopMost = true;
        StartPosition = FormStartPosition.CenterScreen;
        Size = new Size(500, 160);
        Controls.Add(box);
        // A multiline TextBox does not do this by itself.
        box.KeyDown += (sender, e) => { if (e.Control && e.KeyCode == System.Windows.Forms.Keys.A) box.SelectAll(); };
    }

    private static void Raw(int scan, bool up, bool extended) {
        var input = new INPUT { Type = 1, Key = new KEY { Scan = (ushort)scan, Flags = 8u | (up ? 2u : 0) | (extended ? 1u : 0) } };
        SendInput(1, new[] { input }, Marshal.SizeOf(typeof(INPUT)));
    }

    private static string AppInFront() {
        uint process;
        GetWindowThreadProcessId(GetForegroundWindow(), out process);
        try { return System.Diagnostics.Process.GetProcessById((int)process).ProcessName; } catch (ArgumentException) { return "an unknown app"; }
    }

    private bool InFront() { return GetForegroundWindow() == (IntPtr)Invoke(new Func<IntPtr>(() => Handle)); }

    // `{H}` is the hotkey (Ctrl+Alt+Space), `<` is Backspace, `^` is Ctrl+A, `|` is a pause. Capitals hold Shift.
    private void Type(string keys, int delay) {
        for (int i = 0; i < keys.Length; i++) {
            if (!InFront()) throw new Exception("the test window lost focus to " + AppInFront());
            char c = keys[i];
            if (c == '|') { Thread.Sleep(400); continue; }
            if (c == '^') {
                Raw(0x1D, false, false); Raw(0x1E, false, false); Raw(0x1E, true, false); Raw(0x1D, true, false);
                continue;
            }
            if (c == '{') {
                Raw(0x1D, false, false); Raw(0x38, false, false); Raw(0x39, false, false); Raw(0x39, true, false); Raw(0x38, true, false); Raw(0x1D, true, false);
                i += 2; Thread.Sleep(400); continue;
            }
            char lower = char.ToLowerInvariant(c);
            int scan = c == ' ' ? 0x39 : c == '<' ? 0x0E : Scans[Keys.IndexOf(lower)];
            if (c != lower) Raw(0x2A, false, false);
            Raw(scan, false, false); Raw(scan, true, false);
            if (c != lower) Raw(0x2A, true, false);
            if (delay > 0) Thread.Sleep(delay);
        }
    }

    private string Language() { return ((long)GetKeyboardLayout(uiThread) & 0xFFFF).ToString("x4"); }

    private void Case(string name, long layout, string keys, int delay, string expected, string language) {
        if (name == startAt) startAt = "";
        if (startAt != "" && name != "warm-up") return;
        PostMessage(boxHandle, 0x50, IntPtr.Zero, (IntPtr)layout);
        Invoke(new Action(() => { box.Clear(); }));
        Raw(0x01, false, false); Raw(0x01, true, false); // Esc starts over
        Thread.Sleep(250);
        Type(keys, delay);
        Thread.Sleep(400);
        string text = (string)Invoke(new Func<string>(() => box.Text));
        bool ok = text == expected && Language() == language;
        Results.Add((ok ? "ok    " : "FAIL  ") + name + (ok ? "" : ": got '" + text + "' in " + Language() + ", expected '" + expected + "' in " + language));
    }

    private void RunCases() {
        const long En = 0x04090409, He = 0x040D040D;
        long uk = 0;
        var layouts = new IntPtr[32];
        int count = GetKeyboardLayoutList(32, layouts);
        for (int i = 0; i < count; i++) if (((long)layouts[i] & 0xFFFF) == 0x0422) uk = (long)layouts[i];
        IntPtr original = GetKeyboardLayout(uiThread);
        try {
            Case("warm-up", En, "hello ", 40, "hello ", "0409");
            Case("English to Ukrainian", En, "ghbdsn ", 40, "привіт ", "0422");
            Case("English to Hebrew", En, "akuo ", 40, "שלום ", "040d");
            Case("Hebrew to English", He, "hello ", 40, "hello ", "0409");
            Case("Hebrew to Ukrainian", He, "ghbdsn ", 40, "привіт ", "0422");
            Case("Ukrainian to English", uk, "keyboard ", 40, "keyboard ", "0409");
            Case("Ukrainian to Hebrew", uk, "akuo ", 40, "שלום ", "040d");
            Case("capital letter", uk, "Hello ", 40, "Hello ", "0409");
            Case("correct text is kept", En, "hello world ", 40, "hello world ", "0409");
            Case("short words before it", He, "we need ", 40, "we need ", "0409");
            Case("typing on, 40 ms per key", He, "hello world again ", 40, "hello world again ", "0409");
            Case("typing on, 15 ms per key", He, "hello world again ", 15, "hello world again ", "0409");
            Case("typing on with capitals, no delay", He, "hello World Again ", 0, "hello World Again ", "0409");
            Case("select all during a fix", He, "hello ^keyboard ", 0, "keyboard ", "0409");
            Case("backspace inside the word", En, "ghbx<dsn ", 40, "привіт ", "0422");
            Case("cleared with Backspace first", En, "jr<<<<<<ghbdsn ", 40, "привіт ", "0422");
            Case("cleared with Ctrl+A and Backspace first", En, "jr ^<ghbdsn ", 40, "привіт ", "0422");
            Case("undo", En, "ghbdsn |{H}", 40, "ghbdsn ", "0409");
            Case("undone word is not fixed again", En, "ghbdsn ", 40, "ghbdsn ", "0409");
            Case("hotkey converts and cycles back", En, "src|{H}{H}{H}", 40, "src", "0409");
        } catch (Exception error) {
            Results.Add("STOP  " + (error.InnerException ?? error).Message);
        } finally {
            PostMessage(boxHandle, 0x50, IntPtr.Zero, original);
            Thread.Sleep(300);
            BeginInvoke(new Action(Close));
        }
    }

    protected override void OnShown(EventArgs e) {
        base.OnShown(e);
        boxHandle = box.Handle;
        uiThread = GetWindowThreadProcessId(Handle, IntPtr.Zero);
        // A tap of Alt lets a background process take the focus.
        Raw(0x38, false, false); SetForegroundWindow(Handle); Raw(0x38, true, false);
        Activate();
        box.Focus();
        new Thread(RunCases) { IsBackground = true }.Start();
    }

    public static string[] RunTests(string startAt) {
        LayoutFix.AcceptInjectedKeys = true;
        LayoutFix.Configure(true, true, "ctrl-alt-space", new string[0], new string[0]);
        var form = new LayoutFixWindow { startAt = startAt };
        Application.Run(form);
        return form.Results.ToArray();
    }
}
