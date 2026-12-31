// TaskbarPill.cs — taskbar running-pill overlay for the DSH prompt-notifications plugin.
//
// Windows 11 draws the active-app running pill under a taskbar icon itself and exposes no
// public API to recolor or replace it. This helper therefore draws a tiny click-through,
// non-activating layered window over the exact pill location under the DSH taskbar icon:
// it samples the taskbar button background, covers the system pill with a matching
// capsule, and paints the status properly (blue breathing pill, amber pill, red pill, or a
// green pill of the same shape). The window is hidden whenever the taskbar button is absent (full-screen
// app, hidden window, hidden taskbar) or the overlay is disabled.
//
// The taskbar button rectangle comes from Windows UI Automation (the taskbar button's
// automation name contains "DeepSeek Harness"). Geometry is calibrated to the Windows 11
// taskbar: a 44 x 48 logical-px button, pill 16 x 3 logical px, 5 px bottom margin,
// centered under the icon. It works at any DPI scale by scaling from the button height.

using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Automation;

namespace PromptNotifications.Native
{
    internal static class PillLayout
    {
        public const int SpriteLogicalWidth = 28;
        public const int SpriteLogicalHeight = 12;
        public const float PillLogicalWidth = 16f;
        public const float PillLogicalHeight = 3f;
        public const float PillBottomMarginLogical = 5f;
        public const float CoverLogicalWidth = 20f;
        public const float CoverLogicalHeight = 5f;
        public const float TaskbarButtonLogicalHeight = 48f;
        public const int RunningFrameCount = 10;
        public const int RunningFrameMs = 200;
    }

    // ------------------------------------------------------------------------------------
    // Sprite store (transparent 28x12 logical px PNGs at 8x).
    // ------------------------------------------------------------------------------------

    internal sealed class PillSpriteStore : IDisposable
    {
        private readonly string directory;
        private readonly Dictionary<string, Bitmap> cache = new Dictionary<string, Bitmap>();
        private readonly HashSet<string> reported = new HashSet<string>();
        private readonly object gate = new object();

        public PillSpriteStore(string assetsDirectory)
        {
            directory = assetsDirectory ?? "";
        }

        public Bitmap Get(StatusKind kind, int frame)
        {
            if (kind == StatusKind.Idle) return null;
            string name;
            switch (kind)
            {
                case StatusKind.Running:
                    int f = frame % PillLayout.RunningFrameCount;
                    if (f < 0) f = 0;
                    name = "pill-running-" + f.ToString(System.Globalization.CultureInfo.InvariantCulture) + ".png";
                    break;
                case StatusKind.Awaiting: name = "pill-awaiting.png"; break;
                case StatusKind.Error: name = "pill-error.png"; break;
                case StatusKind.Completed: name = "pill-completed.png"; break;
                default: return null;
            }
            lock (gate)
            {
                Bitmap existing;
                if (cache.TryGetValue(name, out existing)) return existing;
                string path = Path.Combine(directory, name);
                Bitmap loaded = LoadPng(path);
                if (loaded != null) cache[name] = loaded;
                return loaded;
            }
        }

        private Bitmap LoadPng(string path)
        {
            try
            {
                if (!File.Exists(path))
                {
                    ReportOnce("missing-sprite:" + path, "missing pill sprite: " + path);
                    return null;
                }
                byte[] bytes = File.ReadAllBytes(path);
                using (MemoryStream stream = new MemoryStream(bytes))
                using (Image raw = Image.FromStream(stream))
                {
                    Bitmap copy = new Bitmap(raw.Width, raw.Height, PixelFormat.Format32bppArgb);
                    using (Graphics g = Graphics.FromImage(copy))
                    {
                        g.CompositingMode = CompositingMode.SourceCopy;
                        g.DrawImage(raw, new Rectangle(0, 0, raw.Width, raw.Height), 0, 0, raw.Width, raw.Height, GraphicsUnit.Pixel);
                    }
                    return copy;
                }
            }
            catch (Exception ex)
            {
                ReportOnce("sprite-error:" + path, "cannot load pill sprite " + path + ": " + ex.Message);
                return null;
            }
        }

        private void ReportOnce(string key, string message)
        {
            bool first;
            lock (gate) { first = reported.Add(key); }
            if (first) Diagnostics.Write("assets: " + message);
        }

        public void Dispose()
        {
            lock (gate)
            {
                foreach (KeyValuePair<string, Bitmap> pair in cache)
                {
                    if (pair.Value != null) { try { pair.Value.Dispose(); } catch { } }
                }
                cache.Clear();
            }
        }
    }

    // ------------------------------------------------------------------------------------
    // Finds DSH's taskbar button with UI Automation and exposes its physical rectangle.
    // ------------------------------------------------------------------------------------

