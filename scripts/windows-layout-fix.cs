using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Forms;

// Fixes text typed in the wrong keyboard layout. Four threads:
// - Hook: sees every key before the app does, so it must answer at once. It only records keys and reads the verdict.
//   It never asks another program or loads a dictionary.
// - Checker: decides, after each key, what Space should do. It may be slow, because other programs answer it.
// - Fixer: replaces the text and switches the layout, while the hook holds back whatever is typed meanwhile.
// - Mouse and focus: notices clicks, which may move the caret, and changes of focus.
// Typed keys stay in this process's memory and are never written anywhere.
public static class LayoutFix {
    private const int WH_KEYBOARD_LL = 13;
    private const int WM_KEYDOWN = 0x0100, WM_SYSKEYDOWN = 0x0104;
    private const uint WM_INPUTLANGCHANGEREQUEST = 0x0050;
    private const uint WM_REFRESH_HOOK = 0x8001; // WM_APP + 1
    private const int LLKHF_EXTENDED = 0x01, LLKHF_INJECTED = 0x10;
    private const uint INPUT_KEYBOARD = 1;
    private const uint KEYEVENTF_EXTENDEDKEY = 1, KEYEVENTF_KEYUP = 2, KEYEVENTF_UNICODE = 4, KEYEVENTF_SCANCODE = 8;
    private const int VK_BACK = 0x08, VK_SHIFT = 0x10, VK_CONTROL = 0x11, VK_MENU = 0x12, VK_PAUSE = 0x13, VK_CAPITAL = 0x14, VK_SPACE = 0x20;
    private const int VK_LWIN = 0x5B, VK_RWIN = 0x5C, VK_NUMPAD0 = 0x60, VK_DIVIDE = 0x6F, VK_NUMLOCK = 0x90;
    private const int VK_LSHIFT = 0xA0, VK_LCONTROL = 0xA2, VK_RCONTROL = 0xA3, VK_LMENU = 0xA4, VK_RMENU = 0xA5;
    private const ushort VK_UNASSIGNED = 0xE8;
    private const int GWL_STYLE = -16, ES_PASSWORD = 0x20;
    private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

    private static readonly IntPtr OwnInput = (IntPtr)0x444B4C46; // Marks the keys this helper sends.
    private const int POLL_MS = 500;
    private const int HOOK_REFRESH_MS = 30000; // Windows silently drops a hook that once answered too slowly.
    private const int LAYOUT_SWITCH_TIMEOUT_MS = 200;
    private const int LAYOUT_SWITCH_POLL_MS = 5;
    private const int CHECK_TIMEOUT_MS = 100; // How long Space may wait for an unfinished check.

    private delegate IntPtr HookProc(int code, IntPtr message, IntPtr data);

    [StructLayout(LayoutKind.Sequential)]
    private struct KBDLLHOOKSTRUCT { public int Key, ScanCode, Flags, Time; public IntPtr ExtraInfo; }
    [StructLayout(LayoutKind.Sequential)]
    private struct KEYBDINPUT { public ushort Key, Scan; public uint Flags, Time; public IntPtr ExtraInfo; }
    [StructLayout(LayoutKind.Sequential)]
    private struct MOUSEINPUT { public int X, Y; public uint Data, Flags, Time; public IntPtr ExtraInfo; }
    [StructLayout(LayoutKind.Explicit)]
    private struct INPUTUNION { [FieldOffset(0)] public KEYBDINPUT Keyboard; [FieldOffset(0)] public MOUSEINPUT Mouse; } // Mouse sets the size.
    [StructLayout(LayoutKind.Sequential)]
    private struct INPUT { public uint Type; public INPUTUNION Data; }
    [StructLayout(LayoutKind.Sequential)]
    private struct GUITHREADINFO { public int Size, Flags; public IntPtr Active, Focus, Capture, MenuOwner, MoveSize, Caret; public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    private struct MSG { public IntPtr Window; public uint Message; public IntPtr WParam, LParam; public uint Time; public int X, Y; }

