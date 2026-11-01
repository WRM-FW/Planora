// Planora 独立桌面版本体（v1.1.2）：一个进程干三件事，不依赖 Node，也没有控制台窗口。
//
//   1. 本地静态服务：把同目录的 Planora.html 交给自己窗口里的 WebView2
//   2. 本地数据服务：GET/PUT /api/store，把 data\planora.json 当成数据库（与 1.1.1 完全一致）
//   3. 独立窗口宿主：用 WinForms + WebView2 开一个属于 Planora 自己的窗口，
//      不再拉起系统默认浏览器，也不再出现命令行黑窗；关掉窗口就彻底退出。
//
// 编译（不需要 Visual Studio，Windows 自带 .NET Framework 4 的 csc 即可）：
//   csc /nologo /target:winexe /optimize+ /win32icon:icon.ico /win32manifest:Planora.exe.manifest ^
//       /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll ^
//       /r:Microsoft.Web.WebView2.Core.dll /r:Microsoft.Web.WebView2.WinForms.dll ^
//       /out:Planora.exe PlanoraServer.cs
//   运行时需要把 Microsoft.Web.WebView2.Core.dll、Microsoft.Web.WebView2.WinForms.dll、
//   WebView2Loader.dll 放在 Planora.exe 同目录（发布包已随带）。
//
// 落盘策略：先写 planora.json.tmp，再用 ReplaceFile 原子替换，上一版留成 planora.json.bak。
// 被强杀/断电最多丢「正在写的那一次」，正式文件永远是一个完整的 JSON。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Win32;

[assembly: AssemblyTitle("Planora")]
[assembly: AssemblyProduct("Planora")]
[assembly: AssemblyDescription("Planora 独立桌面版：自带窗口 + 内置本地数据服务（无控制台、不依赖浏览器）")]
[assembly: AssemblyCompany("Planora")]
[assembly: AssemblyVersion("1.2.0.0")]
[assembly: AssemblyFileVersion("1.2.0.0")]

internal static class PlanoraServer
{
    private const string AppId = "planora";
    private const string DisplayName = "Planora";
    private const string Version = "1.2.0";
    private const string StoreFormat = "planora-store/v1";
    private const string StoreFileName = "planora.json";
    private const string LogFileName = "planora.log";
    private const string WindowStateFileName = "WindowState.json";
    private const int MinWindowWidth = 560;
    private const int MinWindowHeight = 480;
    private const string ViewKey = "planora/view/v1";
    private const string SingleInstanceMutex = "Local\\Planora_SingleInstance_1_2_0";
    private const int MaxBodyBytes = 4 * 1024 * 1024;
    private const int MaxHeaderBytes = 16384;
    private const int MaxIcsBytes = 8 * 1024 * 1024;   // 订阅源体积上限
    private const int FeedTimeoutMs = 20000;           // 抓取超时
    private static readonly int[] Ports = new int[] { 5173, 5180, 5181, 5182, 5183, 5184, 5185, 5186, 5187, 5188, 5189 };

    // 文档接口白名单：URL 里的名字 → data\ 下的文件名。只认这两个。
    private static readonly Dictionary<string, string> DocFiles = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
    {
        { "sticky", "StickyNote.json" },
        { "waste", "Wastebasket.json" },
        { "calendars", "Calendars.json" },
        { "window", WindowStateFileName }
    };

    private static readonly object DataGate = new object();
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

    private static string appDir;
    private static string htmlPath;
    private static string iconPath;
    private static string dataDir;
    private static string webviewDir;
    private static string storePath;
    private static string logPath;
    private static string windowStatePath;
    private static int port;
    private static volatile bool serverRunning;   // 服务只在窗口开着时跑；窗口关了就不再接受请求

    [STAThread]
    private static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        Json.MaxJsonLength = MaxBodyBytes;
        // iCloud 等订阅源只接受 TLS 1.2+；.NET Framework 默认可能没开。
        // 用数值写死，避免不同框架版本上枚举名不存在。
        try
        {
            ServicePointManager.SecurityProtocol =
                (SecurityProtocolType)(3072 | 768 | (int)ServicePointManager.SecurityProtocol); // Tls12 | Tls11
        }
        catch (Exception) { /* 老系统上没有就不强求 */ }
        ServicePointManager.DefaultConnectionLimit = 8;
        appDir = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
        htmlPath = Path.Combine(appDir, "Planora.html");
        iconPath = Path.Combine(appDir, "icon.ico");