    internal sealed class TaskbarButtonLocator
    {
        private AutomationElement button;
        private IntPtr trayHwnd = IntPtr.Zero;
        private long lastFindMs = -10000;
        private long lastRectMs = -10000;
        private Rectangle cachedRect;
        private float cachedScale = 1f;
        private bool cachedValid;
        private bool loggedError;
        private bool lastLoggedFound;
        private bool findLoggedOnce;

        public IntPtr TrayHwnd
        {
            get { return trayHwnd; }
        }

        public bool TryGetButton(long nowMs, out Rectangle bounds, out float scale)
        {
            bounds = Rectangle.Empty;
            scale = 1f;

            if (button == null)
            {
                if (nowMs - lastFindMs >= 800) Find(nowMs);
                if (button == null) return false;
                cachedValid = false;
            }

            if (cachedValid && nowMs - lastRectMs < 200)
            {
                if (!IsTaskbarVisible() || IsPillAreaOccluded(cachedRect, cachedScale)) return false;
                bounds = cachedRect;
                scale = cachedScale;
                return true;
            }
            lastRectMs = nowMs;
            try
            {
                if (button.Current.IsOffscreen)
                {
                    button = null;
                    cachedValid = false;
                    return false;
                }
                System.Windows.Rect r = button.Current.BoundingRectangle;
                if (r.IsEmpty || r.Width < 4 || r.Height < 4)
                {
                    button = null;
                    cachedValid = false;
                    return false;
                }
                int x = (int)Math.Round(r.Left);
                int y = (int)Math.Round(r.Top);
                int w = (int)Math.Round(r.Width);
                int h = (int)Math.Round(r.Height);
                if (!IntersectsVirtualScreen(x, y, w, h))
                {
                    cachedValid = false;
                    return false;
                }
                float s = h / PillLayout.TaskbarButtonLogicalHeight;
                if (s < 0.5f || s > 4f) s = 1f;
                cachedRect = new Rectangle(x, y, w, h);
                cachedScale = s;
                cachedValid = true;
                if (!IsTaskbarVisible() || IsPillAreaOccluded(cachedRect, cachedScale)) return false;
                bounds = cachedRect;
                scale = cachedScale;
                return true;
            }
            catch (Exception)
            {
                button = null;
                cachedValid = false;
                return false;
            }
        }

        private bool IsTaskbarVisible()
        {
            IntPtr tray = trayHwnd;
            if (tray == IntPtr.Zero) tray = PillNative.FindWindow("Shell_TrayWnd", null);
            if (tray == IntPtr.Zero) return true;
            return PillNative.IsWindowVisible(tray);
        }

        private bool IsPillAreaOccluded(Rectangle button, float scale)
        {
            IntPtr fg = PillNative.GetForegroundWindow();
            if (fg == IntPtr.Zero) return false;
            int cx = button.Left + button.Width / 2;
            int cy = (int)Math.Round(button.Bottom - 6.5f * scale);
            int halfW = (int)Math.Ceiling(14f * scale);
            int halfH = (int)Math.Ceiling(6f * scale);
            PillNative.RECT fr;
            if (!PillNative.GetWindowRect(fg, out fr)) return false;
            bool overlaps = fr.Right > cx - halfW && fr.Left < cx + halfW &&
                fr.Bottom > cy - halfH && fr.Top < cy + halfH;
            if (!overlaps) return false;
            // Clicking the taskbar can briefly make the taskbar itself foreground; that must
            // not hide the status pill.
            IntPtr tray = trayHwnd != IntPtr.Zero ? trayHwnd : PillNative.FindWindow("Shell_TrayWnd", null);
            if (fg == tray) return false;
            return true;
        }

        private void Find(long nowMs)
        {
            lastFindMs = nowMs;
            button = null;
            trayHwnd = IntPtr.Zero;
            int trayCount = 0;
            int buttonCount = 0;
            try
            {
                AutomationElement root = AutomationElement.RootElement;
                if (root == null) return;
                AutomationElementCollection tops = root.FindAll(TreeScope.Children, Condition.TrueCondition);
                foreach (AutomationElement top in tops)
                {
                    try
                    {
                        string cls = top.Current.ClassName ?? "";
                        if (cls.IndexOf("TrayWnd", StringComparison.OrdinalIgnoreCase) < 0) continue;
                        trayCount++;
                        AutomationElementCollection elements = top.FindAll(TreeScope.Descendants, Condition.TrueCondition);
                        foreach (AutomationElement el in elements)
                        {
                            try
                            {
                                if (el.Current.ControlType != ControlType.Button) continue;
                                buttonCount++;
                                string name = el.Current.Name ?? "";
                                if (name.IndexOf("DeepSeek Harness", StringComparison.OrdinalIgnoreCase) < 0) continue;
                                string autoId = el.Current.AutomationId ?? "";
                                if (autoId.Length > 0 && autoId.IndexOf("Appid:", StringComparison.OrdinalIgnoreCase) != 0) continue;
                                if (el.Current.IsOffscreen) continue;
                                button = el;
                                int hwnd = top.Current.NativeWindowHandle;
                                trayHwnd = hwnd != 0 ? new IntPtr(hwnd) : IntPtr.Zero;
                                if (!lastLoggedFound)
                                {
                                    lastLoggedFound = true;
                                    Diagnostics.Write("taskbar locator: found DSH button trayHwnd=0x" + trayHwnd.ToInt64().ToString("X") + " rect=" + el.Current.BoundingRectangle);
                                }
                                return;
                            }
                            catch (Exception) { }
                        }
                    }
                    catch (Exception) { }
                }
            }
            catch (Exception ex)
            {
                if (!loggedError)
                {
                    loggedError = true;
                    Diagnostics.Write("taskbar locator: UI Automation unavailable: " + ex.Message);
                }
            }
            if (!lastLoggedFound && !findLoggedOnce)
            {
                findLoggedOnce = true;
                Diagnostics.Write("taskbar locator: no DSH taskbar button yet (trays=" + trayCount + " buttons=" + buttonCount + ")");
            }
        }