    [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr SetWindowsHookEx(int id, HookProc proc, IntPtr module, uint thread);
    [DllImport("user32.dll")] private static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("user32.dll")] private static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr message, IntPtr data);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr GetModuleHandle(string name);
    [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] private static extern int GetMessage(out MSG message, IntPtr window, uint min, uint max);
    [DllImport("user32.dll")] private static extern bool PostThreadMessage(uint thread, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] private static extern short GetKeyState(int key);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool GetGUIThreadInfo(uint thread, ref GUITHREADINFO info);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] private static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder name, int capacity);
    [DllImport("user32.dll")] private static extern IntPtr GetKeyboardLayout(uint thread);
    [DllImport("user32.dll", SetLastError = true)] private static extern uint SendInput(uint count, INPUT[] inputs, int size);
    [DllImport("kernel32.dll")] private static extern IntPtr OpenProcess(uint access, bool inherit, uint process);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder name, ref int size);

    private class Settings {
        public bool Automatic, PauseFullscreen, HotkeyIsPause;
        public HashSet<string> ExcludedLanguages, PausedApps;
    }

    // Where typing goes. A different place means the recorded keys no longer describe the text before the caret.
    private struct Place : IEquatable<Place> {
        public IntPtr Focus, Layout;
        public uint Thread;
        public bool Equals(Place other) { return Focus == other.Focus && Layout == other.Layout; }
    }

    private class HeldEvent { public KBDLLHOOKSTRUCT Data; public bool IsDown; public Modifiers Modifiers; }
    // Exactly one of ByHotkey, IsUndo and neither (automatic). Word is what the hotkey converts.
    private class Job { public LayoutFixPlan Plan; public TypedWord Word; public bool ByHotkey, IsUndo, EndsWithSpace; public HeldEvent ReleaseFirst; public Place Place; public int Session; }
    private class LastFix { public LayoutFixPlan Plan; }

    // Only for the test harness, which can only type with injected keys.
    public static bool AcceptInjectedKeys;
    // Only for tests/manual/layout-fix-trace.ps1: print why each word was or was not fixed, but never the word.
    public static bool Trace;

    private static volatile Settings settings;
    private static volatile bool isPaused;
    private static readonly HookProc callback = OnKey; // Held here so it is never garbage collected.
    private static readonly AutoResetEvent typed = new AutoResetEvent(false);
    private static readonly BlockingJobs jobs = new BlockingJobs();
    private static IntPtr hook;
    private static uint hookThreadId;

    // Everything below is guarded by `gate`, which no thread may hold while waiting for another program.
    private static readonly object gate = new object();
    private static readonly TypingBuffer typing = new TypingBuffer();
    private static Place place;
    private static int version;      // Changes with every recorded key.
    private static int session;      // Changes when recording starts over.
    private static int checkedVersion = -1;
    private static LayoutFixPlan verdict; // What Space should do, if checkedVersion == version.
    private static string verdictReason;
    private static int unansweredVersion = -1; // The app could not say whether this version is in a password field.
    private static int trustedSession = -1; // The last session known not to be in a password field.
    private static int focusChanges;
    private static LastFix lastFix;  // Set until the next key press, so the hotkey can undo it.
    private static bool hotkeyPending;
    private static bool holding;
    private static readonly Queue<HeldEvent> held = new Queue<HeldEvent>();
    private static ModifierTracker heldModifiers; // While holding
    private static readonly UndoneWords undoneWords = new UndoneWords();

    private class BlockingJobs {
        private readonly Queue<Action> queue = new Queue<Action>();
        public void Add(Action job) { lock (queue) { queue.Enqueue(job); Monitor.Pulse(queue); } }
        public Action Take() { lock (queue) { while (queue.Count == 0) Monitor.Wait(queue); return queue.Dequeue(); } }
    }

    // ---- Start and settings ----

    public static void Configure(bool automatic, bool pauseFullscreen, string hotkey, string[] excludedLanguages, string[] pausedApps) {
        settings = new Settings {
            Automatic = automatic,
            PauseFullscreen = pauseFullscreen,
            HotkeyIsPause = hotkey == "pause",
            ExcludedLanguages = new HashSet<string>(excludedLanguages, StringComparer.OrdinalIgnoreCase),
            PausedApps = new HashSet<string>(pausedApps, StringComparer.OrdinalIgnoreCase)
        };
        lock (gate) version++; // Any verdict was made under the old settings.
        if (hookThreadId == 0) Start();
        typed.Set();
    }

    private static void Start() {
        var ready = new ManualResetEvent(false);
        int error = 0;
        StartThread(ThreadPriority.Highest, () => {
            ForegroundApp.UseRealPixels();
            hookThreadId = GetCurrentThreadId();
            error = InstallHook();
            ready.Set();
            MSG message;
            while (GetMessage(out message, IntPtr.Zero, 0, 0) > 0) {
                if (message.Message != WM_REFRESH_HOOK) continue;
                int refreshError = InstallHook();
                if (refreshError != 0) Fail("Windows refused to renew the keyboard hook (error " + refreshError + ").");
            }
        });
        ready.WaitOne();
        if (error != 0) throw new Exception("Windows refused the keyboard hook (error " + error + ").");
        StartThread(ThreadPriority.AboveNormal, () => { while (true) jobs.Take()(); });
        StartThread(ThreadPriority.Normal, Check);
        StartThread(ThreadPriority.Normal, () => {
            FocusChanges.Listen(ForgetField);
            MouseClicks.Watch(() => { lock (gate) StartOver(); });
        });
    }

    // The focus may have moved to a password field inside the same window, so ask again before using the text.
    private static void ForgetField() {
        lock (gate) {
            focusChanges++;
            trustedSession = checkedVersion = unansweredVersion = -1;
        }
        typed.Set();
    }

    private static void StartThread(ThreadPriority priority, Action action) {
        var thread = new Thread(() => {
            try { action(); } catch (Exception error) { Fail(error.GetType().Name + " in the layout fix helper."); }
        });
        thread.IsBackground = true;
        thread.Priority = priority;
        thread.Start();
    }

    // DeskKit starts a new helper. The process takes the hook with it, so no key can stay held back.
    private static void Fail(string message) {
        WriteLine("{\"type\":\"error\",\"message\":" + Json(message) + "}");
        Environment.Exit(1);
    }

    // Install the new hook before removing the old one, so no key press slips between them.
    private static int InstallHook() {
        IntPtr next = SetWindowsHookEx(WH_KEYBOARD_LL, callback, GetModuleHandle(null), 0);
        if (next == IntPtr.Zero) return Math.Max(1, Marshal.GetLastWin32Error());
        if (hook != IntPtr.Zero) UnhookWindowsHookEx(hook);
        hook = next;
        return 0;
    }

    // ---- Hook thread ----

    private static IntPtr OnKey(int code, IntPtr message, IntPtr data) {
        if (code >= 0) {
            var info = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(data, typeof(KBDLLHOOKSTRUCT));
            if (info.ExtraInfo != OwnInput) {
                bool isDown = (int)message == WM_KEYDOWN || (int)message == WM_SYSKEYDOWN;
                lock (gate) if (HandleKey(info, isDown)) return (IntPtr)1;
            }
        }
        return CallNextHookEx(hook, code, message, data);
    }

    // Returns true to keep the key from the app.
    private static bool HandleKey(KBDLLHOOKSTRUCT info, bool isDown) {
        bool isForeign = (info.Flags & LLKHF_INJECTED) != 0 && !AcceptInjectedKeys;
        if (isForeign) {
            // Another program typed this, so the text before the caret is unknown.
            if (isDown) {
                StartOver();
                WriteTrace("keys sent by another program");
            }
            return false;
        }
        var keyEvent = new HeldEvent { Data = info, IsDown = isDown };
        if (holding) {
            heldModifiers.Handle(info.Key, isDown);
            keyEvent.Modifiers = heldModifiers.Now;
            held.Enqueue(keyEvent);
            return true;
        }
        if (!isDown) return hotkeyPending && IsLastHotkeyModifier(info.Key) && StartHotkeyJob(keyEvent);
        if (IsModifier(info.Key)) return false;
        if (IsHotkey(info.Key)) {
            if (hotkeyPending) return true; // A repeat
            if (CanUseHotkey()) return PressHotkey();
        }
        hotkeyPending = false;

        Place now = CurrentPlace();
        if (!now.Equals(place)) StartOver();
        place = now;
        Modifiers modifiers = TrackModifiers().Now;
        if (info.Key == VK_SPACE && !modifiers.Control && !modifiers.Alt && !modifiers.Win) {
            if (StartAutomaticJob()) return true;
            WriteTrace(DescribeWord());
        }
        Record(info, modifiers);
        typed.Set();
        return false;
    }

    private static ModifierTracker TrackModifiers() {
        return new ModifierTracker(ModifierTracker.Keys.Where(IsDown), (GetKeyState(VK_CAPITAL) & 1) != 0);
    }

    // Asked at the moment of each press, because the app may have just entered full screen.
    private static bool IsOffInFullscreen() { return settings.PauseFullscreen && ForegroundApp.IsFullscreen(); }

    private static bool IsDown(int key) { return (GetAsyncKeyState(key) & 0x8000) != 0; }
    private static bool IsWinDown() { return IsDown(VK_LWIN) || IsDown(VK_RWIN); }

    private static bool IsModifier(int key) {
        return (key >= VK_LSHIFT && key <= VK_RMENU) || (key >= VK_SHIFT && key <= VK_MENU) || key == VK_LWIN || key == VK_RWIN || key == VK_CAPITAL || key == VK_NUMLOCK;
    }

    // Keep `typing` and the rest in step with one key press that reaches the app.
    private static void Record(KBDLLHOOKSTRUCT info, Modifiers modifiers) {
        version++;
        lastFix = null;
        if (modifiers.Control && modifiers.Alt) {
            typing.AddUnknown(); // AltGr may type a character.
        } else if (modifiers.Control || modifiers.Alt || modifiers.Win) {
            StartOver();
        } else if (info.Key == VK_SPACE) {
            typing.Space();
        } else if (info.Key == VK_BACK) {
            typing.Erase();
        } else if (info.Key >= VK_NUMPAD0 && info.Key <= VK_DIVIDE) {
            typing.AddUnknown();
        } else if (IsCharacterKey(info)) {
            typing.AddKey(new TypedKey(info.ScanCode, modifiers.Shift, modifiers.Caps));
        } else {
            StartOver(); // Enter, Tab, arrows and so on
        }
    }

    // The scan codes of the keys that type characters on every ordinary keyboard.
    private static bool IsCharacterKey(KBDLLHOOKSTRUCT info) {
        int scan = info.ScanCode;
        return (info.Flags & LLKHF_EXTENDED) == 0 &&
            ((scan >= 0x02 && scan <= 0x0D) || (scan >= 0x10 && scan <= 0x1B) || (scan >= 0x1E && scan <= 0x29) || (scan >= 0x2B && scan <= 0x35) || scan == 0x56);
    }

    private static void StartOver() {
        typing.StartOver();
        lastFix = null;
        hotkeyPending = false;
        version++;
        session++;
        Monitor.PulseAll(gate); // A fix waiting for this text's check can stop.
    }

    // Why Space will or will not fix the word before it.
    private static string DescribeWord() {
        if (isPaused) return "paused";
        if (typing.Current.Unknown) return "unknown text";
        if (typing.Current.Keys.Count == 0) return "no word before the space";
        if (trustedSession != session) return "field not checked";
        return checkedVersion == version ? verdictReason : "check not finished";
    }

    private static bool IsChecked() {
        return (checkedVersion == version && trustedSession == session) || unansweredVersion == version;
    }

    // Printed by another thread, because the hook must not wait for the console.
    private static void WriteTrace(string reason) {
        if (Trace) jobs.Add(() => WriteLine(DateTime.Now.ToString("HH:mm:ss ") + reason));
    }

    // Returns whether the job takes over the Space: to fix the word, or to wait for a check that is almost done.
    private static bool StartAutomaticJob() {
        if (!settings.Automatic || isPaused || typing.Current.Unknown || typing.Current.Keys.Count < LayoutDecider.MinLetters) return false;
        if (IsChecked() && (verdict == null || unansweredVersion == version)) return false;
        if (IsOffInFullscreen()) return false;
        Hold(new Job { EndsWithSpace = true, Place = place });
        return true;
    }

    // ---- Hotkey (hook thread) ----

    private static bool IsHotkey(int key) {
        Settings now = settings;
        if (IsWinDown() || IsDown(VK_SHIFT)) return false;
        bool control = IsDown(VK_CONTROL), alt = IsDown(VK_MENU);
        return now.HotkeyIsPause ? key == VK_PAUSE && !control && !alt : key == VK_SPACE && control && alt;
    }

    // When there is nothing to undo or convert, the key belongs to the app.
    private static bool CanUseHotkey() {
        return trustedSession == session && (lastFix != null || WordToConvert() != null) && CurrentPlace().Equals(place) && !IsOffInFullscreen();
    }

    private static TypedWord WordToConvert() {
        if (typing.Current.Unknown) return null;
        return typing.Current.Keys.Count > 0 ? typing.Current : typing.LastFinished;
    }

    private static bool PressHotkey() {
        if (settings.HotkeyIsPause) return StartHotkeyJob(null);
        // Wait until Ctrl and Alt are up, or the app would see Ctrl+Alt+Backspace. Meanwhile an unassigned
        // key stops the Alt release from opening the app's menu.
        hotkeyPending = true;
        jobs.Add(() => Send(new[] { KeyInput(VK_UNASSIGNED, 0, 0), KeyInput(VK_UNASSIGNED, 0, KEYEVENTF_KEYUP) }));
        return true;
    }

    private static bool IsLastHotkeyModifier(int releasedKey) {
        foreach (int key in new[] { VK_LCONTROL, VK_RCONTROL, VK_LMENU, VK_RMENU }) {
            if (key != releasedKey && IsDown(key)) return false;
        }
        return releasedKey >= VK_LCONTROL && releasedKey <= VK_RMENU;
    }

    // Returns whether the release was taken over by the job.
    private static bool StartHotkeyJob(HeldEvent release) {
        hotkeyPending = false;
        if (!CanUseHotkey()) return false;
        Job job = lastFix != null ? UndoJob() : new Job { ByHotkey = true, Word = WordToConvert().Copy(), EndsWithSpace = typing.Current.Keys.Count == 0 };
        job.ReleaseFirst = release;
        job.Place = place;
        Hold(job);
        return true;
    }

    private static Job UndoJob() {
        LayoutFixPlan done = lastFix.Plan;
        var undo = new LayoutFixPlan { From = done.To, To = done.From, OldText = done.NewText, NewText = done.OldText, Word = done.Word, WordCount = done.WordCount };
        return new Job { Plan = undo, IsUndo = true, EndsWithSpace = true };
    }

    // ---- Fixer thread ----

    private static void Hold(Job job) {
        holding = true;
        heldModifiers = TrackModifiers();
        if (job.ReleaseFirst != null) heldModifiers.Handle(job.ReleaseFirst.Data.Key, false);
        job.Session = session;
        jobs.Add(() => Run(job));
    }

    private static void Run(Job job) {
        try {
            if (job.ReleaseFirst != null) Send(new[] { Replay(job.ReleaseFirst) });
            LayoutFixPlan plan = MakePlan(job);
            if (plan != null && IsTextInPlace(job)) {
                job.Plan = plan;
                ReplaceText(job);
                bool switched = SwitchLayout(job.Place, ((InstalledLayout)plan.To).Handle);
                lock (gate) Remember(job, switched);
            } else if (!job.ByHotkey && !job.IsUndo) {
                TypeSpace(job);
            }
        } finally {
            ReleaseHeldKeys();
        }
    }

    // Returns null to leave the text alone.
    private static LayoutFixPlan MakePlan(Job job) {
        if (job.IsUndo) return job.Plan;
        if (job.ByHotkey) return MakeConversion(job);
        var waited = Stopwatch.StartNew();
        lock (gate) {
            while (session == job.Session && !IsChecked()) {
                int left = CHECK_TIMEOUT_MS - (int)waited.ElapsedMilliseconds;
                if (left <= 0) break;
                Monitor.Wait(gate, left); // Lets go of `gate` meanwhile.
            }
            if (session != job.Session) return null;
            WriteTrace(DescribeWord());
            return checkedVersion == version && trustedSession == session ? verdict : null;
        }
    }

    private static LayoutFixPlan MakeConversion(Job job) {
        InstalledLayout[] layouts = Layouts.InUse(job.Place.Layout, settings.ExcludedLanguages);
        int from = Array.FindIndex(layouts, layout => layout.Handle == job.Place.Layout);
        return from < 0 || layouts.Length < 2 ? null : LayoutDecider.Convert(job.Word, layouts[from], layouts[(from + 1) % layouts.Length]);
    }

    // The last look before deleting anything: no click, focus change or password field since the key was pressed.
    private static bool IsTextInPlace(Job job) {
        if (!CurrentPlace().Equals(job.Place)) return false;
        lock (gate) return session == job.Session && trustedSession == session;
    }

    // Nothing to fix after all, so give the app the Space it is waiting for.
    private static void TypeSpace(Job job) {
        bool samePlace = CurrentPlace().Equals(job.Place);
        lock (gate) {
            if (!samePlace) {
                StartOver();
            } else {
                typing.Space();
                lastFix = null;
                version++;
            }
        }
        Send(SpaceInputs());
    }

    private static void ReplaceText(Job job) {
        var inputs = new List<INPUT>();
        // An automatic fix runs instead of the Space, so that is not on screen yet.
        bool spaceIsOnScreen = job.EndsWithSpace && (job.ByHotkey || job.IsUndo);
        int erase = job.Plan.OldText.Length + (spaceIsOnScreen ? 1 : 0);
        for (int i = 0; i < erase; i++) {
            inputs.Add(KeyInput(VK_BACK, 0x0E, 0));
            inputs.Add(KeyInput(VK_BACK, 0x0E, KEYEVENTF_KEYUP));
        }
        foreach (char c in job.Plan.NewText) {
            inputs.Add(KeyInput(0, c, KEYEVENTF_UNICODE));
            inputs.Add(KeyInput(0, c, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
        }
        if (job.EndsWithSpace) inputs.AddRange(SpaceInputs());
        Send(inputs.ToArray());
    }

    private static bool SwitchLayout(Place target, IntPtr layout) {
        PostMessage(target.Focus, WM_INPUTLANGCHANGEREQUEST, IntPtr.Zero, layout);
        var waited = Stopwatch.StartNew();
        while (GetKeyboardLayout(target.Thread) != layout) {
            if (waited.ElapsedMilliseconds >= LAYOUT_SWITCH_TIMEOUT_MS) return false;
            Thread.Sleep(LAYOUT_SWITCH_POLL_MS);
        }
        return true;
    }

    // After a fix the same keys describe the text again, now read through the new layout.
    private static void Remember(Job job, bool switched) {
        if (job.IsUndo) undoneWords.Add(job.Plan.Word);
        if (session != job.Session) return; // A click meanwhile: the caret may be elsewhere.
        if (!switched) {
            StartOver(); // The app kept its layout, so the keys no longer match the text.
            trustedSession = session; // Still the same field, so the fix can be undone.
        } else {
            place.Layout = ((InstalledLayout)job.Plan.To).Handle;
            if (job.ByHotkey) {
                // Words before the converted ones are still in the old layout.
                (job.EndsWithSpace ? typing.LastFinished : typing.Current).Forced = true;
                typing.KeepLastWords(job.EndsWithSpace ? 1 : 0);
            } else if (!job.IsUndo) {
                typing.Space();
                typing.KeepLastWords(job.Plan.WordCount);
            }
        }
        version++;
        lastFix = job.IsUndo || job.ByHotkey ? null : new LastFix { Plan = job.Plan };
    }

    private static void ReleaseHeldKeys() {
        while (true) {
            HeldEvent[] events;
            lock (gate) {
                if (held.Count == 0) {
                    holding = false;
                    typed.Set();
                    return;
                }
                events = held.ToArray();
                held.Clear();
                foreach (HeldEvent keyEvent in events) {
                    if (keyEvent.IsDown && !IsModifier(keyEvent.Data.Key)) Record(keyEvent.Data, keyEvent.Modifiers);
                }
            }
            Send(events.Select(Replay).ToArray());
        }
    }

    // By scan code, so the key types what it means in the new layout.
    private static INPUT Replay(HeldEvent keyEvent) {
        uint flags = KEYEVENTF_SCANCODE;
        if (!keyEvent.IsDown) flags |= KEYEVENTF_KEYUP;
        if ((keyEvent.Data.Flags & LLKHF_EXTENDED) != 0) flags |= KEYEVENTF_EXTENDEDKEY;
        return KeyInput(0, keyEvent.Data.ScanCode, flags);
    }

    private static INPUT[] SpaceInputs() {
        return new[] { KeyInput(VK_SPACE, 0x39, 0), KeyInput(VK_SPACE, 0x39, KEYEVENTF_KEYUP) };
    }

    private static INPUT KeyInput(int key, int scan, uint flags) {
        var input = new INPUT { Type = INPUT_KEYBOARD };
        input.Data.Keyboard = new KEYBDINPUT { Key = (ushort)key, Scan = (ushort)scan, Flags = flags, ExtraInfo = OwnInput };
        return input;
    }

    private static void Send(INPUT[] inputs) {
        SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
    }

    private static Place CurrentPlace() {
        var info = new GUITHREADINFO { Size = Marshal.SizeOf(typeof(GUITHREADINFO)) };
        IntPtr focus = GetGUIThreadInfo(0, ref info) && info.Focus != IntPtr.Zero ? info.Focus : GetForegroundWindow();
        uint process;
        uint thread = GetWindowThreadProcessId(focus, out process);
        return new Place { Focus = focus, Thread = thread, Layout = GetKeyboardLayout(thread) };
    }

    // ---- Checker thread ----

    private static void Check() {
        ForegroundApp.UseRealPixels();
        string reported = null;
        int lastRefresh = Environment.TickCount;
        while (true) {
            typed.WaitOne(POLL_MS);
            string app = AppName(CurrentPlace().Focus);
            Settings now = settings;
            bool isGame = now.PauseFullscreen && ForegroundApp.IsFullscreen();
            bool paused = isGame || now.PausedApps.Contains(app);
            isPaused = paused;
            // Leave full-screen apps entirely alone: no questions about their fields, and so no hotkey either.
            if (!isGame) CheckTyping(now, paused);

            string state = "{\"type\":\"state\",\"state\":\"" + (paused ? "paused" : "active") + "\",\"app\":" + Json(paused ? app : "") + ",\"languages\":" + Layouts.Describe() + "}";
            if (state != reported) WriteLine(state);
            reported = state;
            if (unchecked(Environment.TickCount - lastRefresh) < HOOK_REFRESH_MS) continue;
            PostThreadMessage(hookThreadId, WM_REFRESH_HOOK, IntPtr.Zero, IntPtr.Zero);
            lastRefresh = Environment.TickCount;
        }
    }

    private static void CheckTyping(Settings now, bool paused) {
        int checking, checkingSession, checkingFocus;
        bool trusted, startsHere;
        Place where;
        List<TypedWord> words;
        lock (gate) {
            // The hotkey needs to know the field too, even between words.
            if (typing.Current.Keys.Count == 0 && typing.LastFinished == null && lastFix == null) return;
            if (IsChecked()) return;
            checking = version;
            checkingSession = session;
            checkingFocus = focusChanges;
            trusted = trustedSession == session;
            startsHere = typing.StartsTyping;
            where = place;
            words = typing.CopyWords();
        }
        if (!trusted) {
            bool? isPassword = PasswordFields.IsFocused(where.Focus);
            lock (gate) {
                if (session != checkingSession || focusChanges != checkingFocus) return; // Another check is on its way.
                if (isPassword == true) {
                    StartOver();
                    return;
                }
                if (isPassword == null) {
                    unansweredVersion = checking;
                    Monitor.PulseAll(gate);
                    return;
                }
                trustedSession = session;
            }
        }
        LayoutFixPlan next = null;
        string reason = "automatic fixing is off, or this language is";
        if (now.Automatic && !paused && words[words.Count - 1].Keys.Count > 0) {
            InstalledLayout[] layouts = Layouts.InUse(where.Layout, now.ExcludedLanguages);
            InstalledLayout from = layouts.FirstOrDefault(layout => layout.Handle == where.Layout);
            if (from != null) next = LayoutDecider.Decide(words, startsHere, from, layouts.Where(layout => layout != from).ToArray(), undoneWords, out reason);
        }
        lock (gate) {
            if (version != checking || focusChanges != checkingFocus) return;
            verdict = next;
            verdictReason = reason;
            checkedVersion = checking;
            Monitor.PulseAll(gate);
        }
    }

    private static string AppName(IntPtr window) {
        uint process;
        GetWindowThreadProcessId(window, out process);
        IntPtr handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process);
        if (handle == IntPtr.Zero) return "";
        try {
            var path = new StringBuilder(1024);
            int size = path.Capacity;
            return QueryFullProcessImageName(handle, 0, path, ref size) ? Path.GetFileName(path.ToString()) : "";
        } finally {
            CloseHandle(handle);
        }
    }

    private static class PasswordFields {
        // null when the app does not say, so that the next key asks again.
        public static bool? IsFocused(IntPtr window) {
            var name = new StringBuilder(256);
            GetClassName(window, name, name.Capacity);
            bool isEdit = name.ToString().IndexOf("edit", StringComparison.OrdinalIgnoreCase) >= 0;
            if (isEdit && (GetWindowLong(window, GWL_STYLE) & ES_PASSWORD) != 0) return true;
            try {
                AutomationElement element = AutomationElement.FocusedElement;
                return element == null ? (bool?)null : element.Current.IsPassword;
            } catch (Exception) {
                return null; // The app closed, is busy, or does not support automation.
            }
        }
    }

    // ---- Output ----

    private static readonly object output = new object();
    private static void WriteLine(string line) { lock (output) Console.WriteLine(line); }

    internal static string Json(string text) {
        var json = new StringBuilder("\"");
        foreach (char c in text) {
            if (c < ' ' || c > '~' || c == '"' || c == '\\') json.Append("\\u" + ((int)c).ToString("x4"));
            else json.Append(c);
        }
        return json.Append('"').ToString();
    }
}

