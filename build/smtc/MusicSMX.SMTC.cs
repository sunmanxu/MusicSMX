using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using Windows.Foundation;
using Windows.Media;
using Windows.Media.Core;
using Windows.Media.Playback;
using Windows.Storage.Streams;

// Windows 媒体卡片/DeskBox 显示的来源名取自程序集信息，不写的话会出现 “MusicSMX.SMTC”
[assembly: AssemblyTitle("MusicSMX")]
[assembly: AssemblyProduct("MusicSMX")]
[assembly: AssemblyDescription("MusicSMX 系统媒体会话桥")]
[assembly: AssemblyCompany("Sunman & SMX")]

// 助手进程自己也是一个「音频应用」：DeskBox 音乐格子的上排（音符图标）滑杆调的是
// 本进程的 Core Audio 会话音量，不是真正在放歌的 MusicSMX.exe。静音源在这个会话上，
// 所以以前拖那根滑杆听不到任何变化。这里读出/写回自己的会话音量，把外部调节转给主程序。
internal static class SelfAudioSession
{
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    private class MMDeviceEnumeratorComObject { }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDeviceEnumerator
    {
        [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
        [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDevice
    {
        [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
    }

    [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioSessionManager2
    {
        [PreserveSig] int GetAudioSessionControl(IntPtr audioSessionGuid, int streamFlags, out IntPtr sessionControl);
        [PreserveSig] int GetSimpleAudioVolume(IntPtr audioSessionGuid, int streamFlags, out ISimpleAudioVolume audioVolume);
        [PreserveSig] int GetSessionEnumerator(out IntPtr sessionEnum);
    }

    [ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface ISimpleAudioVolume
    {
        [PreserveSig] int SetMasterVolume(float level, ref Guid eventContext);
        [PreserveSig] int GetMasterVolume(out float level);
        [PreserveSig] int SetMute(bool mute, ref Guid eventContext);
        [PreserveSig] int GetMute(out bool mute);
    }

    private static ISimpleAudioVolume _volume;
    internal static string LastError = "";

    private static bool Ensure()
    {
        if (_volume != null) return true;
        try
        {
            var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorComObject();
            IMMDevice device = null;
            int hr = enumerator.GetDefaultAudioEndpoint(0, 1, out device);
            if (hr < 0 || device == null) { LastError = "endpoint 0x" + hr.ToString("X8"); return false; }
            var iid = typeof(IAudioSessionManager2).GUID;
            object mgrObj = null;
            hr = device.Activate(ref iid, 23, IntPtr.Zero, out mgrObj);
            if (hr < 0 || mgrObj == null) { LastError = "activate 0x" + hr.ToString("X8"); return false; }
            var mgr = (IAudioSessionManager2)mgrObj;
            ISimpleAudioVolume volume = null;
            hr = mgr.GetSimpleAudioVolume(IntPtr.Zero, 0, out volume);
            if (hr < 0 || volume == null) { LastError = "getvol 0x" + hr.ToString("X8"); return false; }
            _volume = volume;
            LastError = "";
            return true;
        }
        catch (Exception ex)
        {
            _volume = null;
            LastError = "exception " + ex.Message;
            return false;
        }
    }

    internal static bool TryGet(out float level)
    {
        level = 1f;
        if (!Ensure()) return false;
        try
        {
            int hr = _volume.GetMasterVolume(out level);
            if (hr < 0) { LastError = "read 0x" + hr.ToString("X8"); return false; }
            return true;
        }
        catch (Exception ex) { LastError = "readex " + ex.Message; _volume = null; return false; }
    }

    internal static bool TrySet(float level)
    {
        if (!Ensure()) return false;
        var ctx = Guid.Empty;
        try { return _volume.SetMasterVolume(level, ref ctx) >= 0; }
        catch { _volume = null; return false; }
    }
}

internal static class Program
{
    private static readonly object OutLock = new object();
    private static MediaPlayer _player;
    private static SystemMediaTransportControls _smtc;
    private static RandomAccessStreamReference _coverRef;
    private static InMemoryRandomAccessStream _coverStream;
    private static string _lastMetaKey = "";
    private static string _lastCoverKey = "";
    private static bool _lastPlaying = false;
    private static double _lastDurationMs = -1;
    private static volatile bool _stopping = false;
    // 自己的会话音量（DeskBox 上排滑杆调的就是它）与主程序上报的音量
    private static float _lastSelfVolume = -1f;
    private static float _lastAppVolume = -1f;
    private static int _suppressUntilTick = 0;
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 16 * 1024 * 1024 };

    private static int Main(string[] args)
    {
        try
        {
            Run();
            return 0;
        }
        catch (Exception ex)
        {
            Emit("{\"event\":\"error\",\"message\":" + JsonEncode(ex.Message) + "}");
            return 1;
        }
    }

    private static void Run()
    {
        string exeDir = AppDomain.CurrentDomain.BaseDirectory;
        string silencePath = Path.Combine(exeDir, "silence.wav");
        if (!File.Exists(silencePath)) silencePath = EnsureSilenceWav();

        _player = new MediaPlayer();
        _player.Volume = 0;
        _player.IsLoopingEnabled = true;
        try { _player.CommandManager.IsEnabled = true; } catch { }
        if (File.Exists(silencePath))
        {
            _player.Source = MediaSource.CreateFromUri(new Uri("file:///" + silencePath.Replace('\\', '/')));
        }

        _smtc = _player.SystemMediaTransportControls;
        _smtc.IsEnabled = true;
        _smtc.IsPlayEnabled = true;
        _smtc.IsPauseEnabled = true;
        _smtc.IsNextEnabled = true;
        _smtc.IsPreviousEnabled = true;
        _smtc.IsStopEnabled = false;
        _smtc.AutoRepeatMode = MediaPlaybackAutoRepeatMode.None;
        _smtc.ShuffleEnabled = false;
        _smtc.DisplayUpdater.Type = MediaPlaybackType.Music;

        SubscribeButton();
        SubscribeSeek();
        SubscribeShuffle();
        SubscribeRepeat();
        SubscribeCommandManager();

        Emit("{\"event\":\"ready\"}");

        var watcher = new Thread(WatchSelfVolume);
        watcher.IsBackground = true;
        watcher.Start();

        using (var reader = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8))
        {
            string line;
            while ((line = reader.ReadLine()) != null)
            {
                if (string.IsNullOrWhiteSpace(line)) continue;
                try { HandleLine(line); }
                catch (Exception ex) { Emit("{\"event\":\"error\",\"message\":" + JsonEncode(ex.Message) + "}"); }
            }
        }

        Shutdown();
    }

    private static void WatchSelfVolume()
    {
        while (!_stopping)
        {
            Thread.Sleep(300);
            float level;
            if (!SelfAudioSession.TryGet(out level)) continue;
            if (_lastSelfVolume < 0)
            {
                _lastSelfVolume = level;
                continue;
            }
            if (Math.Abs(level - _lastSelfVolume) <= 0.01) continue;

            _lastSelfVolume = level;
            // 刚由主程序同步过去的音量不算「外部调节」，否则会来回打架
            if (Environment.TickCount - _suppressUntilTick > 0 &&
                Math.Abs(level - Math.Max(_lastAppVolume, 0f)) > 0.01)
            {
                Emit("{\"event\":\"volume\",\"value\":" + level.ToString("0.###") + "}");
            }
        }
    }

    // 主程序调音量时，把自己的会话音量一起改过去，DeskBox 上排滑杆才能跟着主界面走
    private static void SyncSessionVolume(double payloadVolume)
    {
        float level = (float)Math.Max(0.0, Math.Min(1.0, payloadVolume));
        if (Math.Abs(level - _lastAppVolume) <= 0.005) return;
        _lastAppVolume = level;
        if (SelfAudioSession.TrySet(level))
        {
            _lastSelfVolume = level;
            _suppressUntilTick = Environment.TickCount + 1500;
        }
    }

    private static void HandleLine(string line)
    {
        var dict = Json.Deserialize<Dictionary<string, object>>(line);
        if (dict == null) return;

        string cmd = GetString(dict, "cmd");
        if (cmd == "quit") { Shutdown(); Environment.Exit(0); }

        string title = GetString(dict, "title");
        if (string.IsNullOrEmpty(title))
        {
            // 没有在播放的曲目：停掉静音源并清空媒体卡片，避免任务栏/DeskBox 留一条空记录
            if (_player.PlaybackSession.PlaybackState == MediaPlaybackState.Playing) _player.Pause();
            if (_lastMetaKey != "")
            {
                _lastMetaKey = "";
                _lastCoverKey = "";
                try { _smtc.DisplayUpdater.ClearAll(); } catch { }
            }
            return;
        }

        string artist = GetString(dict, "artist");
        string album = GetString(dict, "album");
        // 封面可能很大（base64 dataURL）：只有变化时才随 update 发过来。
        // 字段缺省 = 沿用上次封面；字段存在但为空 = 当前曲目没有封面，需要清掉旧缩略图。
        bool coverProvided = dict.ContainsKey("cover");
        string cover = GetString(dict, "cover");

        string metaKey = title + "\u0001" + artist + "\u0001" + album;
        bool coverChanged = coverProvided && (cover ?? "") != _lastCoverKey;
        if (metaKey != _lastMetaKey || coverChanged)
        {
            _lastMetaKey = metaKey;
            if (!_smtc.IsEnabled) _smtc.IsEnabled = true;
            _smtc.DisplayUpdater.Type = MediaPlaybackType.Music;
            var music = _smtc.DisplayUpdater.MusicProperties;
            music.Title = title;
            music.Artist = artist ?? "";
            music.AlbumTitle = album ?? "";
            if (coverChanged)
            {
                _lastCoverKey = cover ?? "";
                if (string.IsNullOrEmpty(cover)) _smtc.DisplayUpdater.Thumbnail = null;
                else { try { UpdateCover(cover); } catch { } }
            }
            _smtc.DisplayUpdater.Update();
        }
        bool canNext = GetBool(dict, "canNext");
        bool canPrev = GetBool(dict, "canPrev");
        bool playing = GetBool(dict, "playing");
        double positionMs = GetDouble(dict, "positionMs", 0);
        double durationMs = GetDouble(dict, "durationMs", 0);
        bool shuffle = GetBool(dict, "shuffle");
        string repeat = GetString(dict, "repeat");
        double volume = GetDouble(dict, "volume", -1);

        if (volume >= 0) SyncSessionVolume(volume);

        _smtc.IsNextEnabled = canNext;
        _smtc.IsPreviousEnabled = canPrev;
        try { _smtc.ShuffleEnabled = shuffle; } catch { }
        try
        {
            _smtc.AutoRepeatMode = repeat == "one"
                ? MediaPlaybackAutoRepeatMode.Track
                : (repeat == "list" ? MediaPlaybackAutoRepeatMode.List : MediaPlaybackAutoRepeatMode.None);
        }
        catch { }

        if (durationMs > 0 && Math.Abs(durationMs - _lastDurationMs) > 50)
        {
            _lastDurationMs = durationMs;
        }
        if (durationMs > 0)
        {
            var tl = new SystemMediaTransportControlsTimelineProperties();
            tl.StartTime = TimeSpan.Zero;
            tl.EndTime = TimeSpan.FromMilliseconds(durationMs);
            tl.MinSeekTime = TimeSpan.Zero;
            tl.MaxSeekTime = TimeSpan.FromMilliseconds(durationMs);
            tl.Position = TimeSpan.FromMilliseconds(Math.Max(0, Math.Min(positionMs, durationMs)));
            _smtc.UpdateTimelineProperties(tl);
        }
        else if (_lastDurationMs != 0)
        {
            // 电台之类没有时长的源：把进度条清空，别留着上一首歌的长度
            _lastDurationMs = 0;
            var tl = new SystemMediaTransportControlsTimelineProperties();
            tl.StartTime = TimeSpan.Zero;
            tl.EndTime = TimeSpan.Zero;
            tl.MinSeekTime = TimeSpan.Zero;
            tl.MaxSeekTime = TimeSpan.Zero;
            tl.Position = TimeSpan.Zero;
            _smtc.UpdateTimelineProperties(tl);
        }

        if (playing != _lastPlaying)
        {
            _lastPlaying = playing;
        }
        if (playing)
        {
            if (_player.PlaybackSession.PlaybackState != MediaPlaybackState.Playing) _player.Play();
        }
        else
        {
            if (_player.PlaybackSession.PlaybackState == MediaPlaybackState.Playing) _player.Pause();
        }
    }

    private static string EnsureSilenceWav()
    {
        // 不能把静音 WAV 一起打包（体积 + 只读安装目录），首次运行时生成到临时目录
        string p = Path.Combine(Path.GetTempPath(), "MusicSMX-smtc-silence.wav");
        try
        {
            if (File.Exists(p) && new FileInfo(p).Length > 1000) return p;
            const int sampleRate = 44100;
            const int channels = 2;
            const int bits = 16;
            int dataSize = sampleRate * channels * (bits / 8);
            using (var fs = new FileStream(p, FileMode.Create, FileAccess.Write))
            using (var bw = new BinaryWriter(fs))
            {
                bw.Write(new[] { 'R', 'I', 'F', 'F' });
                bw.Write(36 + dataSize);
                bw.Write(new[] { 'W', 'A', 'V', 'E' });
                bw.Write(new[] { 'f', 'm', 't', ' ' });
                bw.Write(16);
                bw.Write((short)1);
                bw.Write((short)channels);
                bw.Write(sampleRate);
                bw.Write(sampleRate * channels * (bits / 8));
                bw.Write((short)(channels * (bits / 8)));
                bw.Write((short)bits);
                bw.Write(new[] { 'd', 'a', 't', 'a' });
                bw.Write(dataSize);
                bw.Write(new byte[dataSize]);
            }
            return p;
        }
        catch { return null; }
    }

    private static void UpdateCover(string dataUrl)
    {
        int comma = dataUrl.IndexOf(',');
        if (comma < 0) return;
        string base64 = dataUrl.Substring(comma + 1);
        byte[] bytes = Convert.FromBase64String(base64);
        if (bytes.Length < 512) return;

        var stream = new InMemoryRandomAccessStream();
        var writer = new DataWriter(stream.GetOutputStreamAt(0));
        writer.WriteBytes(bytes);
        Await(writer.StoreAsync());
        Await(writer.FlushAsync());
        writer.Dispose();
        stream.Seek(0);

        _coverStream = stream;
        _coverRef = RandomAccessStreamReference.CreateFromStream(stream);
        _smtc.DisplayUpdater.Thumbnail = _coverRef;
    }

    private static void SubscribeButton()
    {
        var handler = new TypedEventHandler<SystemMediaTransportControls, SystemMediaTransportControlsButtonPressedEventArgs>(OnButton);
        InvokeAdd(_smtc, "add_ButtonPressed", handler);
    }

    private static void SubscribeSeek()
    {
        var handler = new TypedEventHandler<SystemMediaTransportControls, PlaybackPositionChangeRequestedEventArgs>(OnSeek);
        InvokeAdd(_smtc, "add_PlaybackPositionChangeRequested", handler);
    }

    private static void SubscribeShuffle()
    {
        var handler = new TypedEventHandler<SystemMediaTransportControls, ShuffleEnabledChangeRequestedEventArgs>(OnShuffle);
        InvokeAdd(_smtc, "add_ShuffleEnabledChangeRequested", handler);
    }

    private static void SubscribeRepeat()
    {
        var handler = new TypedEventHandler<SystemMediaTransportControls, AutoRepeatModeChangeRequestedEventArgs>(OnRepeat);
        InvokeAdd(_smtc, "add_AutoRepeatModeChangeRequested", handler);
    }

    private static void InvokeAdd(object target, string methodName, Delegate handler)
    {
        var mi = target.GetType().GetMethod(methodName, BindingFlags.Public | BindingFlags.Instance);
        if (mi == null) { Emit("{\"event\":\"warn\",\"message\":" + JsonEncode("missing " + methodName) + "}"); return; }
        mi.Invoke(target, new object[] { handler });
    }

    private static void OnButton(SystemMediaTransportControls sender, SystemMediaTransportControlsButtonPressedEventArgs args)
    {
        EmitAction(args.Button.ToString());
    }

    private static void SubscribeCommandManager()
    {
        var cm = _player.CommandManager;
        if (cm == null) return;
        try
        {
            cm.NextBehavior.EnablingRule = MediaCommandEnablingRule.Always;
            cm.PreviousBehavior.EnablingRule = MediaCommandEnablingRule.Always;
        }
        catch { }
        InvokeAdd(cm, "add_PlayReceived", new TypedEventHandler<MediaPlaybackCommandManager, MediaPlaybackCommandManagerPlayReceivedEventArgs>((s, e) => EmitAction("Play")));
        InvokeAdd(cm, "add_PauseReceived", new TypedEventHandler<MediaPlaybackCommandManager, MediaPlaybackCommandManagerPauseReceivedEventArgs>((s, e) => EmitAction("Pause")));
        InvokeAdd(cm, "add_NextReceived", new TypedEventHandler<MediaPlaybackCommandManager, MediaPlaybackCommandManagerNextReceivedEventArgs>((s, e) => EmitAction("Next")));
        InvokeAdd(cm, "add_PreviousReceived", new TypedEventHandler<MediaPlaybackCommandManager, MediaPlaybackCommandManagerPreviousReceivedEventArgs>((s, e) => EmitAction("Previous")));
        InvokeAdd(cm, "add_PositionReceived", new TypedEventHandler<MediaPlaybackCommandManager, MediaPlaybackCommandManagerPositionReceivedEventArgs>(OnCmdPosition));
    }

    private static void OnCmdPosition(MediaPlaybackCommandManager sender, MediaPlaybackCommandManagerPositionReceivedEventArgs args)
    {
        EmitSeek((long)args.Position.TotalMilliseconds);
    }

    private static long _lastSeekTicks;
    private static long _lastSeekMs = -1;

    private static void EmitSeek(long ms)
    {
        long now = Environment.TickCount;
        if (ms == _lastSeekMs && now - _lastSeekTicks < 500) return;
        _lastSeekMs = ms;
        _lastSeekTicks = now;
        Emit("{\"event\":\"seek\",\"positionMs\":" + ms + "}");
    }

    private static long _lastActionTicks;
    private static string _lastAction;

    private static void EmitAction(string action)
    {
        long now = Environment.TickCount;
        if (action == _lastAction && now - _lastActionTicks < 500) return;
        _lastAction = action;
        _lastActionTicks = now;
        Emit("{\"event\":\"button\",\"button\":" + JsonEncode(action) + "}");
    }

    private static void OnSeek(SystemMediaTransportControls sender, PlaybackPositionChangeRequestedEventArgs args)
    {
        EmitSeek((long)args.RequestedPlaybackPosition.TotalMilliseconds);
    }

    private static void OnShuffle(SystemMediaTransportControls sender, ShuffleEnabledChangeRequestedEventArgs args)
    {
        Emit("{\"event\":\"shuffle\",\"enabled\":" + (args.RequestedShuffleEnabled ? "true" : "false") + "}");
    }

    private static void OnRepeat(SystemMediaTransportControls sender, AutoRepeatModeChangeRequestedEventArgs args)
    {
        Emit("{\"event\":\"repeat\",\"mode\":" + JsonEncode(args.RequestedAutoRepeatMode.ToString()) + "}");
    }

    private static void Shutdown()
    {
        _stopping = true;
        try
        {
            if (_player != null)
            {
                _player.Pause();
                _player.Dispose();
                _player = null;
            }
        }
        catch { }
    }

    private static T Await<T>(IAsyncOperation<T> op)
    {
        var done = new ManualResetEventSlim();
        op.Completed = (info, status) => done.Set();
        if (!done.Wait(3000)) throw new TimeoutException("async operation timeout");
        return op.GetResults();
    }

    private static string GetString(Dictionary<string, object> d, string key)
    {
        object v;
        return d.TryGetValue(key, out v) && v != null ? Convert.ToString(v) : null;
    }

    private static bool GetBool(Dictionary<string, object> d, string key)
    {
        object v;
        if (!d.TryGetValue(key, out v) || v == null) return false;
        if (v is bool) return (bool)v;
        bool b;
        return bool.TryParse(Convert.ToString(v), out b) && b;
    }

    private static double GetDouble(Dictionary<string, object> d, string key, double fallback)
    {
        object v;
        if (!d.TryGetValue(key, out v) || v == null) return fallback;
        try { return Convert.ToDouble(v); } catch { return fallback; }
    }

    private static void Emit(string json)
    {
        lock (OutLock)
        {
            Console.Out.WriteLine(json);
            Console.Out.Flush();
        }
    }

    private static string JsonEncode(string s)
    {
        if (s == null) return "null";
        var sb = new StringBuilder("\"");
        foreach (char c in s)
        {
            switch (c)
            {
                case '"': sb.Append("\\\""); break;
                case '\\': sb.Append("\\\\"); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                default:
                    if (c < ' ') sb.Append("\\u").Append(((int)c).ToString("x4"));
                    else sb.Append(c);
                    break;
            }
        }
        sb.Append('"');
        return sb.ToString();
    }
}