        if (!File.Exists(htmlPath))
        {
            MessageBox.Show(
                "没有找到 Planora.html。请把 Planora.exe 和 Planora.html 放在同一个文件夹里再运行。",
                DisplayName, MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return 2;
        }

        // 单实例：已经有一个 Planora 窗口开着，就把那个窗口叫到前台，本进程直接退出。
        bool createdNew;
        Mutex mutex = new Mutex(true, SingleInstanceMutex, out createdNew);
        if (!createdNew)
        {
            ActivateExistingInstance();
            return 0;
        }

        try
        {
            dataDir = ResolveDataDir();
            storePath = Path.Combine(dataDir, StoreFileName);
            logPath = Path.Combine(dataDir, LogFileName);
            windowStatePath = Path.Combine(dataDir, WindowStateFileName);
            webviewDir = ResolveWebViewDir();
            Log("启动 v" + Version + "  程序目录=" + appDir + "  数据文件=" + storePath + "  WebView2 配置=" + webviewDir);

            // 抢一个空闲端口起本地服务（页面靠它读 data\planora.json，所以服务必须在窗口之前就绪）。
            TcpListener listener = null;
            TcpListener listenerV6 = null;
            for (int i = 0; i < Ports.Length; i += 1)
            {
                if (TryBindLoopback(Ports[i], out listener, out listenerV6)) { port = Ports[i]; break; }
            }
            if (listener == null)
            {
                MessageBox.Show(
                    "端口 5173、5180-5189 都被占用了，Planora 起不来。\n请关掉占用端口的程序后重试。",
                    DisplayName, MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 3;
            }

            serverRunning = true;
            Thread worker = new Thread(delegate () { AcceptLoop(listener); });
            worker.IsBackground = true;
            worker.Start();
            if (listenerV6 != null)
            {
                Thread workerV6 = new Thread(delegate () { AcceptLoop(listenerV6); });
                workerV6.IsBackground = true;
                workerV6.Start();
            }
            Log("数据服务已就绪 http://localhost:" + port + "/");

            string url = "http://localhost:" + port + "/";
            RunWindow(url);

            // 窗口已关：给页面最后一次「离开前保存」的机会（keepalive PUT），再收摊。
            Thread.Sleep(350);
            serverRunning = false;
            try { listener.Stop(); } catch (Exception) { }
            if (listenerV6 != null) { try { listenerV6.Stop(); } catch (Exception) { } }
            Log("退出");
            return 0;
        }
        finally
        {
            GC.KeepAlive(mutex);
        }
    }

    /* ---------------- 窗口 ---------------- */

    private static void RunWindow(string url)
    {
        Form form = new Form();
        form.Text = "Planora · 每日计划";
        form.MinimumSize = new Size(MinWindowWidth, MinWindowHeight);

        // 上次关闭时的尺寸/位置：能恢复就恢复（并钳到当前屏幕可见区），否则用默认值。
        WindowState saved = LoadWindowState();
        bool restored = false;
        if (saved != null)
        {
            Rectangle bounds = ClampToScreens(new Rectangle(saved.X, saved.Y, Math.Max(saved.Width, MinWindowWidth), Math.Max(saved.Height, MinWindowHeight)));
            form.StartPosition = FormStartPosition.Manual;
            form.Location = bounds.Location;
            form.Size = bounds.Size;
            form.WindowState = saved.Maximized ? FormWindowState.Maximized : FormWindowState.Normal;
            restored = true;
            Log("恢复窗口状态 " + bounds + (saved.Maximized ? "（最大化）" : ""));
        }
        if (!restored)
        {
            form.StartPosition = FormStartPosition.CenterScreen;
            form.Width = 1180;
            form.Height = 820;
        }
        try
        {
            if (File.Exists(iconPath)) form.Icon = new Icon(iconPath);
        }
        catch (Exception) { }

        // 拖动 / 改大小后去抖保存；最大化、最小化和正常拖拽本身不受影响。
        System.Windows.Forms.Timer saveTimer = new System.Windows.Forms.Timer();
        saveTimer.Interval = 700;
        saveTimer.Tick += delegate
        {
            saveTimer.Stop();
            SaveWindowState(form);
        };
        EventHandler scheduleSave = delegate { saveTimer.Stop(); saveTimer.Start(); };
        form.Move += scheduleSave;
        form.Resize += scheduleSave;
        form.FormClosing += delegate
        {
            try { saveTimer.Stop(); } catch (Exception) { }
            SaveWindowState(form);
        };

        WebView2 webView = new WebView2();
        webView.Dock = DockStyle.Fill;
        form.Controls.Add(webView);

        // WebView2 必须在 UI（STA）线程上初始化：换到线程池会报 RPC_E_CHANGED_MODE。
        // form.Shown 已经在 UI 线程上，用 async 就地 await，绝不切线程。
        form.Shown += async delegate
        {
            try
            {
                CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, webviewDir, null);
                await webView.EnsureCoreWebView2Async(env);
                if (webView.CoreWebView2 != null)
                {
                    webView.CoreWebView2.Settings.AreDevToolsEnabled = false;
                    webView.CoreWebView2.Settings.IsStatusBarEnabled = false;
                    webView.CoreWebView2.Settings.AreDefaultContextMenusEnabled = true;
                    // 外部链接不在 Planora 窗口里乱跳：交给系统默认程序，本窗口只管应用本身
                    webView.CoreWebView2.NewWindowRequested += delegate (object s, CoreWebView2NewWindowRequestedEventArgs e)
                    {
                        e.Handled = true;
                        try { Process.Start(new ProcessStartInfo(e.Uri) { UseShellExecute = true }); } catch (Exception) { }
                    };
                }
                webView.CoreWebView2.Navigate(url);
                Log("WebView2 窗口已就绪，导航到 " + url);
            }
            catch (Exception ex)
            {
                Log("WebView2 初始化失败：" + ex.Message);
                WebViewFallback(url, ex);
            }
        };

        Application.Run(form);

        // Application.Run 返回 = 窗口已关闭。确保 WebView2 及其浏览器子进程收干净。
        try { webView.Dispose(); } catch (Exception) { }
    }