// Tells when the focus moves, also between fields inside one window. The calling thread must run a message loop.
internal static class FocusChanges {
    private const uint EVENT_OBJECT_FOCUS = 0x8005, WINEVENT_OUTOFCONTEXT = 0;
    private delegate void WinEventProc(IntPtr hook, uint eventType, IntPtr window, int objectId, int childId, uint thread, uint time);
    [DllImport("user32.dll")] private static extern IntPtr SetWinEventHook(uint first, uint last, IntPtr module, WinEventProc callback, uint process, uint thread, uint flags);
    private static WinEventProc callback; // Held here so it is never garbage collected.

    public static void Listen(Action onFocus) {
        callback = (hook, eventType, window, objectId, childId, thread, time) => onFocus();
        // Without it, a password field could go unnoticed.
        if (SetWinEventHook(EVENT_OBJECT_FOCUS, EVENT_OBJECT_FOCUS, IntPtr.Zero, callback, 0, 0, WINEVENT_OUTOFCONTEXT) == IntPtr.Zero) throw new InvalidOperationException();
    }
}

// Raw input reports clicks without slowing the pointer, unlike a mouse hook.
internal class MouseClicks : NativeWindow {
    private const int WM_INPUT = 0x00FF;
    private const uint RID_INPUT = 0x10000003, RIDEV_INPUTSINK = 0x100;
    private const int ANY_BUTTON_DOWN = 0x0001 | 0x0004 | 0x0010 | 0x0040 | 0x0100; // Left, right, middle, back, forward
    private static readonly IntPtr HWND_MESSAGE = (IntPtr)(-3);