        private static bool IntersectsVirtualScreen(int x, int y, int w, int h)
        {
            try
            {
                int vx = PillNative.GetSystemMetrics(76);
                int vy = PillNative.GetSystemMetrics(77);
                int vw = PillNative.GetSystemMetrics(78);
                int vh = PillNative.GetSystemMetrics(79);
                if (vw <= 0 || vh <= 0) return true;
                return x + w > vx && x < vx + vw && y + h > vy && y < vy + vh;
            }
            catch
            {
                return true;
            }
        }
    }

    // ------------------------------------------------------------------------------------
    // Native helpers for the layered pill window.
    // ------------------------------------------------------------------------------------

    internal static class PillNative
    {
        public delegate IntPtr WndProcDelegate(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

        [StructLayout(LayoutKind.Sequential)]
        public struct POINT { public int X; public int Y; }

        [StructLayout(LayoutKind.Sequential)]
        public struct SIZE { public int cx; public int cy; }

        [StructLayout(LayoutKind.Sequential, Pack = 1)]
        public struct BLENDFUNCTION
        {
            public byte BlendOp;
            public byte BlendFlags;
            public byte SourceConstantAlpha;
            public byte AlphaFormat;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

        [StructLayout(LayoutKind.Sequential)]
        public struct MSG
        {
            public IntPtr hwnd;
            public uint message;
            public IntPtr wParam;
            public IntPtr lParam;
            public uint time;
            public POINT pt;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        public struct WNDCLASSEX
        {
            public uint cbSize;
            public uint style;
            public PillNative.WndProcDelegate lpfnWndProc;
            public int cbClsExtra;
            public int cbWndExtra;
            public IntPtr hInstance;
            public IntPtr hIcon;
            public IntPtr hCursor;
            public IntPtr hbrBackground;
            [MarshalAs(UnmanagedType.LPWStr)] public string lpszMenuName;
            [MarshalAs(UnmanagedType.LPWStr)] public string lpszClassName;
            public IntPtr hIconSm;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct BITMAPINFOHEADER
        {
            public uint biSize;
            public int biWidth;
            public int biHeight;
            public ushort biPlanes;
            public ushort biBitCount;
            public uint biCompression;
            public uint biSizeImage;
            public int biXPelsPerMeter;
            public int biYPelsPerMeter;
            public uint biClrUsed;
            public uint biClrImportant;
        }

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern ushort RegisterClassEx(ref WNDCLASSEX wc);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern IntPtr CreateWindowEx(uint exStyle, string className, string windowName, uint style,
            int x, int y, int width, int height, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr param);

        [DllImport("user32.dll")] public static extern bool DestroyWindow(IntPtr hWnd);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool SetWindowText(IntPtr hWnd, string text);
        [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int cmd);
        [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
        [DllImport("user32.dll")] public static extern bool ValidateRect(IntPtr hWnd, IntPtr rect);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr DefWindowProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string cls, string title);
        [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
        [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
        [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdc, uint flags);
        [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
        [DllImport("user32.dll")] public static extern bool PeekMessage(out MSG msg, IntPtr hWnd, uint min, uint max, uint remove);
        [DllImport("user32.dll")] public static extern bool TranslateMessage(ref MSG msg);
        [DllImport("user32.dll")] public static extern IntPtr DispatchMessage(ref MSG msg);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr GetModuleHandle(string name);

        [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr hWnd);
        [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr hWnd, IntPtr hdc);
        [DllImport("user32.dll")] public static extern IntPtr UpdateLayeredWindow(IntPtr hWnd, IntPtr hdcDst,
            ref POINT pptDst, ref SIZE psize, IntPtr hdcSrc, ref POINT pptSrc, uint crKey, ref BLENDFUNCTION pblend, uint flags);
        [DllImport("gdi32.dll")] public static extern IntPtr CreateCompatibleDC(IntPtr hdc);
        [DllImport("gdi32.dll")] public static extern IntPtr CreateDIBSection(IntPtr hdc, ref BITMAPINFOHEADER bmi, uint usage, out IntPtr bits, IntPtr section, uint offset);
        [DllImport("gdi32.dll")] public static extern IntPtr SelectObject(IntPtr hdc, IntPtr obj);
        [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr obj);
        [DllImport("gdi32.dll")] public static extern bool DeleteDC(IntPtr hdc);

        [DllImport("user32.dll", SetLastError = true)] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
        [DllImport("shcore.dll")] public static extern int SetProcessDpiAwareness(int value);
        [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();

        public static void EnableDpiAwareness()
        {
            try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return; } catch { }
            try { if (SetProcessDpiAwareness(2) == 0) return; } catch { }
            try { SetProcessDPIAware(); } catch { }
        }
    }

    // ------------------------------------------------------------------------------------
    // Click-through topmost layered window that draws the status pill over the system pill.
    // ------------------------------------------------------------------------------------

    internal sealed class PillOverlayWindow : IDisposable
    {
        private const string ClassName = "DSHPromptPillOverlay";
        private const uint WS_POPUP = 0x80000000;
        private const uint WS_EX_LAYERED = 0x00080000;
        private const uint WS_EX_TRANSPARENT = 0x00000020;
        private const uint WS_EX_TOOLWINDOW = 0x00000080;
        private const uint WS_EX_NOACTIVATE = 0x08000000;
        private const uint SWP_NOSIZE = 0x0001;
        private const uint SWP_NOMOVE = 0x0002;
        private const uint SWP_NOACTIVATE = 0x0010;
        private const uint SWP_NOOWNERZORDER = 0x0200;
        private const uint ULW_ALPHA = 0x00000002;
        private const int SW_SHOWNOACTIVATE = 4;
        private const int SW_HIDE = 0;
        private const uint WM_NCHITTEST = 0x0084;
        private const uint WM_MOUSEACTIVATE = 0x0021;
        private const uint WM_ERASEBKGND = 0x0014;
        private const uint WM_PAINT = 0x000F;
        private const int HTTRANSPARENT = -1;
        private const int MA_NOACTIVATE = 3;
        private const uint PM_REMOVE = 0x0001;
        private static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);

        private static PillNative.WndProcDelegate procDelegate;

        private readonly PillSpriteStore sprites;
        private IntPtr hwnd = IntPtr.Zero;
        private bool visible;
        private int lastX, lastY, lastW, lastH;
        private long lastSampleMs = -10000;
        private Color lastLeft = Color.Empty;
        private Color lastRight = Color.Empty;
        private bool haveSample;
        private bool loggedError;
        private bool loggedFirstShow;
        private bool loggedFirstSample;

        public bool Visible
        {
            get { return visible; }
        }

        public PillOverlayWindow(PillSpriteStore spriteStore)
        {
            sprites = spriteStore;
            try
            {
                IntPtr instance = PillNative.GetModuleHandle(null);
                if (procDelegate == null) procDelegate = WndProc;
                PillNative.WNDCLASSEX wc = new PillNative.WNDCLASSEX();
                wc.cbSize = (uint)Marshal.SizeOf(typeof(PillNative.WNDCLASSEX));
                wc.lpfnWndProc = procDelegate;
                wc.hInstance = instance;
                wc.lpszClassName = ClassName;
                ushort atom = PillNative.RegisterClassEx(ref wc);
                if (atom == 0)
                {
                    int err = Marshal.GetLastWin32Error();
                    if (err != 1410) Diagnostics.Write("pill overlay: RegisterClassEx failed win32=" + err);
                }
                uint exStyle = WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE;
                hwnd = PillNative.CreateWindowEx(exStyle, ClassName, "DSH taskbar pill", WS_POPUP,
                    0, 0, 1, 1, IntPtr.Zero, IntPtr.Zero, instance, IntPtr.Zero);
                if (hwnd == IntPtr.Zero)
                    Diagnostics.Write("pill overlay: CreateWindowEx failed win32=" + Marshal.GetLastWin32Error());
            }
            catch (Exception ex)
            {
                Diagnostics.Write("pill overlay: window creation failed: " + ex.Message);
                hwnd = IntPtr.Zero;
            }
        }

        private static IntPtr WndProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam)
        {
            // Click-through and never activate (the taskbar pill must remain interactive).
            if (msg == WM_NCHITTEST) return new IntPtr(HTTRANSPARENT);
            if (msg == WM_MOUSEACTIVATE) return new IntPtr(MA_NOACTIVATE);
            if (msg == WM_ERASEBKGND) return new IntPtr(1);
            if (msg == WM_PAINT)
            {
                PillNative.ValidateRect(hWnd, IntPtr.Zero);
                return IntPtr.Zero;
            }
            return PillNative.DefWindowProc(hWnd, msg, wParam, lParam);
        }

        public void Show(StatusKind kind, int frame, string label, Rectangle buttonBounds, float scale, IntPtr trayHwnd, long nowMs)
        {
            if (hwnd == IntPtr.Zero) return;
            if (!loggedFirstShow)
            {
                loggedFirstShow = true;
                Diagnostics.Write("pill overlay: first show kind=" + kind + " bounds=" + buttonBounds + " scale=" + scale + " hwnd=0x" + hwnd.ToInt64().ToString("X"));
            }
            int w = Math.Max(8, (int)Math.Round(PillLayout.SpriteLogicalWidth * scale));
            int h = Math.Max(8, (int)Math.Round(PillLayout.SpriteLogicalHeight * scale));
            int centerX = buttonBounds.Left + buttonBounds.Width / 2;
            int pillCenterY = (int)Math.Round(buttonBounds.Bottom - 6.5f * scale);
            int x = centerX - w / 2;
            int y = pillCenterY - h / 2;

            bool rectChanged = x != lastX || y != lastY || w != lastW || h != lastH;
            if (rectChanged)
            {
                lock (this) { haveSample = false; }
                lastSampleMs = -10000;
            }
            bool sampleDue = haveSample
                ? (rectChanged || nowMs - lastSampleMs >= 1000)
                : (nowMs - lastSampleMs >= 1000);
            if (sampleDue)
            {
                SampleBackground(trayHwnd, buttonBounds, scale, nowMs);
            }

            Color left, right;
            bool ready;
            lock (this)
            {
                left = lastLeft;
                right = lastRight;
                ready = haveSample;
            }
            // Never paint a made-up capsule: if the taskbar background cannot be sampled,
            // leave the Windows running pill untouched until a valid sample is available.
            if (!ready)
            {
                Hide();
                return;
            }

            using (Bitmap bmp = new Bitmap(w, h, PixelFormat.Format32bppArgb))
            {
                using (Graphics g = Graphics.FromImage(bmp))
                {
                    g.Clear(Color.FromArgb(0, 0, 0, 0));
                    g.SmoothingMode = SmoothingMode.AntiAlias;
                    g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    g.CompositingQuality = CompositingQuality.HighQuality;

                    // Cover the system running pill with a matching taskbar-background capsule.
                    float s = scale;
                    float coverW = PillLayout.CoverLogicalWidth * s;
                    float coverH = PillLayout.CoverLogicalHeight * s;
                    float coverX = (w - coverW) / 2f;
                    float coverY = (h - coverH) / 2f;
                    using (GraphicsPath cover = RoundedRect(new RectangleF(coverX, coverY, coverW, coverH), 2.5f * s))
                    using (LinearGradientBrush brush = new LinearGradientBrush(new RectangleF(coverX - 1, coverY - 1, coverW + 2, coverH + 2), left, right, 0f))
                    {
                        g.FillPath(brush, cover);
                    }

                    Bitmap sprite = sprites.Get(kind, frame);
                    if (sprite != null)
                    {
                        g.DrawImage(sprite, new Rectangle(0, 0, w, h));
                    }
                }

                if (!UpdateLayered(hwnd, bmp, x, y, w, h))
                {
                    if (!loggedError)
                    {
                        loggedError = true;
                        Diagnostics.Write("pill overlay: UpdateLayeredWindow failed win32=" + Marshal.GetLastWin32Error());
                    }
                    return;
                }
            }

            string title = "DSH taskbar pill \u2014 " + (label ?? "");
            PillNative.SetWindowText(hwnd, title);
            if (!visible)
            {
                PillNative.ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                visible = true;
            }
            // SWP_NOOWNERZORDER is required here on Windows 11: without it a layered
            // WS_EX_TOOLWINDOW/NOACTIVATE window can report success but stay non-topmost,
            // leaving it underneath the taskbar.
            PillNative.SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER);
            lastX = x; lastY = y; lastW = w; lastH = h;
        }

        public void Hide()
        {
            if (hwnd != IntPtr.Zero && visible)
            {
                PillNative.ShowWindow(hwnd, SW_HIDE);
                visible = false;
            }
        }

        public void Pump()
        {
            if (hwnd == IntPtr.Zero) return;
            try
            {
                PillNative.MSG msg;
                int guard = 0;
                while (guard++ < 64 && PillNative.PeekMessage(out msg, IntPtr.Zero, 0, 0, PM_REMOVE))
                {
                    PillNative.TranslateMessage(ref msg);
                    PillNative.DispatchMessage(ref msg);
                }
            }
            catch (Exception) { }
        }

        private void SampleBackground(IntPtr trayHwnd, Rectangle buttonBounds, float scale, long nowMs)
        {
            lastSampleMs = nowMs;
            if (trayHwnd == IntPtr.Zero) trayHwnd = PillNative.FindWindow("Shell_TrayWnd", null);
            if (trayHwnd == IntPtr.Zero) return;
            try
            {
                PillNative.RECT tr;
                if (!PillNative.GetWindowRect(trayHwnd, out tr)) return;
                int tw = tr.Right - tr.Left;
                int th = tr.Bottom - tr.Top;
                if (tw <= 0 || th <= 0 || tw > 20000 || th > 4000) return;

                int sampleY = (int)Math.Round(buttonBounds.Bottom - 6.5f * scale);
                int inset = (int)Math.Round(buttonBounds.Width * 0.12f);
                int x1 = buttonBounds.Left + inset;
                int x2 = buttonBounds.Right - inset;
                int localY = sampleY - tr.Top;
                if (localY < 0 || localY >= th) return;

                using (Bitmap cap = new Bitmap(tw, th, PixelFormat.Format32bppArgb))
                {
                    using (Graphics g = Graphics.FromImage(cap))
                    {
                        IntPtr hdc = g.GetHdc();
                        bool ok;
                        try { ok = PillNative.PrintWindow(trayHwnd, hdc, 2); }
                        finally { g.ReleaseHdc(hdc); }
                        if (!ok) return;
                    }
                    int lx1 = x1 - tr.Left;
                    int lx2 = x2 - tr.Left;
                    if (lx1 < 0 || lx1 >= tw || lx2 < 0 || lx2 >= tw) return;
                    Color c1 = cap.GetPixel(lx1, localY);
                    Color c2 = cap.GetPixel(lx2, localY);
                    // PrintWindow's 32bpp buffer often leaves alpha at 0; the cover must be
                    // fully opaque or the system pill would remain visible through it.
                    c1 = Color.FromArgb(255, c1.R, c1.G, c1.B);
                    c2 = Color.FromArgb(255, c2.R, c2.G, c2.B);
                    bool v1 = c1.R + c1.G + c1.B > 12;
                    bool v2 = c2.R + c2.G + c2.B > 12;
                    if (!v1 && !v2) return;
                    if (!v1) c1 = c2;
                    if (!v2) c2 = c1;
                    lock (this)
                    {
                        lastLeft = c1;
                        lastRight = c2;
                        haveSample = true;
                    }
                    if (!loggedFirstSample)
                    {
                        loggedFirstSample = true;
                        Diagnostics.Write("pill overlay: sampled taskbar background left=" + c1 + " right=" + c2 + " localY=" + localY);
                    }
                }
            }
            catch (Exception ex)
            {
                if (!loggedError)
                {
                    loggedError = true;
                    Diagnostics.Write("pill overlay: background sampling failed: " + ex.Message);
                }
            }
        }

        private static bool UpdateLayered(IntPtr hwnd, Bitmap bmp, int x, int y, int w, int h)
        {
            IntPtr screenDc = PillNative.GetDC(IntPtr.Zero);
            IntPtr memDc = PillNative.CreateCompatibleDC(screenDc);
            PillNative.BITMAPINFOHEADER bih = new PillNative.BITMAPINFOHEADER();
            bih.biSize = (uint)Marshal.SizeOf(typeof(PillNative.BITMAPINFOHEADER));
            bih.biWidth = w;
            bih.biHeight = -h; // top-down
            bih.biPlanes = 1;
            bih.biBitCount = 32;
            bih.biCompression = 0;
            IntPtr bits;
            IntPtr dib = PillNative.CreateDIBSection(memDc, ref bih, 0, out bits, IntPtr.Zero, 0);
            if (dib == IntPtr.Zero || bits == IntPtr.Zero)
            {
                if (dib != IntPtr.Zero) PillNative.DeleteObject(dib);
                PillNative.DeleteDC(memDc);
                PillNative.ReleaseDC(IntPtr.Zero, screenDc);
                return false;
            }
            IntPtr old = PillNative.SelectObject(memDc, dib);
            try
            {
                BitmapData data = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
                try
                {
                    int stride = data.Stride;
                    int rowBytes = w * 4;
                    byte[] row = new byte[rowBytes];
                    for (int rowIndex = 0; rowIndex < h; rowIndex++)
                    {
                        Marshal.Copy(new IntPtr(data.Scan0.ToInt64() + (long)rowIndex * stride), row, 0, rowBytes);
                        // Straight ARGB -> premultiplied BGRA for UpdateLayeredWindow (AC_SRC_ALPHA).
                        for (int col = 0; col < rowBytes; col += 4)
                        {
                            int a = row[col + 3];
                            if (a == 0)
                            {
                                row[col] = 0; row[col + 1] = 0; row[col + 2] = 0; row[col + 3] = 0;
                            }
                            else if (a < 255)
                            {
                                row[col] = (byte)((row[col] * a + 127) / 255);
                                row[col + 1] = (byte)((row[col + 1] * a + 127) / 255);
                                row[col + 2] = (byte)((row[col + 2] * a + 127) / 255);
                            }
                        }
                        Marshal.Copy(row, 0, new IntPtr(bits.ToInt64() + (long)rowIndex * rowBytes), rowBytes);
                    }
                }
                finally { bmp.UnlockBits(data); }

                PillNative.POINT dst = new PillNative.POINT();
                dst.X = x; dst.Y = y;
                PillNative.SIZE size = new PillNative.SIZE();
                size.cx = w; size.cy = h;
                PillNative.POINT src = new PillNative.POINT();
                src.X = 0; src.Y = 0;
                PillNative.BLENDFUNCTION blend = new PillNative.BLENDFUNCTION();
                blend.BlendOp = 0;
                blend.BlendFlags = 0;
                blend.SourceConstantAlpha = 255;
                blend.AlphaFormat = 1;
                IntPtr result = PillNative.UpdateLayeredWindow(hwnd, screenDc, ref dst, ref size, memDc, ref src, 0, ref blend, ULW_ALPHA);
                return result != IntPtr.Zero;
            }
            finally
            {
                PillNative.SelectObject(memDc, old);
                PillNative.DeleteObject(dib);
                PillNative.DeleteDC(memDc);
                PillNative.ReleaseDC(IntPtr.Zero, screenDc);
            }
        }

        private static GraphicsPath RoundedRect(RectangleF rect, float radius)
        {
            GraphicsPath path = new GraphicsPath();
            if (rect.Width <= 0.01f || rect.Height <= 0.01f)
            {
                path.AddRectangle(rect);
                return path;
            }
            float d = Math.Min(Math.Min(radius * 2f, rect.Width), rect.Height);
            if (d <= 0.01f)
            {
                path.AddRectangle(rect);
                return path;
            }
            path.AddArc(rect.X, rect.Y, d, d, 180f, 90f);
            path.AddArc(rect.Right - d, rect.Y, d, d, 270f, 90f);
            path.AddArc(rect.Right - d, rect.Bottom - d, d, d, 0f, 90f);
            path.AddArc(rect.X, rect.Bottom - d, d, d, 90f, 90f);
            path.CloseFigure();
            return path;
        }

        public void Dispose()
        {
            if (hwnd != IntPtr.Zero)
            {
                try { PillNative.ShowWindow(hwnd, SW_HIDE); } catch { }
                try { PillNative.DestroyWindow(hwnd); } catch { }
                hwnd = IntPtr.Zero;
            }
            visible = false;
        }
    }

    // ------------------------------------------------------------------------------------
    // Controller: metadata tooltip (ITaskbarList3) + pill overlay window + UIA locator.
    // ------------------------------------------------------------------------------------

    internal sealed class TaskbarPillOverlay : IDisposable
    {
        private const int TBPF_NOPROGRESS = 0;
        private readonly PillSpriteStore sprites;
        private readonly PillOverlayWindow window;
        private readonly TaskbarButtonLocator locator = new TaskbarButtonLocator();
        private ITaskbarList3 taskbar;
        private bool apiTried;
        private bool apiReady;
        private IntPtr lastHwnd = IntPtr.Zero;
        private bool needClear;
        private long nextClearMs;
        private bool appliedActive;
        private string appliedStateKey;
        private bool pendingMetadata;
        private long nextMetadataMs;
        private StatusKind lastDrawKind;
        private int lastDrawFrame = -1;
        private Rectangle lastDrawRect = Rectangle.Empty;
        private long lastDrawMs = -10000;

        public TaskbarPillOverlay(string assetsDir)
        {
            sprites = new PillSpriteStore(assetsDir);
            window = new PillOverlayWindow(sprites);
        }

        public void Apply(IntPtr dshHwnd, StatusInfo state, bool force, long nowMs)
        {
            if (dshHwnd != lastHwnd)
            {
                if (lastHwnd != IntPtr.Zero) ClearOnce(lastHwnd);
                lastHwnd = dshHwnd;
                appliedStateKey = null;
                appliedActive = false;
                pendingMetadata = false;
                nextClearMs = 0;
                needClear = dshHwnd != IntPtr.Zero;
                lastDrawRect = Rectangle.Empty;
                window.Hide();
            }

            bool active = dshHwnd != IntPtr.Zero && state != null && state.IsActive;
            if (!active)
            {
                window.Hide();
                lastDrawRect = Rectangle.Empty;
                appliedStateKey = null;
                pendingMetadata = false;
                if (dshHwnd != IntPtr.Zero && (needClear || appliedActive))
                {
                    if (nowMs >= nextClearMs)
                    {
                        if (ClearOnce(dshHwnd))
                        {
                            needClear = false;
                            appliedActive = false;
                        }
                        else
                        {
                            needClear = true;
                            nextClearMs = nowMs + 3000;
                        }
                    }
                }
                return;
            }

            // Active: keep the hover tooltip and taskbar accessibility text current.
            bool changed = force || appliedStateKey == null || state.Key != appliedStateKey;
            bool retry = pendingMetadata && nowMs >= nextMetadataMs;
            if (changed || retry)
            {
                if (ApplyMetadata(dshHwnd, state))
                {
                    appliedStateKey = state.Key;
                    pendingMetadata = false;
                    needClear = false;
                    appliedActive = true;
                }
                else
                {
                    pendingMetadata = true;
                    nextMetadataMs = nowMs + 1000;
                }
            }
            else
            {
                appliedActive = true;
            }

            int frame = 0;
            if (state.Kind == StatusKind.Running)
                frame = (int)((nowMs / PillLayout.RunningFrameMs) % PillLayout.RunningFrameCount);

            Rectangle rect;
            float scale;
            if (locator.TryGetButton(nowMs, out rect, out scale))
            {
                bool mustDraw = !window.Visible || force || state.Kind != lastDrawKind ||
                    frame != lastDrawFrame || rect != lastDrawRect ||
                    nowMs - lastDrawMs >= (state.Kind == StatusKind.Running ? 500 : 1000);
                if (mustDraw)
                {
                    window.Show(state.Kind, frame, state.OverlayDescription, rect, scale, locator.TrayHwnd, nowMs);
                    lastDrawKind = state.Kind;
                    lastDrawFrame = frame;
                    lastDrawRect = rect;
                    lastDrawMs = nowMs;
                }
            }
            else
            {
                window.Hide();
                lastDrawRect = Rectangle.Empty;
            }
        }

        public void Pump()
        {
            window.Pump();
        }

        private bool EnsureApi()
        {
            if (apiTried) return apiReady;
            apiTried = true;
            try
            {
                ITaskbarList3 list = (ITaskbarList3)new TaskbarList();
                int hr = list.HrInit();
                if (hr != 0)
                {
                    try { Marshal.FinalReleaseComObject(list); } catch { }
                    Diagnostics.Write("taskbar: ITaskbarList3 unavailable hr=0x" + hr.ToString("X8"));
                    return false;
                }
                taskbar = list;
                apiReady = true;
                Diagnostics.Write("taskbar: ITaskbarList3 initialised (tooltip and cleanup)");
                return true;
            }
            catch (Exception ex)
            {
                Diagnostics.Write("taskbar: COM initialisation failed: " + ex.Message);
                return false;
            }
        }

        private bool ApplyMetadata(IntPtr hwnd, StatusInfo state)
        {
            if (!EnsureApi()) return true; // permanently unavailable; overlay window still works
            bool ok = true;
            int hr = Call(delegate { return taskbar.SetProgressState(hwnd, TBPF_NOPROGRESS); }, "SetProgressState(clear)");
            if (hr != 0) ok = false;
            // Passing a null icon clears any stale badge; the description keeps state text
            // available to assistive technology where the shell exposes it.
            hr = Call(delegate { return taskbar.SetOverlayIcon(hwnd, IntPtr.Zero, state.OverlayDescription ?? ""); }, "SetOverlayIcon(describe)");
            if (hr != 0) ok = false;
            hr = Call(delegate { return taskbar.SetThumbnailTooltip(hwnd, state.TooltipText ?? ""); }, "SetThumbnailTooltip");
            if (hr != 0) ok = false;
            return ok;
        }

        private bool ClearOnce(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero || !NativeMethods.IsWindow(hwnd)) return true;
            if (!EnsureApi()) return true;
            bool ok = true;
            if (Call(delegate { return taskbar.SetProgressState(hwnd, TBPF_NOPROGRESS); }, "SetProgressState(clear)") != 0) ok = false;
            if (Call(delegate { return taskbar.SetOverlayIcon(hwnd, IntPtr.Zero, ""); }, "SetOverlayIcon(clear)") != 0) ok = false;
            if (Call(delegate { return taskbar.SetThumbnailTooltip(hwnd, ""); }, "SetThumbnailTooltip(clear)") != 0) ok = false;
            if (ok) Diagnostics.Write("taskbar: metadata cleared hwnd=0x" + hwnd.ToString("X"));
            return ok;
        }

        private int Call(Func<int> operation, string name)
        {
            try
            {
                int hr = operation();
                if (hr != 0) Diagnostics.WriteOnce("api:" + name + ":" + hr.ToString("X8"), "taskbar: " + name + " failed hr=0x" + hr.ToString("X8"));
                return hr;
            }
            catch (Exception ex)
            {
                Diagnostics.WriteOnce("api:" + name + ":throw", "taskbar: " + name + " threw: " + ex.Message);
                return -1;
            }
        }

        public void Shutdown()
        {
            window.Dispose();
            if (lastHwnd != IntPtr.Zero)
            {
                for (int attempt = 0; attempt < 8; attempt++)
                {
                    if (ClearOnce(lastHwnd)) break;
                    System.Threading.Thread.Sleep(60);
                }
            }
            lastHwnd = IntPtr.Zero;
            if (taskbar != null)
            {
                try { Marshal.FinalReleaseComObject(taskbar); } catch { }
                taskbar = null;
            }
            apiReady = false;
            sprites.Dispose();
        }

        public void Dispose()
        {
            Shutdown();
        }
    }
}
