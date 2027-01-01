using System;
using System.Runtime.InteropServices;
using System.Text;

// Windows audio definitions shared by the volume listener and the audio device helper.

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
    [PreserveSig] int OpenPropertyStore(int access, out IPropertyStore properties);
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
    [PreserveSig] int EnumAudioEndpoints(int flow, int stateMask, out IMMDeviceCollection devices);
    [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device);
    [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice device);
    [PreserveSig] int RegisterEndpointNotificationCallback(IMMNotificationClient client);
    [PreserveSig] int UnregisterEndpointNotificationCallback(IMMNotificationClient client);
}

[Guid("1BE09788-6894-4089-8586-9A2A6C265AC5"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMEndpoint {
    [PreserveSig] int GetDataFlow(out int flow);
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

[Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMDeviceCollection {
    [PreserveSig] int GetCount(out uint count);
    [PreserveSig] int Item(uint index, out IMMDevice device);
}

[Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IPropertyStore {
    [PreserveSig] int GetCount(out uint count);
    [PreserveSig] int GetAt(uint index, out PropertyKey key);
    [PreserveSig] int GetValue(ref PropertyKey key, out PropertyValue value);
    // The remaining methods are not used.
}

// A PROPVARIANT, as far as strings and whole numbers need it.
[StructLayout(LayoutKind.Sequential)]
public struct PropertyValue {
    public ushort Type;
    private ushort reserved1;
    private ushort reserved2;
    private ushort reserved3;
    public IntPtr Data;
    private IntPtr unused; // Keeps the size Windows expects.
}

public static class AudioFlow {
    public const int OUTPUT = 0;
    public const int MICROPHONE = 1;
}

// What Windows calls an audio device. A property that cannot be read is null.
public sealed class AudioDeviceProperties {
    private const int READ = 0;
    private const ushort TYPE_TEXT = 31;
    private const ushort TYPE_NUMBER = 19;
    private const uint DISPLAY_AUDIO = 9; // Sound sent through HDMI or DisplayPort.
    private static readonly PropertyKey DEVICE_DESCRIPTION = Key("A45C254E-DF1C-4EFD-8020-67D146A850E0", 2);
    private static readonly PropertyKey ADAPTER_NAME = Key("026E516E-B814-414B-83CD-856D6FEF4822", 2);
    private static readonly PropertyKey FORM_FACTOR = Key("1DA5D803-D492-4EDD-8C23-E0C0FFEE7F0E", 0);

    public string Name;      // For example "Speakers" or "LG ULTRAWIDE".
    public string Adapter;   // For example "2- HyperX QuadCast S".
    public bool? IsDisplay;

    [DllImport("ole32.dll")]
    private static extern int PropVariantClear(ref PropertyValue value);

    public static AudioDeviceProperties Read(IMMDevice device) {
        var result = new AudioDeviceProperties();
        IPropertyStore store;
        if (device.OpenPropertyStore(READ, out store) != 0) return result;
        try {
            result.Name = ReadValue(store, DEVICE_DESCRIPTION) as string;
            result.Adapter = ReadValue(store, ADAPTER_NAME) as string;
            object formFactor = ReadValue(store, FORM_FACTOR);
            if (formFactor != null) result.IsDisplay = (uint)formFactor == DISPLAY_AUDIO;
        } finally {
            Marshal.ReleaseComObject(store);
        }
        return result;
    }

    private static PropertyKey Key(string format, int id) {
        return new PropertyKey { Format = new Guid(format), Id = id };
    }

    private static object ReadValue(IPropertyStore store, PropertyKey key) {
        PropertyValue value;
        if (store.GetValue(ref key, out value) != 0) return null;
        try {
            if (value.Type == TYPE_TEXT) return Marshal.PtrToStringUni(value.Data);
            if (value.Type == TYPE_NUMBER) return (uint)(value.Data.ToInt64() & 0xFFFFFFFF);
            return null;
        } finally {
            PropVariantClear(ref value);
        }
    }
}

[Guid("2A07407E-6497-4A18-9787-32F79BD0D98F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IDeviceTopology {
    [PreserveSig] int GetConnectorCount(out uint count);
    [PreserveSig] int GetConnector(uint index, out IConnector connector);
    // The remaining methods are not used.
}

// Only GetConnectedTo is called; the others keep it in the right place.
[Guid("9C2C4058-23F5-41DE-877A-DF3AF236A09E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IConnector {
    [PreserveSig] int GetConnectorType(out int type);
    [PreserveSig] int GetDataFlow(out int flow);
    [PreserveSig] int ConnectTo(IntPtr other);
    [PreserveSig] int Disconnect();
    [PreserveSig] int IsConnected(out int connected);
    [PreserveSig] int GetConnectedTo(out IConnector other);
}

// Only Activate is called; the others keep it in the right place.
[Guid("AE2DE0E4-5BCA-4F2D-AA46-5D13F8FDB3A9"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IPart {
    [PreserveSig] int GetName(out IntPtr name);
    [PreserveSig] int GetLocalId(out uint id);
    [PreserveSig] int GetGlobalId(out IntPtr id);
    [PreserveSig] int GetPartType(out int type);
    [PreserveSig] int GetSubType(out Guid type);
    [PreserveSig] int GetControlInterfaceCount(out uint count);
    [PreserveSig] int GetControlInterface(uint index, out IntPtr control);
    [PreserveSig] int EnumPartsIncoming(out IntPtr parts);
    [PreserveSig] int EnumPartsOutgoing(out IntPtr parts);
    [PreserveSig] int GetTopologyObject(out IntPtr topology);
    [PreserveSig] int Activate(int context, ref Guid id, [MarshalAs(UnmanagedType.IUnknown)] out object result);
}

[Guid("D9BD72ED-290F-4581-9FF3-61027A8FE532"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IKsJackSinkInformation {
    [PreserveSig] int GetJackSinkInformation(out JackSinkInformation information);
}

[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
public struct JackSinkInformation {
    public int ConnectionType;
    public ushort ManufacturerId;
    public ushort ProductId;
    public ushort AudioLatency;
    public int HdcpCapable;
    public int AiCapable;
    public byte DescriptionLength;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string Description;
    public uint PortIdLow;
    public int PortIdHigh;
}

public static class AudioDisplay {
    private const int CLSCTX_ALL = 23;

    // Who made the display an output plays through, as the display itself says. Unlike a name, people cannot change
    // it. null if the output is not a display or its driver does not tell.
    public static int? ReadManufacturer(IMMDevice device) {
        object topology = null;
        IConnector own = null;
        IConnector adapter = null;
        object sink = null;
        try {
            Guid topologyId = typeof(IDeviceTopology).GUID;
            Guid sinkId = typeof(IKsJackSinkInformation).GUID;
            JackSinkInformation information;
            if (device.Activate(ref topologyId, CLSCTX_ALL, IntPtr.Zero, out topology) != 0) return null;
            if (((IDeviceTopology)topology).GetConnector(0, out own) != 0) return null;
            if (own.GetConnectedTo(out adapter) != 0) return null;
            if (((IPart)adapter).Activate(CLSCTX_ALL, ref sinkId, out sink) != 0) return null;
            if (((IKsJackSinkInformation)sink).GetJackSinkInformation(out information) != 0) return null;
            return information.ManufacturerId == 0 ? (int?)null : information.ManufacturerId;
        } finally {
            foreach (object used in new[] { sink, adapter, own, topology }) {
                if (used != null) Marshal.ReleaseComObject(used);
            }
        }
    }
}

public static class JsonText {
    // ASCII only, so a character is never split between two reads in DeskKit.
    public static string Quote(string text) {
        if (text == null) return "null";
        var result = new StringBuilder("\"");
        foreach (char c in text) {
            if (c == '"' || c == '\\') result.Append('\\').Append(c);
            else if (c < ' ' || c > '~') result.Append("\\u").Append(((int)c).ToString("x4"));
            else result.Append(c);
        }
        return result.Append('"').ToString();
    }

    public static string Flag(bool? value) {
        return value == null ? "null" : value.Value ? "true" : "false";
    }
}