    [StructLayout(LayoutKind.Sequential)]
    private struct RAWINPUTDEVICE { public ushort UsagePage, Usage; public uint Flags; public IntPtr Target; }
    [DllImport("user32.dll")] private static extern bool RegisterRawInputDevices(RAWINPUTDEVICE[] devices, uint count, uint size);
    [DllImport("user32.dll")] private static extern uint GetRawInputData(IntPtr input, uint command, byte[] data, ref uint size, uint headerSize);

    private readonly Action onClick;
    private readonly byte[] buffer = new byte[256];
    private static readonly int HeaderSize = 8 + 2 * IntPtr.Size;

    private MouseClicks(Action onClick) { this.onClick = onClick; }

    public static void Watch(Action onClick) {
        var window = new MouseClicks(onClick);
        window.CreateHandle(new CreateParams { Parent = HWND_MESSAGE });
        var mouse = new RAWINPUTDEVICE { UsagePage = 1, Usage = 2, Flags = RIDEV_INPUTSINK, Target = window.Handle };
        // Without clicks, a fix could replace text somewhere else.
        if (!RegisterRawInputDevices(new[] { mouse }, 1, (uint)Marshal.SizeOf(typeof(RAWINPUTDEVICE)))) throw new InvalidOperationException();
        Application.Run();
        GC.KeepAlive(window);
    }

