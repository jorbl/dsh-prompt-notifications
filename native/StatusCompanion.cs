// StatusCompanion.cs — native Windows helper for the DSH prompt-notifications plugin.
//
// The Host spawns:  status-companion.exe --parent-pid <electron-main-pid> --assets <absolute assets dir>
//
// It reads NDJSON state commands on stdin and drives the taskbar-pill overlay described in
// TaskbarPill.cs: a tiny click-through window over the Windows 11 running pill under
// DeepSeek Harness's taskbar icon.
//   running   -> blue pill with a slight breathing glow (10 frames, 2 s loop, never scrolling)
//   awaiting  -> amber pill
//   error     -> red pill
//   completed -> green pill (same shape as the others)
// There is no badge glyph, no native progress line, no status card, and no focus gating:
// the status is shown whether DSH is focused or in the background. Diagnostics go to stderr
// only. Build with native/build.ps1 (built-in .NET Framework 4.x csc, C# 5 syntax only).
//
// Threading: single STA UI thread owns the COM taskbar object. A background thread only
// reads stdin into a ConcurrentQueue; the main loop drains it, advances the running glow
// frame, and updates the overlay when needed.

using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace PromptNotifications.Native
{
    internal enum StatusKind
    {
        Idle = 0,
        Running = 1,
        Awaiting = 2,
        Error = 3,
        Completed = 4,
    }

    // ------------------------------------------------------------------------------------
    // Diagnostics (stderr only).
    // ------------------------------------------------------------------------------------

    internal static class Diagnostics
    {
        private static readonly object Gate = new object();
        private static readonly HashSet<string> OnceKeys = new HashSet<string>();
        private static TextWriter writer;

        public static void Init(TextWriter target)
        {
            lock (Gate) { writer = target; }
        }

        public static void Write(string message)
        {
            lock (Gate)
            {
                if (writer == null) return;
                try
                {
                    writer.Write("[companion " + DateTime.Now.ToString("HH:mm:ss.fff", CultureInfo.InvariantCulture) + "] " + message + "\n");
                    writer.Flush();
                }
                catch
                {
                    // stderr is a diagnostic pipe; never let it affect the helper.
                }
            }
        }

        public static void WriteOnce(string key, string message)
        {
            bool first;
            lock (Gate)
            {
                first = OnceKeys.Add(key ?? message ?? "");
            }
            if (first) Write(message);
        }
    }

    // ------------------------------------------------------------------------------------
    // Win32 interop.
    // ------------------------------------------------------------------------------------

    internal static class NativeMethods
    {
        internal delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [StructLayout(LayoutKind.Sequential)]
        internal struct RECT
        {
            public int Left;
            public int Top;
            public int Right;
            public int Bottom;
        }

        internal const int GW_OWNER = 4;
        internal const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
        internal const uint SYNCHRONIZE = 0x00100000;
        internal const uint WAIT_OBJECT_0 = 0x00000000;

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        internal static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        internal static extern int GetClassName(IntPtr hWnd, StringBuilder className, int maxCount);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        internal static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);

        [DllImport("user32.dll")]
        internal static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        internal static extern bool IsWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        internal static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        internal static extern bool IsIconic(IntPtr hWnd);

        [DllImport("user32.dll")]
        internal static extern IntPtr GetWindow(IntPtr hWnd, int command);

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        internal static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern IntPtr OpenProcess(uint desiredAccess, [MarshalAs(UnmanagedType.Bool)] bool inheritHandle, uint processId);

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        internal static extern bool CloseHandle(IntPtr handle);

        [DllImport("ole32.dll")]
        internal static extern int OleInitialize(IntPtr reserved);

        [DllImport("ole32.dll")]
        internal static extern void OleUninitialize();
    }

    // ------------------------------------------------------------------------------------
    // ITaskbarList3 (full vtable order through SetThumbnailClip). [PreserveSig] keeps every
    // call exception-free so a shell failure can be logged once and never crashes the helper.
    // It is used only for the hover tooltip and to clear stale badge/progress state inherited
    // from an older helper; the visible status is drawn by TaskbarPill.cs.
    // ------------------------------------------------------------------------------------

    [ComImport]
    [Guid("EA1AFB91-9E28-4B86-90E9-9E9F8A5EEFAF")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface ITaskbarList3
    {
        [PreserveSig] int HrInit();
        [PreserveSig] int AddTab(IntPtr hwnd);
        [PreserveSig] int DeleteTab(IntPtr hwnd);
        [PreserveSig] int ActivateTab(IntPtr hwnd);
        [PreserveSig] int SetActiveAlt(IntPtr hwnd);
        [PreserveSig] int MarkFullscreenWindow(IntPtr hwnd, [MarshalAs(UnmanagedType.Bool)] bool fullscreen);
        [PreserveSig] int SetProgressValue(IntPtr hwnd, ulong completed, ulong total);
        [PreserveSig] int SetProgressState(IntPtr hwnd, int flags);
        [PreserveSig] int RegisterTab(IntPtr hwndTab, IntPtr hwndMDI);
        [PreserveSig] int UnregisterTab(IntPtr hwndTab);
        [PreserveSig] int SetTabOrder(IntPtr hwndTab, IntPtr hwndInsertBefore);
        [PreserveSig] int SetTabActive(IntPtr hwndTab, IntPtr hwndMDI, uint reserved);
        [PreserveSig] int ThumbBarAddButtons(IntPtr hwnd, uint count, IntPtr buttons);
        [PreserveSig] int ThumbBarUpdateButtons(IntPtr hwnd, uint count, IntPtr buttons);
        [PreserveSig] int ThumbBarSetImageList(IntPtr hwnd, IntPtr imageList);
        [PreserveSig] int SetOverlayIcon(IntPtr hwnd, IntPtr icon, [MarshalAs(UnmanagedType.LPWStr)] string description);
        [PreserveSig] int SetThumbnailTooltip(IntPtr hwnd, [MarshalAs(UnmanagedType.LPWStr)] string tip);
        [PreserveSig] int SetThumbnailClip(IntPtr hwnd, IntPtr clip);
    }

    [ComImport]
    [Guid("56FDF344-FD6D-11d0-958A-006097C9A090")]
    internal class TaskbarList
    {
    }

    // ------------------------------------------------------------------------------------
    // Status model. All Host strings are sanitized/bounded here.
    // ------------------------------------------------------------------------------------

    internal sealed class StatusInfo
    {
        public StatusKind Kind;
        public string Status;
        public string Title;
        public string StatusLabel;
        public string ShortLabel;
        public string Detail;
        public string DetailText;
        public string TooltipText;
        public string OverlayDescription;
        public int More;
        public long Seq;
        public bool HasSeq;
        public string Key;

        public bool IsActive
        {
            get { return Kind != StatusKind.Idle; }
        }

        public static StatusInfo Create(StatusKind kind, string rawStatus, string title, string statusLabel, string shortLabel, string detail, int more, long seq, bool hasSeq)
        {
            string fallbackFull;
            switch (kind)
            {
                case StatusKind.Running:
                    fallbackFull = "Running / Thinking";
                    break;
                case StatusKind.Awaiting:
                    fallbackFull = "Awaiting Approval / Prompting";
                    break;
                case StatusKind.Error:
                    fallbackFull = "Blocked / Build Error";
                    break;
                case StatusKind.Completed:
                    fallbackFull = "Task Completed";
                    break;
                default:
                    fallbackFull = "Idle";
                    break;
            }

            string cleanTitle = Clean(title, 300);
            if (cleanTitle.Length == 0) cleanTitle = "DeepSeek Harness";
            string full = Clean(statusLabel, 120);
            if (full.Length == 0) full = fallbackFull;
            string shortLabelClean = Clean(shortLabel, 80);
            if (shortLabelClean.Length == 0) shortLabelClean = full;
            string cleanDetail = Clean(detail, 600);

            string suffix = more > 0 ? "  +" + more.ToString(CultureInfo.InvariantCulture) + " more" : "";
            string detailText = cleanDetail + suffix;
            if (cleanDetail.Length == 0 && more > 0) detailText = "+" + more.ToString(CultureInfo.InvariantCulture) + " more";

            StatusInfo info = new StatusInfo();
            info.Kind = kind;
            info.Status = Clean(rawStatus, 32).ToLowerInvariant();
            if (info.Status.Length == 0)
            {
                switch (kind)
                {
                    case StatusKind.Running: info.Status = "running"; break;
                    case StatusKind.Awaiting: info.Status = "awaiting"; break;
                    case StatusKind.Error: info.Status = "error"; break;
                    case StatusKind.Completed: info.Status = "completed"; break;
                    default: info.Status = "idle"; break;
                }
            }
            info.Title = cleanTitle;
            info.StatusLabel = full;
            info.ShortLabel = shortLabelClean;
            info.Detail = cleanDetail;
            info.DetailText = detailText;
            info.More = more;
            info.Seq = seq;
            info.HasSeq = hasSeq;
            // The overlay accessibility description (and the UIA help text Windows exposes
            // for the taskbar button) is the full state label, never a badge glyph.
            string overlay = "";
            if (kind == StatusKind.Running || kind == StatusKind.Awaiting || kind == StatusKind.Error || kind == StatusKind.Completed)
            {
                overlay = Clean(statusLabel, 120);
                if (overlay.Length == 0) overlay = fallbackFull;
            }
            info.OverlayDescription = overlay;
            string tip = cleanTitle + " \u2014 " + full;
            if (detailText.Length > 0) tip += "\n" + detailText;
            info.TooltipText = Truncate(tip, 255);

            StringBuilder key = new StringBuilder();
            key.Append(kind.ToString()).Append('\n');
            key.Append(cleanTitle).Append('\n');
            key.Append(full).Append('\n');
            key.Append(shortLabelClean).Append('\n');
            key.Append(cleanDetail).Append('\n');
            key.Append(more.ToString(CultureInfo.InvariantCulture)).Append('\n');
            key.Append(hasSeq ? "seq:" + seq.ToString(CultureInfo.InvariantCulture) : "noseq");
            info.Key = key.ToString();
            return info;
        }

        public static StatusInfo Idle()
        {
            return Create(StatusKind.Idle, "idle", "", "", "", "", 0, 0, false);
        }

        // Collapse whitespace/control characters so a title or detail can never inject extra
        // lines into the tooltip or confuse tooltip layout.
        internal static string Clean(string value, int maxLength)
        {
            if (string.IsNullOrEmpty(value)) return "";
            StringBuilder sb = new StringBuilder(Math.Min(value.Length, maxLength + 8));
            bool lastWasSpace = true;
            for (int i = 0; i < value.Length; i++)
            {
                char c = value[i];
                if (c == '\r' || c == '\n' || c == '\t' || c == '\0' || c == ' ' || c == '\u00A0')
                {
                    if (!lastWasSpace)
                    {
                        sb.Append(' ');
                        lastWasSpace = true;
                    }
                    continue;
                }
                if (char.IsControl(c)) continue;
                sb.Append(c);
                lastWasSpace = false;
                if (sb.Length >= maxLength + 8) break;
            }
            string result = sb.ToString().Trim();
            if (result.Length > maxLength) result = Truncate(result, maxLength);
            return result;
        }

        internal static string Truncate(string value, int maxLength)
        {
            if (value == null) return "";
            if (value.Length <= maxLength) return value;
            if (maxLength <= 1) return value.Substring(0, Math.Max(0, maxLength));
            return value.Substring(0, maxLength - 1) + "\u2026";
        }
    }

    // ------------------------------------------------------------------------------------
    // CompanionApp: process lifecycle, protocol, window tracking, overlay updates.
    // ------------------------------------------------------------------------------------

    internal sealed class CompanionApp
    {
        private const string ClassPrefix = "Chrome_WidgetWin_1";
        private const string TitleNeedle = "DeepSeek Harness";
        private const long PollIntervalMs = 100;
        private const long ResolveMissingMs = 400;
        private const long ResolvePresentMs = 2000;

        private readonly ConcurrentQueue<string> inbox = new ConcurrentQueue<string>();
        private readonly Stopwatch clock = new Stopwatch();
        private readonly JavaScriptSerializer serializer = new JavaScriptSerializer();
        private readonly object outLock = new object();
        private readonly HashSet<string> emittedErrors = new HashSet<string>();

        private string assetsDir = "";
        private uint parentPid;
        private TaskbarPillOverlay overlay;
        private StreamWriter outWriter;
        private StreamWriter errWriter;
        private bool outputBroken;
        private bool oleInitialized;

        private volatile bool exiting;
        private bool cleanupDone;
        private int exitCode;
        private long lastPollMs = -10000;
        private long lastResolveMs = -10000;
        private long lastWatchdogMs;
        private IntPtr watchedParentHandle = IntPtr.Zero;

        private StatusInfo state = StatusInfo.Idle();
        private string lastStateKey;

        private IntPtr hwnd = IntPtr.Zero;
        private uint hwndPid;
        private bool lastForeground;

        // ----- entry point -----------------------------------------------------------------

        public int Run(string[] args)
        {
            try
            {
                ParseArguments(args);
                SetupStdio();
                clock.Start();
                serializer.MaxJsonLength = 4 * 1024 * 1024;
                serializer.RecursionLimit = 32;
                PillNative.EnableDpiAwareness();
                int oleHr = NativeMethods.OleInitialize(IntPtr.Zero);
                oleInitialized = oleHr == 0 || oleHr == 1; // S_OK or S_FALSE
                if (!oleInitialized) Diagnostics.Write("OleInitialize returned 0x" + oleHr.ToString("X8"));

                overlay = new TaskbarPillOverlay(assetsDir);

                Diagnostics.Write("started pid=" + Process.GetCurrentProcess().Id + " parentPid=" + parentPid +
                    " assets=" + assetsDir + (Directory.Exists(assetsDir) ? "" : " (directory missing)"));
                ArmWatchdog();
                StartStdinReader();
                Loop();
            }
            catch (Exception ex)
            {
                Diagnostics.Write("fatal: " + ex);
                exitCode = 1;
                try { EmitErrorOnce("fatal:" + ex.GetType().FullName, "Status helper stopped: " + ex.Message); } catch { }
            }
            finally
            {
                Cleanup();
            }
            return exitCode;
        }

        private void ParseArguments(string[] args)
        {
            string assets = null;
            uint pid = 0;
            if (args != null)
            {
                for (int i = 0; i < args.Length; i++)
                {
                    string arg = args[i] ?? "";
                    if (arg == "--parent-pid" && i + 1 < args.Length)
                    {
                        uint.TryParse(args[++i], NumberStyles.Integer, CultureInfo.InvariantCulture, out pid);
                    }
                    else if (arg.StartsWith("--parent-pid=", StringComparison.Ordinal))
                    {
                        uint.TryParse(arg.Substring("--parent-pid=".Length), NumberStyles.Integer, CultureInfo.InvariantCulture, out pid);
                    }
                    else if (arg == "--assets" && i + 1 < args.Length)
                    {
                        assets = args[++i];
                    }
                    else if (arg.StartsWith("--assets=", StringComparison.Ordinal))
                    {
                        assets = arg.Substring("--assets=".Length);
                    }
                }
            }
            parentPid = pid;
            if (string.IsNullOrEmpty(assets))
            {
                try { assets = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "assets"); }
                catch { assets = ""; }
            }
            try { assetsDir = string.IsNullOrEmpty(assets) ? "" : Path.GetFullPath(assets); }
            catch { assetsDir = assets ?? ""; }
        }

        private void SetupStdio()
        {
            try
            {
                Stream stdout = Console.OpenStandardOutput();
                outWriter = stdout != null ? new StreamWriter(stdout, new UTF8Encoding(false), 4096) : new StreamWriter(Stream.Null);
                outWriter.AutoFlush = true;
                outWriter.NewLine = "\n";
            }
            catch (Exception)
            {
                outWriter = new StreamWriter(Stream.Null);
                outWriter.AutoFlush = true;
            }
            try
            {
                Stream stderr = Console.OpenStandardError();
                errWriter = stderr != null ? new StreamWriter(stderr, new UTF8Encoding(false), 2048) : new StreamWriter(Stream.Null);
                errWriter.AutoFlush = true;
                errWriter.NewLine = "\n";
            }
            catch (Exception)
            {
                errWriter = new StreamWriter(Stream.Null);
            }
            Diagnostics.Init(errWriter);
        }

        private void StartStdinReader()
        {
            Thread reader = new Thread(delegate()
            {
                try
                {
                    Stream input = Console.OpenStandardInput();
                    if (input == null)
                    {
                        inbox.Enqueue(null);
                        return;
                    }
                    using (StreamReader sr = new StreamReader(input, new UTF8Encoding(false), false, 8192))
                    {
                        while (true)
                        {
                            string line = sr.ReadLine();
                            if (line == null) break;
                            inbox.Enqueue(line);
                        }
                    }
                }
                catch (Exception ex)
                {
                    Diagnostics.Write("stdin reader ended: " + ex.Message);
                }
                inbox.Enqueue(null);
            });
            reader.IsBackground = true;
            reader.Name = "status-companion-stdin";
            reader.Start();
        }

        private void ArmWatchdog()
        {
            if (parentPid == 0 || parentPid > int.MaxValue) return;
            try
            {
                uint self = (uint)Process.GetCurrentProcess().Id;
                if (parentPid == self) return;
                IntPtr handle = NativeMethods.OpenProcess(
                    NativeMethods.SYNCHRONIZE | NativeMethods.PROCESS_QUERY_LIMITED_INFORMATION, false, parentPid);
                if (handle == IntPtr.Zero)
                {
                    Diagnostics.Write("watchdog: not armed (OpenProcess failed, win32=" + Marshal.GetLastWin32Error() + ")");
                    return;
                }
                if (NativeMethods.WaitForSingleObject(handle, 0) == NativeMethods.WAIT_OBJECT_0)
                {
                    NativeMethods.CloseHandle(handle);
                    Diagnostics.Write("watchdog: parent pid " + parentPid + " is not running; watchdog not armed");
                    return;
                }
                watchedParentHandle = handle;
                Diagnostics.Write("watchdog: armed for parent pid " + parentPid);
            }
            catch (Exception ex)
            {
                Diagnostics.Write("watchdog: not armed (" + ex.Message + ")");
            }
        }

        private void CheckWatchdog(long now)
        {
            if (watchedParentHandle == IntPtr.Zero || now - lastWatchdogMs < 2000) return;
            lastWatchdogMs = now;
            try
            {
                uint wait = NativeMethods.WaitForSingleObject(watchedParentHandle, 0);
                if (wait != NativeMethods.WAIT_OBJECT_0) return;
            }
            catch (Exception ex)
            {
                Diagnostics.Write("watchdog: check failed: " + ex.Message);
                return;
            }
            Diagnostics.Write("watchdog: parent pid " + parentPid + " exited; shutting down");
            exiting = true;
        }

        // ----- protocol output -------------------------------------------------------------

        private void Emit(string json)
        {
            if (json == null) return;
            lock (outLock)
            {
                if (outputBroken || outWriter == null) return;
                try
                {
                    outWriter.Write(json);
                    outWriter.Write('\n');
                    outWriter.Flush();
                }
                catch (Exception ex)
                {
                    outputBroken = true;
                    exiting = true;
                    Diagnostics.Write("stdout write failed (host likely gone): " + ex.Message);
                }
            }
        }

        private void EmitErrorOnce(string key, string message)
        {
            if (string.IsNullOrEmpty(message)) message = "Status helper error";
            if (message.Length > 400) message = message.Substring(0, 399) + "\u2026";
            lock (emittedErrors)
            {
                if (emittedErrors.Count >= 8 || !emittedErrors.Add(key ?? message)) return;
            }
            Dictionary<string, object> payload = new Dictionary<string, object>();
            payload["type"] = "error";
            payload["message"] = message;
            Emit(serializer.Serialize(payload));
        }

        // ----- main loop -------------------------------------------------------------------

        private void Loop()
        {
            int consecutiveErrors = 0;
            while (!exiting)
            {
                bool processed = false;
                try
                {
                    string line;
                    while (!exiting && inbox.TryDequeue(out line))
                    {
                        processed = true;
                        if (line == null)
                        {
                            Diagnostics.Write("stdin EOF");
                            exiting = true;
                            break;
                        }
                        HandleLine(line);
                    }
                    if (exiting) break;

                    long now = clock.ElapsedMilliseconds;
                    CheckWatchdog(now);
                    if (exiting) break;

                    if (now - lastPollMs >= PollIntervalMs)
                    {
                        lastPollMs = now;
                        Update(false);
                    }
                    if (overlay != null) overlay.Pump();
                    consecutiveErrors = 0;
                }
                catch (Exception ex)
                {
                    consecutiveErrors++;
                    Diagnostics.Write("loop error (" + consecutiveErrors + "): " + ex.Message);
                    if (consecutiveErrors <= 3) EmitErrorOnce("loop:" + ex.GetType().FullName, "Status helper loop error: " + ex.Message);
                    if (consecutiveErrors >= 25)
                    {
                        Diagnostics.Write("too many consecutive errors; stopping");
                        exitCode = 1;
                        break;
                    }
                    Thread.Sleep(40);
                }
                if (!processed && !exiting) Thread.Sleep(8);
            }
        }

        private void HandleLine(string line)
        {
            if (string.IsNullOrEmpty(line)) return;
            if (line.Length > 1000000)
            {
                Diagnostics.WriteOnce("line-too-long", "ignoring oversized stdin line (" + line.Length + " chars)");
                return;
            }
            object raw;
            try
            {
                raw = serializer.DeserializeObject(line);
            }
            catch (Exception ex)
            {
                Diagnostics.WriteOnce("bad-json", "ignoring invalid JSON line: " + ex.Message);
                return;
            }
            Dictionary<string, object> obj = raw as Dictionary<string, object>;
            if (obj == null)
            {
                Diagnostics.WriteOnce("not-object", "ignoring non-object JSON command");
                return;
            }
            string type = GetText(obj, "type").Trim().ToLowerInvariant();
            if (type == "shutdown")
            {
                Diagnostics.Write("shutdown command received");
                exiting = true;
                return;
            }
            if (type != "state")
            {
                Diagnostics.WriteOnce("unknown-type:" + type, "ignoring unknown command type: " + type);
                return;
            }

            string rawStatus = GetText(obj, "status");
            StatusKind kind;
            if (!TryParseStatus(rawStatus, out kind))
            {
                Diagnostics.WriteOnce("unknown-status:" + rawStatus.Trim().ToLowerInvariant(), "unknown status '" + rawStatus + "'; treating as error");
                kind = StatusKind.Error;
            }
            string title = GetText(obj, "title");
            string statusLabel = GetText(obj, "statusLabel");
            string shortLabel = GetText(obj, "shortLabel");
            string detail = GetText(obj, "detail");
            int more = 0;
            long seq = 0;
            bool hasSeq = false;
            object value;
            if (obj.TryGetValue("more", out value) && value != null)
            {
                long parsedMore;
                if (TryToLong(value, out parsedMore))
                {
                    if (parsedMore < 0) parsedMore = 0;
                    if (parsedMore > 99999) parsedMore = 99999;
                    more = (int)parsedMore;
                }
            }
            if (obj.TryGetValue("seq", out value) && value != null)
            {
                hasSeq = TryToLong(value, out seq);
            }

            StatusInfo next = StatusInfo.Create(kind, rawStatus, title, statusLabel, shortLabel, detail, more, seq, hasSeq);
            bool changed = lastStateKey == null || next.Key != lastStateKey;
            state = next;
            if (changed) lastStateKey = next.Key;
            // Diagnostics record lengths/status only, never the Session title or detail.
            Diagnostics.Write("state " + next.Status + " kind=" + next.Kind + " label=\"" + next.ShortLabel + "\" titleLen=" + next.Title.Length + " detailLen=" + next.DetailText.Length +
                " more=" + next.More + (hasSeq ? " seq=" + seq : "") + (changed ? " (changed)" : " (re-sent)"));
            Update(true);
        }

        private static bool TryParseStatus(string raw, out StatusKind kind)
        {
            string s = (raw ?? "").Trim().ToLowerInvariant();
            switch (s)
            {
                case "idle": kind = StatusKind.Idle; return true;
                case "running": kind = StatusKind.Running; return true;
                case "awaiting": kind = StatusKind.Awaiting; return true;
                case "error": kind = StatusKind.Error; return true;
                case "completed": kind = StatusKind.Completed; return true;
                default: kind = StatusKind.Error; return false;
            }
        }

        private static string GetText(Dictionary<string, object> obj, string key)
        {
            object value;
            if (!obj.TryGetValue(key, out value) || value == null) return "";
            string s = value as string;
            if (s != null) return s;
            try { return Convert.ToString(value, CultureInfo.InvariantCulture) ?? ""; }
            catch { return ""; }
        }

        private static bool TryToLong(object value, out long result)
        {
            result = 0;
            if (value == null) return false;
            try
            {
                if (value is int) { result = (int)value; return true; }
                if (value is long) { result = (long)value; return true; }
                if (value is short) { result = (short)value; return true; }
                if (value is byte) { result = (byte)value; return true; }
                if (value is decimal) { result = (long)(decimal)value; return true; }
                if (value is double) { result = (long)(double)value; return true; }
                if (value is float) { result = (long)(float)value; return true; }
                string s = value as string;
                if (s != null) return long.TryParse(s.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out result);
                result = Convert.ToInt64(value, CultureInfo.InvariantCulture);
                return true;
            }
            catch
            {
                result = 0;
                return false;
            }
        }

        // ----- window tracking and overlay sync --------------------------------------------

        private void Update(bool stateDelivery)
        {
            long now = clock.ElapsedMilliseconds;

            // Validate the current target quickly, then (re)enumerate on a schedule or at once
            // for a fresh state command / when no window is known yet.
            if (hwnd != IntPtr.Zero && !IsUsableWindow(hwnd)) LoseWindow("window is no longer valid");
            long resolveEvery = hwnd == IntPtr.Zero ? ResolveMissingMs : ResolvePresentMs;
            bool resolveDue = stateDelivery || now - lastResolveMs >= resolveEvery;
            if (resolveDue)
            {
                lastResolveMs = now;
                IntPtr best;
                uint bestPid;
                if (TryFindBestWindow(out best, out bestPid) && best != hwnd)
                {
                    if (hwnd != IntPtr.Zero && !IsUsableWindow(hwnd)) LoseWindow("window is no longer valid");
                    SetWindow(best, bestPid);
                }
            }

            try
            {
                bool foreground = false;
                if (hwnd != IntPtr.Zero)
                {
                    foreground = PillNative.IsWindowVisible(hwnd) && !NativeMethods.IsIconic(hwnd) &&
                        PillNative.GetForegroundWindow() == hwnd;
                    if (foreground)
                    {
                        if (!lastForeground)
                        {
                            lastForeground = true;
                            Emit("{\"type\":\"foreground\"}");
                            Diagnostics.Write("foreground hwnd=0x" + hwnd.ToString("X"));
                        }
                    }
                    else if (lastForeground)
                    {
                        lastForeground = false;
                        Emit("{\"type\":\"background\"}");
                        Diagnostics.Write("background hwnd=0x" + hwnd.ToString("X"));
                    }
                }
                else if (lastForeground)
                {
                    lastForeground = false;
                    Emit("{\"type\":\"background\"}");
                    Diagnostics.Write("background (no window)");
                }

                overlay.Apply(hwnd, state, stateDelivery, now);
            }
            catch (Exception ex)
            {
                Diagnostics.Write("taskbar pill update failed: " + ex.Message);
                EmitErrorOnce("taskbar-sync", "Taskbar pill update failed: " + ex.Message);
            }
        }

        private void SetWindow(IntPtr newHwnd, uint newPid)
        {
            hwnd = newHwnd;
            hwndPid = newPid;
            Emit("{\"type\":\"ready\",\"hasWindow\":true}");
            StringBuilder cls = new StringBuilder(256);
            NativeMethods.GetClassName(newHwnd, cls, cls.Capacity);
            StringBuilder title = new StringBuilder(512);
            NativeMethods.GetWindowText(newHwnd, title, title.Capacity);
            Diagnostics.Write("window resolved hwnd=0x" + newHwnd.ToString("X") + " pid=" + newPid + " class=" + cls.ToString() +
                " titleLen=" + title.Length + " " + (newPid == parentPid ? "(parent-pid match)" : "(title/class fallback)"));
        }

        private void LoseWindow(string reason)
        {
            if (hwnd == IntPtr.Zero) return;
            IntPtr old = hwnd;
            hwnd = IntPtr.Zero;
            hwndPid = 0;
            Diagnostics.Write("window lost (" + reason + "): hwnd=0x" + old.ToString("X"));
        }

        private bool IsUsableWindow(IntPtr handle)
        {
            if (handle == IntPtr.Zero || !NativeMethods.IsWindow(handle)) return false;
            StringBuilder cls = new StringBuilder(256);
            if (NativeMethods.GetClassName(handle, cls, cls.Capacity) <= 0) return false;
            if (cls.ToString().IndexOf(ClassPrefix, StringComparison.Ordinal) != 0) return false;
            if (NativeMethods.GetWindow(handle, NativeMethods.GW_OWNER) != IntPtr.Zero) return false;
            return true;
        }

        /// <summary>
        /// Finds the DSH main window. Candidates must be unowned top-level Chrome_WidgetWin_1
        /// windows whose title contains "DeepSeek Harness". When a non-zero --parent-pid hint
        /// is available, only windows owned by that exact PID are eligible. Among eligible
        /// windows the best visible, non-minimized, largest one wins.
        /// </summary>
        private bool TryFindBestWindow(out IntPtr bestHwnd, out uint bestPid)
        {
            bestHwnd = IntPtr.Zero;
            bestPid = 0;
            List<Candidate> candidates = new List<Candidate>();
            uint selfPid = (uint)Process.GetCurrentProcess().Id;

            NativeMethods.EnumWindows(delegate(IntPtr h, IntPtr lParam)
            {
                try
                {
                    if (h == IntPtr.Zero) return true;
                    uint pid;
                    NativeMethods.GetWindowThreadProcessId(h, out pid);
                    if (pid == 0 || pid == selfPid) return true;
                    if (NativeMethods.GetWindow(h, NativeMethods.GW_OWNER) != IntPtr.Zero) return true;
                    StringBuilder cls = new StringBuilder(256);
                    if (NativeMethods.GetClassName(h, cls, cls.Capacity) <= 0) return true;
                    if (cls.ToString().IndexOf(ClassPrefix, StringComparison.Ordinal) != 0) return true;
                    StringBuilder title = new StringBuilder(1024);
                    if (NativeMethods.GetWindowText(h, title, title.Capacity) <= 0) return true;
                    if (title.ToString().IndexOf(TitleNeedle, StringComparison.OrdinalIgnoreCase) < 0) return true;
                    bool visible = NativeMethods.IsWindowVisible(h);
                    bool iconic = NativeMethods.IsIconic(h);
                    long area = 0;
                    NativeMethods.RECT rect;
                    if (NativeMethods.GetWindowRect(h, out rect))
                    {
                        long width = Math.Max(0, rect.Right - rect.Left);
                        long height = Math.Max(0, rect.Bottom - rect.Top);
                        area = width * height;
                    }
                    Candidate candidate = new Candidate();
                    candidate.Hwnd = h;
                    candidate.Pid = pid;
                    candidate.Visible = visible;
                    candidate.Iconic = iconic;
                    candidate.Area = area;
                    candidate.Title = title.ToString();
                    candidates.Add(candidate);
                }
                catch
                {
                    // One odd window must never abort enumeration.
                }
                return true;
            }, IntPtr.Zero);

            if (candidates.Count == 0) return false;

            List<Candidate> pool = candidates;
            if (parentPid != 0)
            {
                List<Candidate> matches = new List<Candidate>();
                for (int i = 0; i < candidates.Count; i++)
                {
                    if (candidates[i].Pid == parentPid) matches.Add(candidates[i]);
                }
                if (matches.Count == 0) return false;
                pool = matches;
            }

            Candidate best = null;
            int bestTier = -1;
            for (int i = 0; i < pool.Count; i++)
            {
                Candidate c = pool[i];
                int tier = c.Visible ? (c.Iconic ? 1 : 2) : 0;
                if (best == null || tier > bestTier || (tier == bestTier && c.Area > best.Area))
                {
                    best = c;
                    bestTier = tier;
                }
            }
            if (best == null) return false;
            bestHwnd = best.Hwnd;
            bestPid = best.Pid;
            return true;
        }

        private sealed class Candidate
        {
            public IntPtr Hwnd;
            public uint Pid;
            public bool Visible;
            public bool Iconic;
            public long Area;
            public string Title;
        }

        // ----- cleanup ---------------------------------------------------------------------

        private void Cleanup()
        {
            if (cleanupDone) return;
            cleanupDone = true;
            exiting = true;
            Diagnostics.Write("cleanup: begin");
            try
            {
                if (watchedParentHandle != IntPtr.Zero)
                {
                    NativeMethods.CloseHandle(watchedParentHandle);
                    watchedParentHandle = IntPtr.Zero;
                }
            }
            catch (Exception ex) { Diagnostics.Write("cleanup: watchdog handle: " + ex.Message); }
            try
            {
                if (overlay != null)
                {
                    overlay.Shutdown();
                    overlay = null;
                }
            }
            catch (Exception ex) { Diagnostics.Write("cleanup: taskbar overlay: " + ex.Message); }
            if (oleInitialized)
            {
                try { NativeMethods.OleUninitialize(); } catch { }
                oleInitialized = false;
            }
            lock (outLock)
            {
                try { if (outWriter != null) outWriter.Flush(); }
                catch { }
            }
            Diagnostics.Write("cleanup: complete exitCode=" + exitCode);
        }
    }

    internal static class Program
    {
        [STAThread]
        private static int Main(string[] args)
        {
            CompanionApp app = new CompanionApp();
            return app.Run(args);
        }
    }
}
