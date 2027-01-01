using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

// Every COM method returns its HRESULT, so a device that has gone away is a result to check, not an exception.
[Guid("657804FA-D6AD-4496-8573-CA4F877B9FCD"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioEndpointVolumeCallback {
    [PreserveSig] int OnNotify(IntPtr data);
}

[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioEndpointVolume {
    [PreserveSig] int RegisterControlChangeNotify(IAudioEndpointVolumeCallback callback);
    [PreserveSig] int UnregisterControlChangeNotify(IAudioEndpointVolumeCallback callback);
    [PreserveSig] int GetChannelCount(out uint count);
    [PreserveSig] int SetMasterVolumeLevel(float levelDb, ref Guid context);
    [PreserveSig] int SetMasterVolumeLevelScalar(float level, ref Guid context);
    [PreserveSig] int GetMasterVolumeLevel(out float levelDb);
    [PreserveSig] int GetMasterVolumeLevelScalar(out float level);
    [PreserveSig] int SetChannelVolumeLevel(uint channel, float levelDb, ref Guid context);
    [PreserveSig] int SetChannelVolumeLevelScalar(uint channel, float level, ref Guid context);
    [PreserveSig] int GetChannelVolumeLevel(uint channel, out float levelDb);
    [PreserveSig] int GetChannelVolumeLevelScalar(uint channel, out float level);
    [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool muted, ref Guid context);
    [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool muted);
    // The remaining methods are not used.
}

[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMDevice {
    [PreserveSig] int Activate(ref Guid id, int context, IntPtr parameters, [MarshalAs(UnmanagedType.IUnknown)] out object result);
    [PreserveSig] int OpenPropertyStore(int access, out IntPtr properties);
    [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
}

[StructLayout(LayoutKind.Sequential)]
public struct PropertyKey { public Guid Format; public int Id; }

[Guid("7991EEC9-7E89-4D85-8390-6C703CEC60C0"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMNotificationClient {
    [PreserveSig] int OnDeviceStateChanged([MarshalAs(UnmanagedType.LPWStr)] string id, int state);
    [PreserveSig] int OnDeviceAdded([MarshalAs(UnmanagedType.LPWStr)] string id);
    [PreserveSig] int OnDeviceRemoved([MarshalAs(UnmanagedType.LPWStr)] string id);
    [PreserveSig] int OnDefaultDeviceChanged(int flow, int role, [MarshalAs(UnmanagedType.LPWStr)] string id);
    [PreserveSig] int OnPropertyValueChanged([MarshalAs(UnmanagedType.LPWStr)] string id, PropertyKey key);
}

[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMDeviceEnumerator {
    [PreserveSig] int EnumAudioEndpoints(int flow, int stateMask, out IntPtr devices);
    [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device);
    [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice device);
    [PreserveSig] int RegisterEndpointNotificationCallback(IMMNotificationClient client);
    [PreserveSig] int UnregisterEndpointNotificationCallback(IMMNotificationClient client);
}

[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
public class MMDeviceEnumeratorComObject { }

[StructLayout(LayoutKind.Sequential)]
public struct AudioVolumeNotificationData {
    public Guid Context;
    [MarshalAs(UnmanagedType.Bool)] public bool Muted;
    public float MasterVolume;
    public uint Channels;
}

// Follows the volume of whichever device is the default output.
//
// A monitor's audio device disappears when the monitor or PC sleeps and comes back as a new one, and a
// connection to the old one stays silent without failing. So connect again whenever the device changes.
// Callbacks only queue work: all device calls happen on one thread, because Windows forbids them in callbacks.
// The fields below the queue belong to that thread, so they need no locking.
public static class OsAudioService {
    private const int RENDER = 0;
    private const int MULTIMEDIA = 1;
    private const int CLSCTX_ALL = 23;
    // One wake-up or device switch sends several notifications. Wait until they stop, then connect once.
    private const int SETTLE_MS = 500;
    // Finds a lost connection that sent no notification, for example after the audio service restarts.
    private const int CHECK_MS = 5000;
    // How long quitting may wait for changes already received. Shorter than DeskKit's own limit in src/sync.js.
    private const int QUIT_MS = 300;

    private static readonly BlockingCollection<Action> work = new BlockingCollection<Action>();
    private static readonly DeviceWatcher watcher = new DeviceWatcher(); // Held here so it is never garbage collected.
    private static Guid ownChange = Guid.NewGuid(); // Marks changes made by DeskKit, so they are not reported back.

    private static IMMDeviceEnumerator enumerator;
    private static IAudioEndpointVolume endpoint;
    private static VolumeCallback callback;
    private static string deviceId;
    private static int connection; // Counts connected devices. Sent with "init" and expected back with each change.
    private static bool watching; // Whether Windows accepted `watcher`.
    private static bool watchFailureLogged;
    private static bool reconnectPending;
    private static readonly Stopwatch clock = Stopwatch.StartNew();
    private static long nextCheckAt; // On `clock`, in milliseconds. Brought forward when a problem is suspected.

    public static void Start() {
        var thread = new Thread(Run);
        thread.IsBackground = true; // The process ends with the input loop.
        thread.SetApartmentState(ApartmentState.MTA);
        thread.Start();
    }

    // Finishes the changes already received, unless a device call hangs.
    public static void Stop() {
        var finished = new ManualResetEvent(false);
        work.Add(delegate { finished.Set(); });
        finished.WaitOne(QUIT_MS);
    }

    public static void SetVolume(int percent, int forConnection) {
        float level = Math.Max(0f, Math.Min(1f, percent / 100f));
        work.Add(delegate { Write(forConnection, () => endpoint.SetMasterVolumeLevelScalar(level, ref ownChange)); });
    }

    public static void SetMute(bool muted, int forConnection) {
        work.Add(delegate { Write(forConnection, () => endpoint.SetMute(muted, ref ownChange)); });
    }

    public static void RequestReconnect() {
        work.Add(ScheduleReconnect);
    }

    // A change meant for an earlier device, or sent while a reconnect is pending, is dropped rather than applied to
    // the next device: DeskKit aligns the volumes again on "init", and a late change would undo that.
    private static bool CanWrite(int forConnection) {
        return endpoint != null && !reconnectPending && forConnection == connection;
    }

    private static void Write(int forConnection, Func<int> change) {
        if (!CanWrite(forConnection)) return;
        int result = change();
        if (result >= 0) return; // Not only 0: muting a device that is already muted returns 1.
        LogFailure("Changing the volume failed", result);
        // Check now instead of always reconnecting, which would never end with a device that refuses every change.
        nextCheckAt = clock.ElapsedMilliseconds;
    }

    private static void LogFailure(string what, int result) {
        Console.Error.WriteLine(what + " (0x" + result.ToString("X8") + ")");
    }

    private static void ScheduleReconnect() {
        reconnectPending = true;
        nextCheckAt = clock.ElapsedMilliseconds + SETTLE_MS;
    }

    private static void Run() {
        try {
            Connect();
            nextCheckAt = clock.ElapsedMilliseconds + CHECK_MS;
            while (true) {
                // A fixed time, not a wait that starts over after each action: a stream of changes must not delay it.
                long wait = nextCheckAt - clock.ElapsedMilliseconds;
                Action action;
                if (wait > 0) {
                    if (work.TryTake(out action, (int)wait)) action();
                    continue;
                }
                CheckConnection();
                nextCheckAt = clock.ElapsedMilliseconds + CHECK_MS;
            }
        } catch (Exception error) {
            // DeskKit starts a new listener when this one ends.
            Console.Error.WriteLine(error.Message);
            Environment.Exit(1);
        }
    }

    private static void CheckConnection() {
        if (reconnectPending || !IsConnected()) Connect();
        // The device may have gone away and come back unnoticed before this, so connect to it again.
        else if (!watching && Watch()) FollowDefaultDevice();
    }

    private static void Connect() {
        reconnectPending = false;
        Disconnect();
        // A new enumerator each time, because an old one stops working when the audio service restarts.
        enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
        Watch();
        FollowDefaultDevice();
    }

    // If this fails, CheckConnection() tries again. Logs only the first failure in a row.
    private static bool Watch() {
        int result = enumerator.RegisterEndpointNotificationCallback(watcher);
        watching = result >= 0;
        if (!watching && !watchFailureLogged) LogFailure("Watching for device changes failed", result);
        watchFailureLogged = !watching;
        return watching;
    }

    // Does nothing while no output device is available. CheckConnection() then keeps trying.
    private static void FollowDefaultDevice() {
        ReleaseEndpoint();
        IMMDevice device = DefaultDevice();
        if (device == null) return;
        try {
            Follow(device);
        } finally {
            Marshal.ReleaseComObject(device);
        }
    }

    private static void Follow(IMMDevice device) {
        string id;
        object activated;
        Guid volumeInterface = typeof(IAudioEndpointVolume).GUID;
        if (device.GetId(out id) != 0) return;
        if (device.Activate(ref volumeInterface, CLSCTX_ALL, IntPtr.Zero, out activated) != 0) return;

        var candidate = (IAudioEndpointVolume)activated;
        var listener = new VolumeCallback();
        if (candidate.RegisterControlChangeNotify(listener) != 0) {
            Marshal.ReleaseComObject(candidate);
            return;
        }
        endpoint = candidate;
        callback = listener;
        deviceId = id;
        connection++;
        // Changes from here on are queued, so they are reported after "init".
        if (!ReportCurrent("init")) ReleaseEndpoint(); // Keeps watching for device changes.
    }

    // Windows objects are released at once: this process allocates too little for the garbage collector to do it soon.
    private static void Disconnect() {
        ReleaseEndpoint();
        if (enumerator == null) return;
        enumerator.UnregisterEndpointNotificationCallback(watcher);
        Marshal.ReleaseComObject(enumerator);
        enumerator = null;
        watching = false;
    }

    private static void ReleaseEndpoint() {
        if (endpoint == null) return;
        endpoint.UnregisterControlChangeNotify(callback);
        Marshal.ReleaseComObject(endpoint);
        endpoint = null;
        callback = null;
        deviceId = null;
    }

    private static IMMDevice DefaultDevice() {
        IMMDevice device;
        return enumerator.GetDefaultAudioEndpoint(RENDER, MULTIMEDIA, out device) == 0 ? device : null;
    }

    private static bool IsConnected() {
        float level;
        if (endpoint == null || endpoint.GetMasterVolumeLevelScalar(out level) != 0) return false;
        IMMDevice device = DefaultDevice();
        if (device == null) return false;
        try {
            string id;
            return device.GetId(out id) == 0 && id == deviceId;
        } finally {
            Marshal.ReleaseComObject(device);
        }
    }

    // False if the device no longer answers.
    private static bool ReportCurrent(string type) {
        float level;
        bool muted;
        if (endpoint.GetMasterVolumeLevelScalar(out level) != 0 || endpoint.GetMute(out muted) != 0) return false;
        Report(type, level, muted);
        return true;
    }

    private static void Report(string type, float level, bool muted) {
        int percent = (int)Math.Round(level * 100);
        Console.WriteLine("{\"type\":\"" + type + "\",\"volume\":" + percent + ",\"muted\":" + (muted ? "true" : "false") + ",\"connection\":" + connection + "}");
    }

    private class VolumeCallback : IAudioEndpointVolumeCallback {
        private int reportQueued; // 1 while a report is waiting, which then covers all changes up to that point.

        public int OnNotify(IntPtr pointer) {
            var data = (AudioVolumeNotificationData)Marshal.PtrToStructure(pointer, typeof(AudioVolumeNotificationData));
            if (data.Context != ownChange && Interlocked.Exchange(ref reportQueued, 1) == 0) work.Add(ReportChange);
            return 0;
        }

        // Reads the volume again, because it may have changed since the notification.
        private void ReportChange() {
            Interlocked.Exchange(ref reportQueued, 0); // Before reading, so a change during the read is not missed.
            bool isFollowed = callback == this; // False once another device has been connected.
            if (isFollowed && !reconnectPending) ReportCurrent("change");
        }
    }

    private class DeviceWatcher : IMMNotificationClient {
        public int OnDefaultDeviceChanged(int flow, int role, string id) {
            if (flow == RENDER && role == MULTIMEDIA) RequestReconnect();
            return 0;
        }

        // The same device can go away and come back without the default changing.
        public int OnDeviceStateChanged(string id, int state) {
            work.Add(delegate { if (id == deviceId) ScheduleReconnect(); });
            return 0;
        }

        public int OnDeviceAdded(string id) { return 0; }
        public int OnDeviceRemoved(string id) { return 0; }
        public int OnPropertyValueChanged(string id, PropertyKey key) { return 0; }
    }
}