    protected override void WndProc(ref Message message) {
        if (message.Msg == WM_INPUT) {
            uint size = (uint)buffer.Length;
            uint read = GetRawInputData(message.LParam, RID_INPUT, buffer, ref size, (uint)HeaderSize);
            // RAWMOUSE.usButtonFlags follows usFlags and its padding.
            if (read != uint.MaxValue && (BitConverter.ToUInt16(buffer, HeaderSize + 4) & ANY_BUTTON_DOWN) != 0) onClick();
        }
        base.WndProc(ref message);
    }
}

// One installed keyboard layout, with the Windows spell checker for its language.
internal class InstalledLayout : LanguageLayout {
    private const uint MAPVK_VSC_TO_VK_EX = 3;
    private const uint KEEP_DEAD_KEY_STATE = 4;
    [DllImport("user32.dll")] private static extern uint MapVirtualKeyEx(uint code, uint type, IntPtr layout);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int ToUnicodeEx(uint key, uint scanCode, byte[] state, StringBuilder text, int capacity, uint flags, IntPtr layout);

    public readonly IntPtr Handle;
    public readonly string Tag, Name; // Of the language, such as "en" and "English"
    private readonly SpellChecker checker;

    public InstalledLayout(IntPtr handle, CultureInfo culture) {
        Handle = handle;
        CultureInfo language = culture.IsNeutralCulture || culture.Parent.Name == "" ? culture : culture.Parent;
        Tag = language.Name;
        Name = language.EnglishName;
        checker = SpellChecker.For(culture.Name) ?? SpellChecker.For(Tag);
    }