    // 万一这台机器没装 WebView2 运行时：不让用户卡死，退回系统默认浏览器并说清楚原因。
    private static void WebViewFallback(string url, Exception ex)
    {
        Log("回退到系统浏览器打开 " + url);
        try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); } catch (Exception) { }
        MessageBox.Show(
            "这台电脑缺少 WebView2 运行时，Planora 已改用系统默认浏览器打开：\n" + url +
            "\n\n想要 Planora 的独立窗口，请安装「Microsoft Edge WebView2 Runtime」。\n（" +
            (ex == null ? "未知错误" : ex.Message) + "）",
            DisplayName, MessageBoxButtons.OK, MessageBoxIcon.Information);
    }

    /** 把已经在运行的那个 Planora 窗口叫到前台。 */
    private static void ActivateExistingInstance()
    {
        try
        {
            Process self = Process.GetCurrentProcess();
            foreach (Process p in Process.GetProcessesByName(self.ProcessName))
            {
                if (p.Id == self.Id) continue;
                IntPtr hwnd = p.MainWindowHandle;
                if (hwnd != IntPtr.Zero)
                {
                    ShowWindow(hwnd, SW_RESTORE);
                    SetForegroundWindow(hwnd);
                    Log("已有实例在运行，把窗口 " + p.Id + " 叫到前台");
                    return;
                }
            }
        }
        catch (Exception) { }
    }

    private const int SW_RESTORE = 9;
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    /* ---------------- 窗口状态记忆 ---------------- */

    /** 上次关闭时的窗口几何，落在 data\WindowState.json。 */
    private sealed class WindowState
    {
        public int X;
        public int Y;
        public int Width;
        public int Height;
        public bool Maximized;
    }

    private static WindowState LoadWindowState()
    {
        try
        {
            if (string.IsNullOrEmpty(windowStatePath) || !File.Exists(windowStatePath)) return null;
            object parsed = Json.DeserializeObject(ReadAllText(windowStatePath));
            Dictionary<string, object> doc = parsed as Dictionary<string, object>;
            if (doc == null) return null;
            WindowState s = new WindowState();
            s.X = IntOf(doc, "x");
            s.Y = IntOf(doc, "y");
            s.Width = IntOf(doc, "width");
            s.Height = IntOf(doc, "height");
            s.Maximized = BoolOf(doc, "isMaximized");
            // 尺寸离谱（负数、小于最小值、比整块虚拟屏还大）就当没有，退回默认窗口。
            if (s.Width < MinWindowWidth || s.Height < MinWindowHeight) return null;
            Rectangle virtualBounds = SystemInformation.VirtualScreen;
            if (s.Width > virtualBounds.Width || s.Height > virtualBounds.Height) return null;
            return s;
        }
        catch (Exception ex)
        {
            Log("读窗口状态失败（用默认）：" + ex.Message);
            return null;
        }
    }

    private static void SaveWindowState(Form form)
    {
        try
        {
            if (string.IsNullOrEmpty(windowStatePath)) return;
            // 最小化时 Location/Size 是离屏哨兵值；最大化时要存还原后的尺寸，否则下次启动是个超大窗口。
            Rectangle bounds = form.WindowState == FormWindowState.Normal
                ? form.Bounds
                : (form.RestoreBounds.IsEmpty ? new Rectangle(0, 0, 1180, 820) : form.RestoreBounds);
            if (bounds.Width < MinWindowWidth || bounds.Height < MinWindowHeight) return;
            bool maximized = form.WindowState == FormWindowState.Maximized;
            StringBuilder sb = new StringBuilder();
            sb.Append('{');
            sb.Append("\"x\":").Append(bounds.X).Append(',');
            sb.Append("\"y\":").Append(bounds.Y).Append(',');
            sb.Append("\"width\":").Append(bounds.Width).Append(',');
            sb.Append("\"height\":").Append(bounds.Height).Append(',');
            sb.Append("\"isMaximized\":").Append(maximized ? "true" : "false");
            sb.Append('}');
            Directory.CreateDirectory(dataDir);
            File.WriteAllText(windowStatePath, sb.ToString(), new UTF8Encoding(false));
        }
        catch (Exception ex)
        {
            Log("存窗口状态失败：" + ex.Message);
        }
    }

    /** 把保存的位置挪回当前屏幕可见范围：换过显示器 / 分辨率变小都能自动救回来。 */
    private static Rectangle ClampToScreens(Rectangle bounds)
    {
        try
        {
            foreach (Screen screen in Screen.AllScreens)
            {
                Rectangle wa = screen.WorkingArea;
                // 标题栏要够得着：左上角落在某个工作区内才算「可见」
                if (bounds.X >= wa.Left - 40 && bounds.X <= wa.Right - 80 &&
                    bounds.Y >= wa.Top - 4 && bounds.Y <= wa.Bottom - 30)
                {
                    int w = Math.Min(bounds.Width, wa.Width);
                    int h = Math.Min(bounds.Height, wa.Height);
                    int x = Math.Min(bounds.X, wa.Right - w);
                    int y = Math.Min(bounds.Y, wa.Bottom - h);
                    return new Rectangle(Math.Max(x, wa.Left), Math.Max(y, wa.Top), w, h);
                }
            }
        }
        catch (Exception) { }
        // 完全看不见：退回主屏居中，尺寸不超过工作区
        Rectangle primary = Screen.PrimaryScreen.WorkingArea;
        int pw = Math.Min(bounds.Width, primary.Width);
        int ph = Math.Min(bounds.Height, primary.Height);
        return new Rectangle(primary.Left + (primary.Width - pw) / 2, primary.Top + (primary.Height - ph) / 2, pw, ph);
    }

    private static int IntOf(Dictionary<string, object> doc, string key)
    {
        object value;
        if (!doc.TryGetValue(key, out value) || value == null) return 0;
        try { return Convert.ToInt32(value, CultureInfo.InvariantCulture); }
        catch (Exception) { return 0; }
    }

    private static bool BoolOf(Dictionary<string, object> doc, string key)
    {
        object value;
        if (!doc.TryGetValue(key, out value) || value == null) return false;
        if (value is bool) return (bool)value;
        string text = value.ToString();
        return text == "1" || text.Equals("true", StringComparison.OrdinalIgnoreCase);
    }

    /* ---------------- 数据文件 ---------------- */

    private static string ResolveDataDir()
    {
        string fromEnv = null;
        try { fromEnv = Environment.GetEnvironmentVariable("PLANORA_DATA_DIR"); } catch (Exception) { }
        if (!string.IsNullOrEmpty(fromEnv)) return fromEnv;

        string preferred = Path.Combine(appDir, "data");
        if (EnsureWritable(preferred)) return preferred;

        // 绿色版被放进只读目录（光盘、Program Files 且没权限）时，退到用户目录，程序仍然可用。
        string fallback = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            DisplayName, "data");
        if (EnsureWritable(fallback)) return fallback;
        return preferred;
    }

    // WebView2 的用户配置目录（浏览器 profile / 缓存），跟计划数据无关，绝不放 planora.json。
    // 放在程序目录下的 .webview2；只读目录时退到用户目录。
    private static string ResolveWebViewDir()
    {
        string preferred = Path.Combine(appDir, ".webview2");
        if (EnsureWritable(preferred)) return preferred;
        string fallback = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            DisplayName, "webview2");
        EnsureWritable(fallback);
        return fallback;
    }

    private static bool EnsureWritable(string dir)
    {
        try
        {
            Directory.CreateDirectory(dir);
            string probe = Path.Combine(dir, "__planora_probe__.tmp");
            File.WriteAllText(probe, "ok", new UTF8Encoding(false));
            File.Delete(probe);
            return true;
        }
        catch (Exception)
        {
            return false;
        }
    }

    private static string ReadAllText(string path)
    {
        return File.ReadAllText(path, new UTF8Encoding(false));
    }

    /** 文档接口：整份 JSON 原样读写（便利贴 / 废纸篓），沿用原子替换 + .bak。 */
    private static string DocJson(string name)
    {
        string file = Path.Combine(dataDir, DocFiles[name]);
        object doc = null;
        lock (DataGate)
        {
            if (File.Exists(file))
            {
                try { doc = Json.DeserializeObject(ReadAllText(file)); }
                catch (Exception) { doc = null; }
            }
        }
        Dictionary<string, object> payload = new Dictionary<string, object>();
        payload["ok"] = true;
        payload["path"] = file;
        payload["doc"] = doc;
        return Json.Serialize(payload);
    }

    private static string SaveDocJson(string name, byte[] body, out int status)
    {
        status = 400;
        string text = Encoding.UTF8.GetString(body);
        object doc;
        try { doc = Json.DeserializeObject(text); }
        catch (Exception ex) { return ErrorJson("请求体不是合法 JSON：" + ex.Message); }
        if (doc == null || !(doc is Dictionary<string, object>)) return ErrorJson("文档必须是一个 JSON 对象");

        string file = Path.Combine(dataDir, DocFiles[name]);
        try
        {
            string pretty = Json.Serialize(doc);
            byte[] data = Encoding.UTF8.GetBytes(pretty);
            if (data.Length > MaxBodyBytes) return ErrorJson("文档超过 " + MaxBodyBytes + " 字节");
            lock (DataGate)
            {
                Directory.CreateDirectory(dataDir);
                string tmp = file + ".tmp";
                File.WriteAllBytes(tmp, data);
                if (File.Exists(file))
                {
                    try { File.Replace(tmp, file, file + ".bak", true); }
                    catch (Exception) { File.Delete(file); File.Move(tmp, file); }
                }
                else File.Move(tmp, file);
            }
            status = 200;
            Dictionary<string, object> payload = new Dictionary<string, object>();
            payload["ok"] = true;
            payload["path"] = file;
            payload["bytes"] = data.Length;
            return Json.Serialize(payload);
        }
        catch (Exception ex)
        {
            Log("文档写入失败：" + ex.Message);
            status = 500;
            return ErrorJson("写入失败：" + ex.Message);
        }
    }

    /** 读出全部键值；文件不存在就是空档。损坏时隔离备份，绝不让坏文件把程序卡死。 */
    private static Dictionary<string, string> ReadKeys(out string warning, bool quarantine)
    {
        warning = null;
        Dictionary<string, string> keys = new Dictionary<string, string>();
        lock (DataGate)
        {
            if (!File.Exists(storePath)) return keys;
            string raw;
            try { raw = ReadAllText(storePath); }
            catch (Exception ex) { warning = "数据文件读不出来：" + ex.Message; return keys; }
            if (raw.Trim().Length == 0) return keys;
            try
            {
                Dictionary<string, object> doc = Json.DeserializeObject(raw) as Dictionary<string, object>;
                if (doc == null || !doc.ContainsKey("keys")) throw new Exception("缺少 keys 字段");
                Dictionary<string, object> src = doc["keys"] as Dictionary<string, object>;
                if (src == null) throw new Exception("keys 不是对象");
                foreach (KeyValuePair<string, object> pair in src)
                {
                    string value = pair.Value as string;
                    if (value != null) keys[pair.Key] = value;
                }
                return keys;
            }
            catch (Exception ex)
            {
                if (quarantine)
                {
                    try { File.Move(storePath, storePath + ".corrupt-" + DateTime.Now.ToString("yyyyMMddHHmmss")); }
                    catch (Exception) { }
                    warning = "数据文件损坏，已另存为 .corrupt 备份（" + ex.Message + "）";
                }
                else
                {
                    warning = "数据文件损坏（" + ex.Message + "）";
                }
                return keys;
            }
        }
    }

    /** 写盘：临时文件 -> 原子替换 -> 上一版留成 .bak。 */
    private static void WriteKeys(Dictionary<string, string> keys, out string savedAt, out int bytes)
    {
        StringBuilder sb = new StringBuilder();
        sb.Append("{\r\n  \"format\": ").Append(Json.Serialize(StoreFormat));
        sb.Append(",\r\n  \"app\": ").Append(Json.Serialize(AppId));
        sb.Append(",\r\n  \"version\": ").Append(Json.Serialize(Version));
        savedAt = DateTime.Now.ToString("yyyy-MM-dd'T'HH:mm:sszzz", CultureInfo.InvariantCulture);
        sb.Append(",\r\n  \"savedAt\": ").Append(Json.Serialize(savedAt));
        sb.Append(",\r\n  \"keys\": {");
        bool first = true;
        foreach (KeyValuePair<string, string> pair in keys)
        {
            if (!first) sb.Append(',');
            first = false;
            sb.Append("\r\n    ").Append(Json.Serialize(pair.Key)).Append(": ").Append(Json.Serialize(pair.Value));
        }
        sb.Append("\r\n  }\r\n}\r\n");
        string text = sb.ToString();
        bytes = Encoding.UTF8.GetByteCount(text);
        if (bytes > MaxBodyBytes) throw new Exception("数据超过 " + MaxBodyBytes + " 字节");

        lock (DataGate)
        {
            Directory.CreateDirectory(dataDir);
            string tmp = storePath + ".tmp";
            File.WriteAllText(tmp, text, new UTF8Encoding(false));
            if (File.Exists(storePath))
            {
                try
                {
                    File.Replace(tmp, storePath, storePath + ".bak", true);
                }
                catch (Exception)
                {
                    File.Delete(storePath);
                    File.Move(tmp, storePath);
                }
            }
            else
            {
                File.Move(tmp, storePath);
            }
        }
    }

    /* ---------------- 端口 ---------------- */

    // 页面走的是 http://localhost:<端口>/，而 localhost 会同时解析到 127.0.0.1 和 ::1。
    // 只占住 IPv4 环回的话，::1 上要是躺着别的程序（比如上一次没关掉的开发服务器），
    // 浏览器就会把请求送给它，读写的就不是本机 data\ 了。所以两个环回都要占住。
    private static bool TryBindLoopback(int candidate, out TcpListener v4, out TcpListener v6)
    {
        v4 = null;
        v6 = null;
        try
        {
            TcpListener a = new TcpListener(IPAddress.Loopback, candidate);
            a.Start();
            v4 = a;
        }
        catch (Exception)
        {
            return false;
        }
        try
        {
            TcpListener b = new TcpListener(IPAddress.IPv6Loopback, candidate);
            b.Start();
            v6 = b;
        }
        catch (SocketException ex)
        {
            if (ex.SocketErrorCode == SocketError.AddressAlreadyInUse || ex.SocketErrorCode == SocketError.AccessDenied)
            {
                try { v4.Stop(); } catch (Exception) { }
                v4 = null;
                return false;
            }
            // 这台机器没启用 IPv6：只有 IPv4 环回，也就没有 ::1 上的抢占者，照常跑。
        }
        catch (Exception) { }
        return true;
    }

    private static void Log(string message)
    {
        try
        {
            Directory.CreateDirectory(dataDir);
            if (File.Exists(logPath) && new FileInfo(logPath).Length > 64 * 1024) File.Delete(logPath);
            File.AppendAllText(logPath,
                DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "  " + message + "\r\n",
                new UTF8Encoding(false));
        }
        catch (Exception)
        {
        }
    }

    /* ---------------- HTTP ---------------- */

    private static void AcceptLoop(TcpListener listener)
    {
        while (serverRunning)
        {
            bool hasPending = false;
            try
            {
                hasPending = listener.Pending();
            }
            catch (Exception)
            {
                if (!serverRunning) break;
                Thread.Sleep(200);
                continue;
            }
            if (hasPending)
            {
                TcpClient client = null;
                try { client = listener.AcceptTcpClient(); }
                catch (Exception)
                {
                    if (!serverRunning) break;
                    Thread.Sleep(50);
                    continue;
                }
                ThreadPool.QueueUserWorkItem(delegate (object state) { HandleClient((TcpClient)state); }, client);
                continue;
            }
            Thread.Sleep(120);
        }
    }

    private static void HandleClient(TcpClient client)
    {
        try
        {
            client.ReceiveTimeout = 8000;
            client.SendTimeout = 8000;
            using (NetworkStream stream = client.GetStream())
            {
                string requestLine;
                Dictionary<string, string> headers = ReadHeaders(stream, out requestLine);
                if (requestLine == null) return;

                string[] parts = requestLine.Split(' ');
                string method = parts.Length > 0 ? parts[0].ToUpperInvariant() : "";
                string target = parts.Length > 1 ? parts[1] : "/";
                string path = NormalizePath(target);
                bool isProbe = target.IndexOf("probe=1", StringComparison.Ordinal) >= 0;
                if (!isProbe && path.IndexOf("/api/", StringComparison.Ordinal) != 0) Log(method + " " + path);

                int length = 0;
                string rawLength;
                if (headers.TryGetValue("content-length", out rawLength)) int.TryParse(rawLength, out length);
                if (length < 0 || length > MaxBodyBytes) { WriteText(stream, 413, "请求体过大"); return; }
                byte[] body = length > 0 ? ReadExactly(stream, length) : new byte[0];

                Route(stream, method, path, body);
            }
        }
        catch (Exception)
        {
        }
        finally
        {
            try { client.Close(); } catch (Exception) { }
        }
    }

    private static void Route(NetworkStream stream, string method, string path, byte[] body)
    {
        if (path == "/api/ping") { WriteJson(stream, 200, PingJson()); return; }
        if (path == "/api/bye") { WriteJson(stream, 200, "{\"ok\":true}"); return; }
        if (path == "/api/calendar/fetch")
        {
            int fstatus;
            string fjson = FetchFeed(body, out fstatus);
            WriteJson(stream, fstatus, fjson);
            return;
        }
        if (path.StartsWith("/api/doc/", StringComparison.Ordinal))
        {
            string name = path.Substring("/api/doc/".Length);
            if (!DocFiles.ContainsKey(name)) { WriteJson(stream, 404, "{\"ok\":false,\"error\":\"没有这个文档\"}"); return; }
            if (method == "GET") { WriteJson(stream, 200, DocJson(name)); return; }
            if (method == "PUT" || method == "POST")
            {
                int dstatus;
                string djson = SaveDocJson(name, body, out dstatus);
                WriteJson(stream, dstatus, djson);
                return;
            }
            WriteJson(stream, 405, "{\"ok\":false,\"error\":\"不支持的方法\"}");
            return;
        }
        if (path == "/api/store")
        {
            if (method == "GET")
            {
                WriteJson(stream, 200, StoreJson());
                return;
            }
            if (method == "PUT" || method == "POST")
            {
                int status;
                string json = SaveJson(body, out status);
                WriteJson(stream, status, json);
                return;
            }
            WriteJson(stream, 405, "{\"ok\":false,\"error\":\"不支持的方法\"}");
            return;
        }
        if (path == "/" || path == "/index.html" || path == "/Planora.html")
        {
            if (!File.Exists(htmlPath)) { WriteText(stream, 404, "404 Not Found"); return; }
            string html = InjectTheme(ReadAllText(htmlPath));
            WriteResponse(stream, 200, "text/html; charset=utf-8", Encoding.UTF8.GetBytes(html));
            return;
        }
        if (path == "/icon.ico" || path == "/favicon.ico")
        {
            if (File.Exists(iconPath)) { WriteResponse(stream, 200, "image/x-icon", File.ReadAllBytes(iconPath)); return; }
        }
        WriteText(stream, 404, "404 Not Found");
    }

    private static string PingJson()
    {
        Dictionary<string, object> payload = new Dictionary<string, object>();
        payload["ok"] = true;
        payload["app"] = AppId;
        payload["version"] = Version;
        payload["port"] = port;
        payload["dataDir"] = dataDir;
        payload["path"] = storePath;
        payload["host"] = "exe";
        return Json.Serialize(payload);
    }

    private static string StoreJson()
    {
        string warning;
        Dictionary<string, string> keys = ReadKeys(out warning, true);
        string savedAt = null;
        try
        {
            if (File.Exists(storePath))
            {
                Dictionary<string, object> doc = Json.DeserializeObject(ReadAllText(storePath)) as Dictionary<string, object>;
                if (doc != null && doc.ContainsKey("savedAt")) savedAt = doc["savedAt"] as string;
            }
        }
        catch (Exception) { }
        Dictionary<string, object> payload = new Dictionary<string, object>();
        payload["ok"] = true;
        payload["path"] = storePath;
        payload["dataDir"] = dataDir;
        payload["savedAt"] = savedAt;
        payload["keys"] = keys;
        payload["warning"] = warning;
        return Json.Serialize(payload);
    }

    private static string SaveJson(byte[] body, out int status)
    {
        status = 400;
        string text = Encoding.UTF8.GetString(body);
        Dictionary<string, object> doc;
        try
        {
            doc = Json.DeserializeObject(text) as Dictionary<string, object>;
        }
        catch (Exception ex)
        {
            return ErrorJson("请求体不是合法 JSON：" + ex.Message);
        }
        if (doc == null || !doc.ContainsKey("keys")) return ErrorJson("缺少 keys 对象");
        Dictionary<string, object> src = doc["keys"] as Dictionary<string, object>;
        if (src == null) return ErrorJson("keys 必须是对象");

        Dictionary<string, string> keys = new Dictionary<string, string>();
        foreach (KeyValuePair<string, object> pair in src)
        {
            string value = pair.Value as string;
            if (value == null) return ErrorJson("值必须是字符串：" + pair.Key);
            keys[pair.Key] = value;
        }
        try
        {
            string savedAt;
            int bytes;
            WriteKeys(keys, out savedAt, out bytes);
            status = 200;
            Dictionary<string, object> payload = new Dictionary<string, object>();
            payload["ok"] = true;
            payload["path"] = storePath;
            payload["savedAt"] = savedAt;
            payload["bytes"] = bytes;
            return Json.Serialize(payload);
        }
        catch (Exception ex)
        {
            Log("写入失败：" + ex.Message);
            status = 500;
            return ErrorJson("写入失败：" + ex.Message);
        }
    }

    /** webcal:// 与 http(s):// 都归一成可抓取的地址；只放行 http/https。 */
    private static string NormalizeFeedUrl(string raw, out string error)
    {
        error = null;
        string text = (raw ?? "").Trim();
        if (text.Length == 0) { error = "地址为空"; return null; }
        if (text.StartsWith("webcal://", StringComparison.OrdinalIgnoreCase))
            text = "https://" + text.Substring("webcal://".Length);
        Uri uri;
        if (!Uri.TryCreate(text, UriKind.Absolute, out uri)) { error = "地址格式不正确"; return null; }
        if (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps)
        {
            error = "只支持 webcal:// 或 http(s):// 地址";
            return null;
        }
        return uri.AbsoluteUri;
    }

    /**
     * 订阅抓取代理：页面在 WebView2 里，本机服务又刻意不开 CORS，
     * 所以跨站的 ICS 只能由本地服务代抓一次，把文本原样带回。
     */
    private static string FetchFeed(byte[] body, out int status)
    {
        status = 400;
        string raw = Encoding.UTF8.GetString(body ?? new byte[0]);
        string url = null;
        try
        {
            Dictionary<string, object> doc = Json.DeserializeObject(raw) as Dictionary<string, object>;
            if (doc != null && doc.ContainsKey("url")) url = doc["url"] as string;
        }
        catch (Exception) { return ErrorJson("请求体不是合法 JSON"); }

        string error;
        string target = NormalizeFeedUrl(url, out error);
        if (target == null) return ErrorJson(error);

        try
        {
            HttpWebRequest request = (HttpWebRequest)WebRequest.Create(target);
            request.UserAgent = "Planora/" + Version;
            request.Accept = "text/calendar, text/plain, */*";
            request.Timeout = FeedTimeoutMs;
            request.ReadWriteTimeout = FeedTimeoutMs;
            request.AllowAutoRedirect = true;
            request.MaximumAutomaticRedirections = 5;
            using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
            {
                if (response.ContentLength > MaxIcsBytes)
                {
                    response.Close();
                    return ErrorJson("日历文件超过 " + MaxIcsBytes + " 字节");
                }
                using (Stream net = response.GetResponseStream())
                using (MemoryStream ms = new MemoryStream())
                {
                    byte[] buf = new byte[81920];
                    int read, total = 0;
                    while ((read = net.Read(buf, 0, buf.Length)) > 0)
                    {
                        total += read;
                        if (total > MaxIcsBytes) return ErrorJson("日历文件超过 " + MaxIcsBytes + " 字节");
                        ms.Write(buf, 0, read);
                    }
                    byte[] data = ms.ToArray();
                    Dictionary<string, object> payload = new Dictionary<string, object>();
                    payload["ok"] = true;
                    payload["url"] = response.ResponseUri.AbsoluteUri;
                    payload["bytes"] = data.Length;
                    payload["text"] = Encoding.UTF8.GetString(data);
                    payload["contentType"] = response.ContentType ?? "";
                    status = 200;
                    return Json.Serialize(payload);
                }
            }
        }
        catch (WebException wex)
        {
            HttpWebResponse hr = wex.Response as HttpWebResponse;
            if (hr != null)
            {
                int code = (int)hr.StatusCode;
                try { hr.Close(); } catch (Exception) { }
                status = 502;
                return ErrorJson("远端返回 " + code + " " + hr.StatusDescription);
            }
            status = 502;
            bool timeout = wex.Status == WebExceptionStatus.Timeout || wex.Status == WebExceptionStatus.RequestCanceled;
            return ErrorJson(timeout
                ? "抓取超时（" + (FeedTimeoutMs / 1000) + " 秒）"
                : "网络不可达：" + (wex.Message ?? "未知错误"));
        }
        catch (Exception ex)
        {
            status = 502;
            return ErrorJson("抓取失败：" + (ex.Message ?? "未知错误"));
        }
    }

    private static string ErrorJson(string message)
    {
        Dictionary<string, object> payload = new Dictionary<string, object>();
        payload["ok"] = false;
        payload["error"] = message;
        return Json.Serialize(payload);
    }

    /** 页面的深浅色偏好存在数据文件里，服务端顺手写进 <html>，省掉一次闪白。 */
    private static string InjectTheme(string html)
    {
        try
        {
            string warning;
            Dictionary<string, string> keys = ReadKeys(out warning, false);
            string rawView;
            if (!keys.TryGetValue(ViewKey, out rawView) || string.IsNullOrEmpty(rawView)) return html;
            Dictionary<string, object> view = Json.DeserializeObject(rawView) as Dictionary<string, object>;
            if (view == null || !view.ContainsKey("theme")) return html;
            string theme = view["theme"] as string;
            if (theme != "day" && theme != "night") return html;   // auto 交给页面按系统偏好判断
            return html.Replace("<html lang=\"zh-CN\" data-theme=\"day\">",
                "<html lang=\"zh-CN\" data-theme=\"" + theme + "\">");
        }
        catch (Exception)
        {
            return html;
        }
    }

    private static string NormalizePath(string raw)
    {
        if (string.IsNullOrEmpty(raw)) return "/";
        int query = raw.IndexOf('?');
        if (query >= 0) raw = raw.Substring(0, query);
        try { raw = Uri.UnescapeDataString(raw); } catch (Exception) { }
        if (raw.Length == 0 || raw[0] != '/') raw = "/" + raw;
        return raw;
    }

    private static Dictionary<string, string> ReadHeaders(NetworkStream stream, out string requestLine)
    {
        requestLine = null;
        Dictionary<string, string> headers = new Dictionary<string, string>();
        int total = 0;
        string line = ReadLine(stream, ref total);
        if (line == null) return headers;
        requestLine = line.Trim();
        while (true)
        {
            line = ReadLine(stream, ref total);
            if (line == null || line.Length == 0) break;
            int colon = line.IndexOf(':');
            if (colon > 0)
            {
                string key = line.Substring(0, colon).Trim().ToLowerInvariant();
                string value = line.Substring(colon + 1).Trim();
                headers[key] = value;
            }
        }
        return headers;
    }

    private static string ReadLine(NetworkStream stream, ref int total)
    {
        using (MemoryStream buffer = new MemoryStream())
        {
            int b = -1;
            while ((b = stream.ReadByte()) >= 0)
            {
                total++;
                if (total > MaxHeaderBytes) return null;
                if (b == 10) break;
                if (b != 13) buffer.WriteByte((byte)b);
            }
            if (b < 0 && buffer.Length == 0) return null;
            return Encoding.UTF8.GetString(buffer.ToArray());
        }
    }

    private static byte[] ReadExactly(NetworkStream stream, int length)
    {
        byte[] data = new byte[length];
        int read = 0;
        while (read < length)
        {
            int n = stream.Read(data, read, length - read);
            if (n <= 0) break;
            read += n;
        }
        if (read == length) return data;
        byte[] shorter = new byte[read];
        Array.Copy(data, shorter, read);
        return shorter;
    }

    private static void WriteJson(NetworkStream stream, int status, string json)
    {
        WriteResponse(stream, status, "application/json; charset=utf-8", Encoding.UTF8.GetBytes(json));
    }

    private static void WriteText(NetworkStream stream, int status, string text)
    {
        WriteResponse(stream, status, "text/plain; charset=utf-8", Encoding.UTF8.GetBytes(text));
    }

    private static void WriteResponse(NetworkStream stream, int status, string contentType, byte[] body)
    {
        StringBuilder head = new StringBuilder();
        head.Append("HTTP/1.1 ").Append(status).Append(' ').Append(Reason(status)).Append("\r\n");
        head.Append("Content-Type: ").Append(contentType).Append("\r\n");
        head.Append("Content-Length: ").Append(body.Length).Append("\r\n");
        head.Append("Cache-Control: no-store\r\n");
        head.Append("Connection: close\r\n\r\n");
        byte[] headBytes = Encoding.ASCII.GetBytes(head.ToString());
        stream.Write(headBytes, 0, headBytes.Length);
        if (body.Length > 0) stream.Write(body, 0, body.Length);
        stream.Flush();
    }

    private static string Reason(int status)
    {
        switch (status)
        {
            case 200: return "OK";
            case 400: return "Bad Request";
            case 404: return "Not Found";
            case 405: return "Method Not Allowed";
            case 413: return "Payload Too Large";
            case 500: return "Internal Server Error";
            default: return "OK";
        }
    }
}
