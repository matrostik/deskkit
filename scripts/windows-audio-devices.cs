using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

// Windows has no documented way to choose the default device. This is the interface its own sound settings use,
// so a Windows update could change it. Only SetDefaultEndpoint is called; the others keep it in the right place.
[Guid("F8679F50-850A-41CF-9C72-430F290290C8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IPolicyConfig {
    [PreserveSig] int GetMixFormat();
    [PreserveSig] int GetDeviceFormat();
    [PreserveSig] int ResetDeviceFormat();
    [PreserveSig] int SetDeviceFormat();
    [PreserveSig] int GetProcessingPeriod();
    [PreserveSig] int SetProcessingPeriod();
    [PreserveSig] int GetShareMode();
    [PreserveSig] int SetShareMode();
    [PreserveSig] int GetPropertyValue();
    [PreserveSig] int SetPropertyValue();
    [PreserveSig] int SetDefaultEndpoint([MarshalAs(UnmanagedType.LPWStr)] string id, int role);
}

[ComImport, Guid("870AF99C-171D-4F9E-AF0D-E63DF40C2BC9")]
public class PolicyConfigComObject { }

// Lists the connected audio devices and changes which ones are the default.
//
// Callbacks only mark the list as changed: all device calls happen on one thread, because Windows forbids them in
// callbacks. The fields below the queue belong to that thread, so they need no locking.
public static class AudioDeviceService {
    private const int ACTIVE = 1;
    // Console (most apps), multimedia and communications (calls). A switch changes all three.
    private static readonly int[] ROLES = { 0, 1, 2 };
    private const int MULTIMEDIA = 1;
    // One plugged-in device sends several notifications. Wait for the rest, then report once.
    private const int SETTLE_MS = 250;
    // Finds changes that sent no notification, for example after the audio service restarts.
    private const int CHECK_MS = 5000;
    private const int CONFIRM_MS = 1000;
    private const int CONFIRM_INTERVAL_MS = 50;

    private static readonly BlockingCollection<Action> work = new BlockingCollection<Action>();
    private static readonly DeviceWatcher watcher = new DeviceWatcher(); // Held here so it is never garbage collected.
    private static readonly Stopwatch clock = Stopwatch.StartNew();

    private static IMMDeviceEnumerator watched; // Keeps the notifications coming.
    private static long nextReportAt;
    private static string lastReport;
    private static bool listFailureLogged;

    public static void Start() {
        var thread = new Thread(Run);
        thread.IsBackground = true; // The process ends with the input loop.
        thread.SetApartmentState(ApartmentState.MTA);
        thread.Start();
    }

    // Report the list even if it has not changed.
    public static void RequestReport() {
        work.Add(delegate { lastReport = null; nextReportAt = 0; });
    }

    public static void Switch(int request, string id) {
        work.Add(delegate {
            bool switched = TrySwitch(id);
            ReportDevices(); // First, so DeskKit already knows the new default when it hears the result.
            Console.WriteLine("{\"type\":\"switched\",\"request\":" + request + ",\"ok\":" + JsonText.Flag(switched) + "}");
        });
    }

    private static void Run() {
        try {
            watched = CreateEnumerator();
            int result = watched.RegisterEndpointNotificationCallback(watcher);
            if (result < 0) LogFailure("Watching for device changes failed", result); // The regular check still finds them.
            while (true) {
                long wait = nextReportAt - clock.ElapsedMilliseconds;
                Action action;
                if (wait > 0) {
                    if (work.TryTake(out action, (int)wait)) action();
                    continue;
                }
                ReportDevices();
            }
        } catch (Exception error) {
            // DeskKit starts a new helper when this one ends.
            Console.Error.WriteLine(error.Message);
            Environment.Exit(1);
        }
    }

    private static IMMDeviceEnumerator CreateEnumerator() {
        return (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
    }

    private static void LogFailure(string what, int result) {
        Console.Error.WriteLine(what + " (0x" + result.ToString("X8") + ")");
    }

    // Uses a new enumerator each time, because an old one stops working when the audio service restarts.
    private static void ReportDevices() {
        nextReportAt = clock.ElapsedMilliseconds + CHECK_MS;
        var enumerator = CreateEnumerator();
        try {
            var devices = new List<string>();
            bool listed = AddDevices(enumerator, AudioFlow.OUTPUT, "output", devices)
                && AddDevices(enumerator, AudioFlow.MICROPHONE, "microphone", devices);
            if (!listed) return; // Keep the last list. The next check tries again.
            listFailureLogged = false;
            string report = "{\"type\":\"state\",\"state\":\"ready\",\"devices\":[" + string.Join(",", devices.ToArray()) + "]}";
            if (report == lastReport) return;
            lastReport = report;
            Console.WriteLine(report);
        } finally {
            Marshal.ReleaseComObject(enumerator);
        }
    }

    private static bool AddDevices(IMMDeviceEnumerator enumerator, int flow, string kind, List<string> devices) {
        IMMDeviceCollection collection;
        int result = enumerator.EnumAudioEndpoints(flow, ACTIVE, out collection);
        if (result != 0) {
            if (!listFailureLogged) LogFailure("Listing audio devices failed", result);
            listFailureLogged = true;
            return false;
        }
        try {
            string defaultId = DefaultId(enumerator, flow, MULTIMEDIA);
            uint count;
            if (collection.GetCount(out count) != 0) return false;
            for (uint i = 0; i < count; i++) {
                IMMDevice device;
                if (collection.Item(i, out device) != 0) continue; // Unplugged just now.
                try {
                    string id;
                    if (device.GetId(out id) == 0) devices.Add(Describe(device, id, kind, id == defaultId));
                } finally {
                    Marshal.ReleaseComObject(device);
                }
            }
            return true;
        } finally {
            Marshal.ReleaseComObject(collection);
        }
    }

    private static string Describe(IMMDevice device, string id, string kind, bool isDefault) {
        var properties = AudioDeviceProperties.Read(device);
        return "{\"id\":" + JsonText.Quote(id) + ",\"kind\":\"" + kind + "\",\"name\":" + JsonText.Quote(properties.Name)
            + ",\"adapter\":" + JsonText.Quote(properties.Adapter) + ",\"isDefault\":" + JsonText.Flag(isDefault) + "}";
    }

    private static string DefaultId(IMMDeviceEnumerator enumerator, int flow, int role) {
        IMMDevice device;
        if (enumerator.GetDefaultAudioEndpoint(flow, role, out device) != 0) return null;
        try {
            string id;
            return device.GetId(out id) == 0 ? id : null;
        } finally {
            Marshal.ReleaseComObject(device);
        }
    }

    private static bool TrySwitch(string id) {
        object policy = null;
        var enumerator = CreateEnumerator();
        try {
            int flow;
            if (!TryGetFlow(enumerator, id, out flow)) return false;
            policy = new PolicyConfigComObject();
            string[] previous = Array.ConvertAll(ROLES, role => DefaultId(enumerator, flow, role));
            if (ChangeRoles((IPolicyConfig)policy, id) && IsConfirmed(enumerator, flow, id)) return true;
            RestoreRoles((IPolicyConfig)policy, enumerator, flow, previous);
            return false;
        } catch (Exception error) { // This Windows version no longer has the interface.
            Console.Error.WriteLine("Changing the default device failed: " + error.Message);
            return false;
        } finally {
            if (policy != null) Marshal.ReleaseComObject(policy);
            Marshal.ReleaseComObject(enumerator);
        }
    }

    // Whether the device is an output or a microphone. False if it is gone.
    private static bool TryGetFlow(IMMDeviceEnumerator enumerator, string id, out int flow) {
        flow = 0;
        IMMDevice device;
        int result = enumerator.GetDevice(id, out device);
        if (result == 0) {
            result = ((IMMEndpoint)device).GetDataFlow(out flow);
            Marshal.ReleaseComObject(device);
        }
        if (result != 0) LogFailure("Finding the device failed", result);
        return result == 0;
    }

    private static bool ChangeRoles(IPolicyConfig policy, string id) {
        foreach (int role in ROLES) {
            int result = policy.SetDefaultEndpoint(id, role);
            if (result >= 0) continue;
            LogFailure("Changing the default device failed", result);
            return false;
        }
        return true;
    }

    // After a failed switch, so that apps do not end up divided between two devices.
    private static void RestoreRoles(IPolicyConfig policy, IMMDeviceEnumerator enumerator, int flow, string[] previous) {
        for (int i = 0; i < ROLES.Length; i++) {
            if (previous[i] == null || DefaultId(enumerator, flow, ROLES[i]) == previous[i]) continue;
            int result = policy.SetDefaultEndpoint(previous[i], ROLES[i]);
            if (result < 0) LogFailure("Restoring the default device failed", result);
        }
    }

    // The interface is undocumented, so check the result instead of trusting it.
    private static bool IsConfirmed(IMMDeviceEnumerator enumerator, int flow, string id) {
        long deadline = clock.ElapsedMilliseconds + CONFIRM_MS;
        while (!Array.TrueForAll(ROLES, role => DefaultId(enumerator, flow, role) == id)) {
            if (clock.ElapsedMilliseconds >= deadline) {
                Console.Error.WriteLine("Windows accepted the new default device but did not use it");
                return false;
            }
            Thread.Sleep(CONFIRM_INTERVAL_MS);
        }
        return true;
    }

    private class DeviceWatcher : IMMNotificationClient {
        private static int Changed() {
            work.Add(delegate { nextReportAt = Math.Min(nextReportAt, clock.ElapsedMilliseconds + SETTLE_MS); });
            return 0;
        }

        public int OnDefaultDeviceChanged(int flow, int role, string id) { return Changed(); }
        public int OnDeviceStateChanged(string id, int state) { return Changed(); }
        public int OnDeviceAdded(string id) { return Changed(); }
        public int OnDeviceRemoved(string id) { return Changed(); }
        public int OnPropertyValueChanged(string id, PropertyKey key) { return 0; } // The regular check finds new names.
    }
}