    public override bool HasDictionary { get { return checker != null; } }
    public override bool IsWord(string text) { return checker.IsWord(text); }

    public override string Render(TypedKey key, out bool isDeadKey) {
        var state = new byte[256];
        if (key.Shift) state[0x10] = 0x80;
        if (key.Caps) state[0x14] = 1;
        uint virtualKey = MapVirtualKeyEx((uint)key.ScanCode, MAPVK_VSC_TO_VK_EX, Handle);
        var text = new StringBuilder(8);
        int length = ToUnicodeEx(virtualKey, (uint)key.ScanCode, state, text, text.Capacity, KEEP_DEAD_KEY_STATE, Handle);
        isDeadKey = length < 0;
        return length == 0 ? "" : text.ToString(0, Math.Min(text.Length, Math.Abs(length)));
    }
}

internal static class Layouts {
    [DllImport("user32.dll")] private static extern int GetKeyboardLayoutList(int count, IntPtr[] layouts);

    private static readonly object gate = new object();
    private static readonly Dictionary<IntPtr, InstalledLayout> known = new Dictionary<IntPtr, InstalledLayout>();
    private static readonly Dictionary<string, IntPtr> lastUsed = new Dictionary<string, IntPtr>();

    // Written with input methods, where keys do not map to characters one by one.
    private static readonly string[] InputMethodLanguages = { "ja", "ko", "zh" };

    private static List<InstalledLayout> Installed() {
        var handles = new IntPtr[GetKeyboardLayoutList(0, null)];
        int count = GetKeyboardLayoutList(handles.Length, handles);
        var layouts = new List<InstalledLayout>();
        for (int i = 0; i < count; i++) {
            InstalledLayout layout;
            if (!known.TryGetValue(handles[i], out layout)) known[handles[i]] = layout = Load(handles[i]);
            if (layout != null) layouts.Add(layout);
        }
        return layouts;
    }

    private static InstalledLayout Load(IntPtr handle) {
        try {
            CultureInfo culture = CultureInfo.GetCultureInfo((int)((long)handle & 0xFFFF));
            return InputMethodLanguages.Contains(culture.TwoLetterISOLanguageName) ? null : new InstalledLayout(handle, culture);
        } catch (CultureNotFoundException) {
            return null;
        }
    }

    // One layout per language: `current` for its own language, and the last one used for the others.
    public static InstalledLayout[] InUse(IntPtr current, ICollection<string> excludedLanguages) {
        lock (gate) {
            List<InstalledLayout> installed = Installed();
            InstalledLayout active = installed.FirstOrDefault(layout => layout.Handle == current);
            if (active != null) lastUsed[active.Tag] = current;
            return installed.Where(layout => !excludedLanguages.Contains(layout.Tag)).GroupBy(layout => layout.Tag)
                .Select(group => group.FirstOrDefault(layout => lastUsed.ContainsKey(layout.Tag) && lastUsed[layout.Tag] == layout.Handle) ?? group.First())
                .ToArray();
        }
    }

    public static string Describe() {
        lock (gate) {
            var languages = Installed().GroupBy(layout => layout.Tag).Select(group => group.First()).Select(layout =>
                "{\"tag\":" + LayoutFix.Json(layout.Tag) + ",\"name\":" + LayoutFix.Json(layout.Name) + ",\"hasDictionary\":" + (layout.HasDictionary ? "true" : "false") + "}");
            return "[" + string.Join(",", languages) + "]";
        }
    }
}

// The spell checker built into Windows 8 and later. Declares only the methods used here, in vtable order.
internal class SpellChecker {
    [ComImport, Guid("7AB36653-1796-484B-BDFA-E74F1DB7C1DC")] private class Factory { }
    [ComImport, Guid("8E018A9D-2415-4677-BF08-794EA61F94BB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IFactory {
        IntPtr GetSupportedLanguages();
        [return: MarshalAs(UnmanagedType.Bool)] bool IsSupported([MarshalAs(UnmanagedType.LPWStr)] string language);
        IChecker CreateSpellChecker([MarshalAs(UnmanagedType.LPWStr)] string language);
    }
    [ComImport, Guid("B6FD0B71-E2BC-4653-8D05-F197E412770B"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IChecker {
        IntPtr GetLanguageTag();
        IErrors Check([MarshalAs(UnmanagedType.LPWStr)] string text);
    }
    [ComImport, Guid("803E3BD4-2828-4410-8290-418D1D73C762"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IErrors { [PreserveSig] int Next(out IntPtr error); }

    private readonly IChecker checker;
    private SpellChecker(IChecker checker) { this.checker = checker; }

    public static SpellChecker For(string language) {
        try {
            var factory = (IFactory)new Factory();
            return factory.IsSupported(language) ? new SpellChecker(factory.CreateSpellChecker(language)) : null;
        } catch (COMException) {
            return null;
        }
    }

    public bool IsWord(string text) {
        IErrors errors = checker.Check(text);
        IntPtr error;
        bool hasError = errors.Next(out error) == 0;
        if (error != IntPtr.Zero) Marshal.Release(error);
        Marshal.ReleaseComObject(errors);
        return !hasError;
    }
}
