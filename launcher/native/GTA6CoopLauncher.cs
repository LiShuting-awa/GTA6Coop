using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

namespace GTA6CoopLauncher
{
    internal static class NativeMethods
    {
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        internal static extern IntPtr LoadLibrary(string lpFileName);

        [DllImport("dwmapi.dll")]
        internal static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);
    }

    internal static class ResourceStore
    {
        private static readonly Assembly Self = Assembly.GetExecutingAssembly();
        private static readonly Dictionary<string, byte[]> Cache = new Dictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase);

        internal static byte[] ReadBytes(string name)
        {
            lock (Cache)
            {
                byte[] hit;
                if (Cache.TryGetValue(name, out hit)) return hit;
                using (Stream s = Self.GetManifestResourceStream(name))
                {
                    if (s == null) return null;
                    byte[] data = new byte[s.Length];
                    int offset = 0;
                    while (offset < data.Length)
                    {
                        int n = s.Read(data, offset, data.Length - offset);
                        if (n <= 0) break;
                        offset += n;
                    }
                    Cache[name] = data;
                    return data;
                }
            }
        }

        internal static string ReadText(string name)
        {
            byte[] data = ReadBytes(name);
            return data == null ? null : Encoding.UTF8.GetString(data);
        }

        internal static void InitEmbeddedDependencies(string dataDir)
        {
            AppDomain.CurrentDomain.AssemblyResolve += delegate(object sender, ResolveEventArgs args)
            {
                string shortName = new AssemblyName(args.Name).Name + ".dll";
                byte[] raw = ReadBytes(shortName);
                return raw != null ? Assembly.Load(raw) : null;
            };

            byte[] loaderBytes = ReadBytes("WebView2Loader.dll");
            if (loaderBytes != null)
            {
                string binDir = Path.Combine(dataDir, "bin", "wv2-1.0.3967.48");
                Directory.CreateDirectory(binDir);
                string loaderPath = Path.Combine(binDir, "WebView2Loader.dll");
                bool needWrite = !File.Exists(loaderPath);
                if (!needWrite)
                {
                    try
                    {
                        if (new FileInfo(loaderPath).Length != loaderBytes.Length) needWrite = true;
                    }
                    catch { needWrite = true; }
                }
                if (needWrite)
                {
                    try { File.WriteAllBytes(loaderPath, loaderBytes); } catch { /* locked by running instance */ }
                }
                NativeMethods.LoadLibrary(loaderPath);
            }
        }
    }

    internal sealed class LauncherBackend
    {
        internal const string LAUNCHER_VERSION = "1.2.0";
        internal const int PROTOCOL_VERSION = 2;
        internal const int DEFAULT_PORT = 24888;
        private const uint MAGIC = 0x50433647u; // 'G6CP'
        private const byte TYPE_INFO_REQ = 0x0a;
        private const byte TYPE_INFO_RES = 0x0b;
        private const int BOOK_MAX = 200;
        private const int PLUGIN_LIST_MAX = 64;

        internal readonly string DataDir;
        private readonly string ProfilesFile;
        private readonly string SavesDir;
        private readonly string BookFile;
        private readonly string SelectedFile;
        private readonly string LogFile;
        private readonly object StoreLock = new object();
        private readonly object RunLock = new object();
        private readonly Random Rng = new Random();

        private bool IsRunning;
        private int RunningPid;
        private string RunningStartedAt;
        private string RunningMode;
        private string RunningProfileId;
        private string RunningProfileName;
        private Dictionary<string, object> RunningServer;

        internal LauncherBackend(string dataDir)
        {
            DataDir = dataDir;
            ProfilesFile = Path.Combine(DataDir, "profiles.json");
            SavesDir = Path.Combine(DataDir, "saves");
            BookFile = Path.Combine(DataDir, "servers.json");
            SelectedFile = Path.Combine(DataDir, "selected.json");
            LogFile = Path.Combine(DataDir, "launcher.log");
            EnsureDirs();
        }

        internal void EnsureDirs()
        {
            Directory.CreateDirectory(SavesDir);
        }

        internal void InitLog()
        {
            try
            {
                EnsureDirs();
                if (File.Exists(LogFile) && new FileInfo(LogFile).Length > 1024 * 1024)
                {
                    File.WriteAllText(LogFile, "", Encoding.UTF8);
                }
            }
            catch { }
        }

        internal void Log(string msg)
        {
            try
            {
                File.AppendAllText(LogFile, "[" + DateTime.UtcNow.ToString("o") + "] " + msg + "\r\n", Encoding.UTF8);
            }
            catch { }
        }

        private static JavaScriptSerializer NewJson()
        {
            var s = new JavaScriptSerializer();
            s.MaxJsonLength = int.MaxValue;
            return s;
        }

        private static Dictionary<string, object> ParseJsonDict(string raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return new Dictionary<string, object>();
            try
            {
                object obj = NewJson().DeserializeObject(raw);
                var d = obj as Dictionary<string, object>;
                return d ?? new Dictionary<string, object>();
            }
            catch
            {
                return new Dictionary<string, object>();
            }
        }

        private static string Str(Dictionary<string, object> d, string key, string defVal)
        {
            if (d == null) return defVal;
            object v;
            if (!d.TryGetValue(key, out v) || v == null) return defVal;
            return v as string ?? Convert.ToString(v, CultureInfo.InvariantCulture) ?? defVal;
        }

        private static bool HasNonNull(Dictionary<string, object> d, string key)
        {
            object v;
            return d != null && d.TryGetValue(key, out v) && v != null;
        }

        private static int IntVal(Dictionary<string, object> d, string key, int defVal)
        {
            if (d == null) return defVal;
            object v;
            if (!d.TryGetValue(key, out v) || v == null) return defVal;
            try { return Convert.ToInt32(v, CultureInfo.InvariantCulture); }
            catch { return defVal; }
        }

        private static bool BoolVal(Dictionary<string, object> d, string key, bool defVal)
        {
            if (d == null) return defVal;
            object v;
            if (!d.TryGetValue(key, out v) || v == null) return defVal;
            if (v is bool) return (bool)v;
            bool b;
            return bool.TryParse(Convert.ToString(v, CultureInfo.InvariantCulture), out b) ? b : defVal;
        }

        private static Dictionary<string, object> DictVal(Dictionary<string, object> d, string key)
        {
            if (d == null) return null;
            object v;
            return d.TryGetValue(key, out v) ? v as Dictionary<string, object> : null;
        }

        private static List<object> ListVal(Dictionary<string, object> d, string key)
        {
            if (d == null) return null;
            object v;
            if (!d.TryGetValue(key, out v) || v == null) return null;
            var arr = v as object[];
            if (arr != null) return new List<object>(arr);
            var list = v as ArrayList;
            if (list != null)
            {
                var outList = new List<object>(list.Count);
                foreach (object item in list) outList.Add(item);
                return outList;
            }
            return v as List<object>;
        }

        private static string ReadTextFile(string path)
        {
            try { return File.Exists(path) ? File.ReadAllText(path, Encoding.UTF8) : null; }
            catch { return null; }
        }

        /* ----------------------------------------------------------- 路径探测 */

        internal string FindLarpRoot()
        {
            string forced = (Environment.GetEnvironmentVariable("GTA6COOP_LARP") ?? "").Trim();
            if (!string.IsNullOrEmpty(forced))
            {
                string baseDir = Path.GetFullPath(forced);
                return File.Exists(Path.Combine(baseDir, "bin", "larp.exe")) ? baseDir : null;
            }
            string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            string[] candidates = new[]
            {
                Path.Combine(home, "Desktop", "larp"),
                Path.Combine(home, "OneDrive", "Desktop", "larp"),
                Path.Combine(home, "Desktop", "LARP"),
                @"C:\larp",
                @"D:\larp",
            };
            foreach (string dir in candidates)
            {
                try
                {
                    if (File.Exists(Path.Combine(dir, "bin", "larp.exe"))) return dir;
                }
                catch { }
            }
            return null;
        }

        internal Dictionary<string, string> ReadIniKeys(string modsDir, string[] keys)
        {
            var outMap = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            string ini = string.IsNullOrEmpty(modsDir) ? null : ReadTextFile(Path.Combine(modsDir, "GTA6Coop.ini"));
            if (string.IsNullOrEmpty(ini)) return outMap;
            var keySet = new HashSet<string>(keys, StringComparer.OrdinalIgnoreCase);
            foreach (string line in ini.Split(new[] { "\r\n", "\n" }, StringSplitOptions.None))
            {
                string t = line.Trim();
                if (t.Length == 0 || t[0] == ';' || t[0] == '#' || t[0] == '[') continue;
                int eq = t.IndexOf('=');
                if (eq < 1) continue;
                string k = t.Substring(0, eq).Trim().ToLowerInvariant();
                if (!keySet.Contains(k)) continue;
                string v = t.Substring(eq + 1);
                int cut = v.IndexOfAny(new[] { ';', '#' });
                if (cut >= 0) v = v.Substring(0, cut);
                outMap[k] = v.Trim();
            }
            return outMap;
        }

        internal string ResolveServersFile(string modsDir)
        {
            if (string.IsNullOrEmpty(modsDir)) return "";
            var ini = ReadIniKeys(modsDir, new[] { "servers_file" });
            string fromIni;
            if (ini.TryGetValue("servers_file", out fromIni) && !string.IsNullOrEmpty(fromIni))
            {
                return Path.IsPathRooted(fromIni) ? fromIni : Path.Combine(modsDir, fromIni);
            }
            return Path.Combine(modsDir, "GTA6Coop.servers");
        }

        private static void CountFilesWalk(string dir, ref int files, ref long bytes, ref DateTime maxWrite)
        {
            try
            {
                foreach (string f in Directory.GetFiles(dir))
                {
                    try
                    {
                        var fi = new FileInfo(f);
                        files++;
                        bytes += fi.Length;
                        if (fi.LastWriteTimeUtc > maxWrite) maxWrite = fi.LastWriteTimeUtc;
                    }
                    catch { }
                }
                foreach (string sub in Directory.GetDirectories(dir))
                {
                    CountFilesWalk(sub, ref files, ref bytes, ref maxWrite);
                }
            }
            catch { }
        }

        private static void CountFiles(string dir, out int files, out long bytes, out DateTime maxWrite)
        {
            files = 0;
            bytes = 0;
            maxWrite = DateTime.MinValue;
            if (!string.IsNullOrEmpty(dir) && Directory.Exists(dir))
            {
                CountFilesWalk(dir, ref files, ref bytes, ref maxWrite);
            }
        }

        private static string FindCurrentSave(string titleDir)
        {
            string savesRoot = Path.Combine(titleDir, "saves");
            if (!Directory.Exists(savesRoot)) return null;
            string best = null;
            DateTime bestTime = DateTime.MinValue;
            try
            {
                foreach (string slotDir in Directory.GetDirectories(savesRoot))
                {
                    foreach (string profDir in Directory.GetDirectories(slotDir))
                    {
                        int files;
                        long bytes;
                        DateTime mt;
                        CountFiles(profDir, out files, out bytes, out mt);
                        if (files == 0) continue;
                        if (mt > bestTime) { bestTime = mt; best = profDir; }
                    }
                }
            }
            catch { }
            return best;
        }

        private static void CopyDir(string src, string dst)
        {
            Directory.CreateDirectory(dst);
            foreach (string f in Directory.GetFiles(src))
            {
                File.Copy(f, Path.Combine(dst, Path.GetFileName(f)), true);
            }
            foreach (string d in Directory.GetDirectories(src))
            {
                CopyDir(d, Path.Combine(dst, Path.GetFileName(d)));
            }
        }

        private static void RemoveDirContents(string dir)
        {
            if (!Directory.Exists(dir)) return;
            foreach (string f in Directory.GetFiles(dir)) File.Delete(f);
            foreach (string d in Directory.GetDirectories(dir)) Directory.Delete(d, true);
        }

        internal sealed class PathsInfo
        {
            public string larp = "";
            public string game = "";
            public string saves = "";
            public string titleDir = "";
            public string mods = "";
            public string launchScript = "";
            public string gameDirFile = "";
            public string serversFile = "";
            public bool ok;
            public List<string> problems = new List<string>();
        }

        internal PathsInfo DetectPaths()
        {
            var outInfo = new PathsInfo();
            string larp = FindLarpRoot();
            if (string.IsNullOrEmpty(larp))
            {
                outInfo.problems.Add("找不到 LARP 安装（需要含 bin\\larp.exe 的文件夹）");
                return outInfo;
            }
            outInfo.larp = larp;
            outInfo.mods = Path.Combine(larp, "mods");
            outInfo.launchScript = Path.Combine(larp, "bin", "launch.ps1");
            outInfo.gameDirFile = Path.Combine(larp, "game-dir.txt");
            outInfo.serversFile = ResolveServersFile(outInfo.mods);

            string rawGameDir = ReadTextFile(outInfo.gameDirFile) ?? "";
            string gameDir = rawGameDir.Split(new[] { "\r\n", "\n" }, StringSplitOptions.None)[0].Trim();
            if (!string.IsNullOrEmpty(gameDir) && File.Exists(Path.Combine(gameDir, "game_scarlett_master.exe")))
            {
                outInfo.game = gameDir;
            }
            else
            {
                outInfo.problems.Add("LARP 的 game-dir.txt 没指向有效的游戏文件夹（先跑一次“设置游戏目录”）");
            }

            string dataRoot = Path.Combine(larp, "data");
            string titleDir = "";
            try
            {
                if (Directory.Exists(dataRoot))
                {
                    string[] titles = Directory.GetDirectories(dataRoot);
                    foreach (string t in titles)
                    {
                        if (Directory.Exists(Path.Combine(t, "saves"))) { titleDir = t; break; }
                    }
                    if (string.IsNullOrEmpty(titleDir) && titles.Length > 0) titleDir = titles[0];
                }
            }
            catch { }
            outInfo.titleDir = titleDir;

            if (!string.IsNullOrEmpty(titleDir))
            {
                string saveDir = FindCurrentSave(titleDir);
                if (!string.IsNullOrEmpty(saveDir)) outInfo.saves = saveDir;
                else outInfo.problems.Add("这个 LARP 目录还没有存档（进游戏存一次档就会出现）");
            }
            else
            {
                outInfo.problems.Add("找不到 LARP 的 data 目录");
            }

            outInfo.ok = !string.IsNullOrEmpty(outInfo.larp) && !string.IsNullOrEmpty(outInfo.game) && !string.IsNullOrEmpty(outInfo.saves);
            return outInfo;
        }

        /* ----------------------------------------------------------- 地址与过滤 */

        internal sealed class Endpoint
        {
            public string host;
            public int port;
        }

        internal static Endpoint ParseAddress(string input, int defaultPort)
        {
            string raw = (input ?? "").Trim();
            if (raw.Length == 0) return null;
            raw = Regex.Replace(raw, @"^[a-zA-Z][a-zA-Z0-9+.\-]*://", "");
            raw = Regex.Replace(raw, @"[/\\].*$", "");
            string host = raw;
            int port = defaultPort;

            if (raw.StartsWith("["))
            {
                int close = raw.IndexOf(']');
                if (close < 0) return null;
                host = raw.Substring(1, close - 1).Trim();
                string rest = raw.Substring(close + 1).Trim();
                if (rest.Length > 0)
                {
                    if (!rest.StartsWith(":")) return null;
                    string tail = rest.Substring(1).Trim();
                    if (!Regex.IsMatch(tail, @"^\d{1,5}$")) return null;
                    port = int.Parse(tail, CultureInfo.InvariantCulture);
                }
            }
            else
            {
                int colons = 0;
                foreach (char ch in raw) if (ch == ':') colons++;
                if (colons >= 2)
                {
                    host = raw;
                }
                else
                {
                    int colon = raw.LastIndexOf(':');
                    if (colon > 0 && colon < raw.Length - 1)
                    {
                        string tail = raw.Substring(colon + 1).Trim();
                        if (Regex.IsMatch(tail, @"^\d{1,5}$"))
                        {
                            host = raw.Substring(0, colon).Trim();
                            port = int.Parse(tail, CultureInfo.InvariantCulture);
                        }
                    }
                }
            }

            host = host.Trim();
            if (host.Length == 0 || host.Length > 64) return null;
            if (Regex.IsMatch(host, @"^\.+$")) return null;
            if (port < 1 || port > 65535) return null;

            bool isV6 = host.IndexOf(':') >= 0;
            if (!isV6 && !Regex.IsMatch(host, @"^[A-Za-z0-9._\-]+$")) return null;
            if (isV6)
            {
                string bare = host.Split('%')[0];
                IPAddress ip;
                if (!IPAddress.TryParse(bare, out ip) || ip.AddressFamily != AddressFamily.InterNetworkV6) return null;
            }
            return new Endpoint { host = host, port = port };
        }

        internal static string FormatHostPort(string host, int port)
        {
            string h = host ?? "";
            string wrapped = (h.IndexOf(':') >= 0 && !h.StartsWith("[")) ? ("[" + h + "]") : h;
            return wrapped + ":" + port.ToString(CultureInfo.InvariantCulture);
        }

        internal static string ServerKeyOf(string host, int port)
        {
            return (host ?? "").ToLowerInvariant() + ":" + port.ToString(CultureInfo.InvariantCulture);
        }

        internal static string ServerKeyOf(Dictionary<string, object> s)
        {
            return ServerKeyOf(Str(s, "host", ""), IntVal(s, "port", DEFAULT_PORT));
        }

        internal static string SafeListName(string raw, string fallback)
        {
            string s = (raw ?? "").Replace('|', ' ');
            s = Regex.Replace(s, @"[\r\n\t]+", " ");
            var sb = new StringBuilder();
            var enumerator = StringInfo.GetTextElementEnumerator(s);
            while (enumerator.MoveNext())
            {
                string elem = enumerator.GetTextElement();
                if (elem.Length == 1)
                {
                    int cp = elem[0];
                    if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) continue;
                }
                sb.Append(elem);
            }
            string cleaned = sb.ToString().Trim();
            if (cleaned.Length > 64) cleaned = cleaned.Substring(0, 64);

            int bytes = 0;
            var cut = new StringBuilder();
            var e2 = StringInfo.GetTextElementEnumerator(cleaned);
            while (e2.MoveNext())
            {
                string elem = e2.GetTextElement();
                int sz = Encoding.UTF8.GetByteCount(elem);
                if (bytes + sz > 32) break;
                bytes += sz;
                cut.Append(elem);
            }
            string res = cut.ToString().Trim();
            if (res.Length > 0) return res;
            string fb = (fallback ?? "").Trim();
            return fb.Length > 0 ? fb : "未命名服务器";
        }

        internal static string SafeListValue(string raw)
        {
            string s = raw ?? "";
            var sb = new StringBuilder();
            var enumerator = StringInfo.GetTextElementEnumerator(s);
            while (enumerator.MoveNext())
            {
                string elem = enumerator.GetTextElement();
                if (elem == "|") continue;
                if (elem.Length == 1)
                {
                    int cp = elem[0];
                    if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) continue;
                }
                sb.Append(elem);
                if (sb.Length >= 64) break;
            }
            string res = sb.ToString();
            return res.Length > 64 ? res.Substring(0, 64) : res;
        }

        /* ----------------------------------------------------------- 角色档案 */

        private Dictionary<string, object> LoadProfilesUnlocked()
        {
            EnsureDirs();
            string raw = ReadTextFile(ProfilesFile);
            if (string.IsNullOrEmpty(raw))
            {
                return new Dictionary<string, object>
                {
                    { "profiles", new List<object>() },
                    { "nextId", 1 },
                };
            }
            var data = ParseJsonDict(raw);
            var list = ListVal(data, "profiles") ?? new List<object>();
            int nextId = IntVal(data, "nextId", list.Count + 1);
            if (nextId < 1) nextId = list.Count + 1;
            return new Dictionary<string, object>
            {
                { "profiles", list },
                { "nextId", nextId },
            };
        }

        private void SaveProfilesUnlocked(Dictionary<string, object> data)
        {
            EnsureDirs();
            File.WriteAllText(ProfilesFile, NewJson().Serialize(data), Encoding.UTF8);
        }

        private static Dictionary<string, object> SanitizeProfile(Dictionary<string, object> input, Dictionary<string, object> existing)
        {
            var p = existing != null
                ? new Dictionary<string, object>(existing)
                : new Dictionary<string, object>();

            string defName = Str(p, "name", "新角色");
            string name = HasNonNull(input, "name") ? Str(input, "name", defName) : defName;
            if (name.Length > 32) name = name.Substring(0, 32);
            name = name.Trim();
            if (name.Length == 0) name = "新角色";
            p["name"] = name;

            string defNick = Str(p, "nickname", name);
            string nick = HasNonNull(input, "nickname") ? Str(input, "nickname", defNick) : defNick;
            if (nick.Length > 24) nick = nick.Substring(0, 24);
            p["nickname"] = nick;

            var oldSrv = DictVal(p, "server");
            string oldHost = Str(oldSrv, "host", "127.0.0.1");
            int oldPort = IntVal(oldSrv, "port", DEFAULT_PORT);
            string oldPw = Str(oldSrv, "password", "");

            var srvIn = DictVal(input, "server");
            Endpoint addr = null;
            if (srvIn != null && HasNonNull(srvIn, "host"))
            {
                string h = Str(srvIn, "host", "");
                string portPart = HasNonNull(srvIn, "port") ? Str(srvIn, "port", "") : "";
                addr = ParseAddress(h + ":" + portPart, oldPort);
            }
            if (addr == null) addr = new Endpoint { host = oldHost, port = oldPort };
            string pw = (srvIn != null && HasNonNull(srvIn, "password")) ? Str(srvIn, "password", oldPw) : oldPw;
            p["server"] = new Dictionary<string, object>
            {
                { "host", addr.host },
                { "port", addr.port },
                { "password", SafeListValue(pw) },
            };

            var syncIn = DictVal(input, "sync");
            var oldSync = DictVal(p, "sync");
            bool anim = syncIn != null ? BoolVal(syncIn, "anim", true) : (oldSync != null ? BoolVal(oldSync, "anim", true) : true);
            bool veh = syncIn != null ? BoolVal(syncIn, "vehicle", true) : (oldSync != null ? BoolVal(oldSync, "vehicle", true) : true);
            bool wpn = syncIn != null ? BoolVal(syncIn, "weapon", true) : (oldSync != null ? BoolVal(oldSync, "weapon", true) : true);
            p["sync"] = new Dictionary<string, object>
            {
                { "anim", anim },
                { "vehicle", veh },
                { "weapon", wpn },
            };

            int hz = IntVal(input, "hz", IntVal(p, "hz", 20));
            if (hz < 5 || hz > 50) hz = IntVal(p, "hz", 20);
            if (hz < 5 || hz > 50) hz = 20;
            p["hz"] = hz;
            p["updatedAt"] = DateTime.UtcNow.ToString("o");
            return p;
        }

        /* ----------------------------------------------------------- 收藏与选定 */

        private List<Dictionary<string, object>> LoadBookUnlocked()
        {
            string raw = ReadTextFile(BookFile);
            var outList = new List<Dictionary<string, object>>();
            if (string.IsNullOrEmpty(raw)) return outList;
            var d = ParseJsonDict(raw);
            var arr = ListVal(d, "servers");
            if (arr == null) return outList;
            foreach (object item in arr)
            {
                var srv = item as Dictionary<string, object>;
                if (srv == null) continue;
                string host = Str(srv, "host", "");
                int port = IntVal(srv, "port", 0);
                if (string.IsNullOrEmpty(host) || port < 1 || port > 65535) continue;
                outList.Add(srv);
                if (outList.Count >= BOOK_MAX) break;
            }
            return outList;
        }

        private void SaveBookUnlocked(List<Dictionary<string, object>> servers)
        {
            EnsureDirs();
            if (servers.Count > BOOK_MAX) servers = servers.GetRange(0, BOOK_MAX);
            var payload = new Dictionary<string, object> { { "servers", servers } };
            File.WriteAllText(BookFile, NewJson().Serialize(payload), Encoding.UTF8);
        }

        private static Dictionary<string, object> SanitizeServerEntry(Dictionary<string, object> input, Dictionary<string, object> existing)
        {
            var p = existing != null ? new Dictionary<string, object>(existing) : new Dictionary<string, object>();
            int defPort = IntVal(p, "port", DEFAULT_PORT);
            string addrStr = (HasNonNull(input, "host") || HasNonNull(input, "port"))
                ? FormatHostPort(Str(input, "host", ""), IntVal(input, "port", defPort))
                : Str(input, "address", "");
            Endpoint addr = ParseAddress(addrStr, defPort);
            if (addr == null) return null;

            p["host"] = addr.host;
            p["port"] = addr.port;
            p["name"] = SafeListName(Str(input, "name", Str(p, "name", "")), addr.host + ":" + addr.port);
            string pw = HasNonNull(input, "password") ? Str(input, "password", "") : Str(p, "password", "");
            p["password"] = SafeListValue(pw);
            string src = HasNonNull(input, "source") ? Str(input, "source", "manual") : Str(p, "source", "manual");
            if (src.Length > 12) src = src.Substring(0, 12);
            p["source"] = src;

            if (input.ContainsKey("routes"))
            {
                var rawRoutes = new List<object>();
                object rv = input["routes"];
                var listObj = ListVal(input, "routes");
                if (listObj != null) rawRoutes = listObj;
                else if (rv is string)
                {
                    foreach (string tok in Regex.Split((string)rv, @"[,;\s]+"))
                    {
                        if (!string.IsNullOrEmpty(tok)) rawRoutes.Add(tok);
                    }
                }
                string selfKey = ServerKeyOf(addr.host, addr.port);
                var routes = new List<Dictionary<string, object>>();
                var seenKeys = new HashSet<string>();
                int limit = Math.Min(8, rawRoutes.Count);
                for (int i = 0; i < limit; i++)
                {
                    object item = rawRoutes[i];
                    Endpoint a = null;
                    var rd = item as Dictionary<string, object>;
                    if (rd != null && HasNonNull(rd, "host"))
                    {
                        a = ParseAddress(FormatHostPort(Str(rd, "host", ""), IntVal(rd, "port", addr.port)), addr.port);
                    }
                    else if (item != null)
                    {
                        a = ParseAddress(Convert.ToString(item, CultureInfo.InvariantCulture), addr.port);
                    }
                    if (a == null) continue;
                    string k = ServerKeyOf(a.host, a.port);
                    if (k == selfKey || seenKeys.Contains(k)) continue;
                    seenKeys.Add(k);
                    routes.Add(new Dictionary<string, object> { { "host", a.host }, { "port", a.port } });
                    if (routes.Count >= 4) break;
                }
                if (routes.Count > 0) p["routes"] = routes;
                else p.Remove("routes");
            }

            if (!HasNonNull(p, "addedAt")) p["addedAt"] = DateTime.UtcNow.ToString("o");
            p["updatedAt"] = DateTime.UtcNow.ToString("o");
            return p;
        }

        private Dictionary<string, object> UpsertServerUnlocked(Dictionary<string, object> input, List<Dictionary<string, object>> book, out string error)
        {
            error = null;
            string probeStr = (HasNonNull(input, "host") || HasNonNull(input, "port"))
                ? (Str(input, "host", "") + ":" + Str(input, "port", ""))
                : Str(input, "address", "");
            Endpoint probe = ParseAddress(probeStr, DEFAULT_PORT);
            Dictionary<string, object> existing = null;
            if (probe != null)
            {
                string pk = ServerKeyOf(probe.host, probe.port);
                foreach (var s in book)
                {
                    if (ServerKeyOf(s) == pk) { existing = s; break; }
                }
            }
            var entry = SanitizeServerEntry(input, existing);
            if (entry == null)
            {
                error = "地址不合法（例：192.168.1.20:24888）";
                return null;
            }
            string key = ServerKeyOf(entry);
            int idx = -1;
            for (int i = 0; i < book.Count; i++)
            {
                if (ServerKeyOf(book[i]) == key) { idx = i; break; }
            }
            if (idx >= 0)
            {
                var prev = book[idx];
                entry["id"] = Str(prev, "id", "");
                entry["addedAt"] = Str(prev, "addedAt", DateTime.UtcNow.ToString("o"));
                if (input.ContainsKey("routes") && !entry.ContainsKey("routes")) entry.Remove("routes");
                book[idx] = entry;
                SaveBookUnlocked(book);
                return entry;
            }
            byte[] rb = new byte[2];
            Rng.NextBytes(rb);
            entry["id"] = "s" + DateTimeOffset.UtcNow.ToUnixTimeMilliseconds().ToString(CultureInfo.InvariantCulture) + BitConverter.ToString(rb).Replace("-", "").ToLowerInvariant();
            book.Insert(0, entry);
            SaveBookUnlocked(book);
            return entry;
        }

        private Dictionary<string, object> LoadSelectionUnlocked()
        {
            string raw = ReadTextFile(SelectedFile);
            if (string.IsNullOrEmpty(raw))
            {
                return new Dictionary<string, object> { { "server", null }, { "profileId", null } };
            }
            var s = ParseJsonDict(raw);
            string host = Str(s, "host", "");
            int port = IntVal(s, "port", 0);
            Dictionary<string, object> srv = null;
            if (!string.IsNullOrEmpty(host) && port >= 1 && port <= 65535)
            {
                srv = new Dictionary<string, object>
                {
                    { "host", host },
                    { "port", port },
                    { "name", Str(s, "name", host + ":" + port) },
                    { "at", Str(s, "at", null) },
                };
            }
            object pidObj;
            string pid = (s.TryGetValue("profileId", out pidObj) && pidObj is string) ? (string)pidObj : null;
            return new Dictionary<string, object> { { "server", srv }, { "profileId", pid } };
        }

        private void SaveSelectionUnlocked(Dictionary<string, object> server, string profileId, bool hasProfileId)
        {
            EnsureDirs();
            var cur = LoadSelectionUnlocked();
            var useSrv = server ?? DictVal(cur, "server");
            if (useSrv == null || string.IsNullOrEmpty(Str(useSrv, "host", "")) || IntVal(useSrv, "port", 0) <= 0) return;
            string usePid = hasProfileId ? profileId : Str(cur, "profileId", null);
            var payload = new Dictionary<string, object>
            {
                { "host", Str(useSrv, "host", null) },
                { "port", IntVal(useSrv, "port", DEFAULT_PORT) },
                { "name", Str(useSrv, "name", null) },
                { "profileId", usePid },
                { "at", DateTime.UtcNow.ToString("o") },
            };
            try { File.WriteAllText(SelectedFile, NewJson().Serialize(payload), Encoding.UTF8); } catch { }
        }

        /* ----------------------------------------------------------- 外挂清单与 INI */

        private static List<Dictionary<string, object>> ParsePluginServerList(string file)
        {
            var outList = new List<Dictionary<string, object>>();
            string raw = string.IsNullOrEmpty(file) ? null : ReadTextFile(file);
            if (string.IsNullOrEmpty(raw)) return outList;
            foreach (string line in raw.Split(new[] { "\r\n", "\n" }, StringSplitOptions.None))
            {
                string t = line.Trim();
                if (t.Length == 0 || t.StartsWith("#") || t.StartsWith(";")) continue;
                string[] parts = t.Split('|');
                for (int i = 0; i < parts.Length; i++) parts[i] = parts[i].Trim();
                string addrStr = parts.Length >= 2 ? parts[1] : parts[0];
                Endpoint parsed = ParseAddress(addrStr, DEFAULT_PORT);
                if (parsed == null) continue;
                outList.Add(new Dictionary<string, object>
                {
                    { "name", parts[0].Length > 0 ? parts[0] : (parsed.host + ":" + parsed.port) },
                    { "host", parsed.host },
                    { "port", parsed.port },
                    { "password", parts.Length >= 3 ? parts[2] : "" },
                    { "source", "file" },
                });
                if (outList.Count >= PLUGIN_LIST_MAX) break;
            }
            return outList;
        }

        private static int WritePluginServerList(string serversFile, List<Dictionary<string, object>> entries, string preferredKey)
        {
            if (string.IsNullOrEmpty(serversFile)) return 0;
            string dir = Path.GetDirectoryName(serversFile);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            var sorted = new List<Dictionary<string, object>>(entries);
            sorted.Sort(delegate(Dictionary<string, object> a, Dictionary<string, object> b)
            {
                int ap = (!string.IsNullOrEmpty(preferredKey) && ServerKeyOf(a) == preferredKey) ? 0 : 1;
                int bp = (!string.IsNullOrEmpty(preferredKey) && ServerKeyOf(b) == preferredKey) ? 0 : 1;
                return ap.CompareTo(bp);
            });

            var seen = new HashSet<string>();
            var ordered = new List<Dictionary<string, object>>();
            foreach (var s in sorted)
            {
                string k = ServerKeyOf(s);
                if (seen.Contains(k)) continue;
                seen.Add(k);
                ordered.Add(s);
                if (ordered.Count >= PLUGIN_LIST_MAX) break;
            }

            var lines = new List<string>
            {
                "# 由 GTA6Coop 启动器生成 —— 手改会被下次同步盖掉。",
                "# 要长期保留请在启动器里添加（游戏内 F7 按 A 加的也会被插件自己追加）。",
                ""
            };
            foreach (var s in ordered)
            {
                string host = Str(s, "host", "");
                int port = IntVal(s, "port", DEFAULT_PORT);
                string nm = SafeListName(Str(s, "name", ""), FormatHostPort(host, port));
                string pw = SafeListValue(Str(s, "password", ""));
                lines.Add(nm + " | " + FormatHostPort(host, port) + " | " + pw);
            }
            File.WriteAllText(serversFile, string.Join("\r\n", lines.ToArray()) + "\r\n", new UTF8Encoding(false));
            return ordered.Count;
        }

        private Dictionary<string, object> WritePluginConfigUnlocked(PathsInfo paths, Dictionary<string, object> profile, Dictionary<string, object> serverOverride)
        {
            string mods = paths.mods;
            Directory.CreateDirectory(mods);
            var srv = serverOverride ?? DictVal(profile, "server");
            string srvHost = Str(srv, "host", "127.0.0.1");
            int srvPort = IntVal(srv, "port", DEFAULT_PORT);
            string srvPw = Str(srv, "password", "");

            string iniPath = Path.Combine(mods, "GTA6Coop.ini");
            string ini = ReadTextFile(iniPath);
            if (string.IsNullOrEmpty(ini)) ini = ResourceStore.ReadText("GTA6Coop.ini.example") ?? "";

            ini = SetIniKey(ini, "host", srvHost);
            ini = SetIniKey(ini, "port", srvPort.ToString(CultureInfo.InvariantCulture));
            ini = SetIniKey(ini, "password", srvPw);
            ini = SetIniKey(ini, "name", Str(profile, "nickname", "玩家"));
            ini = SetIniKey(ini, "hz", IntVal(profile, "hz", 20).ToString(CultureInfo.InvariantCulture));
            var sync = DictVal(profile, "sync");
            ini = SetIniKey(ini, "sync_anim", BoolVal(sync, "anim", true) ? "1" : "0");
            ini = SetIniKey(ini, "sync_vehicle", BoolVal(sync, "vehicle", true) ? "1" : "0");
            ini = SetIniKey(ini, "sync_weapon", BoolVal(sync, "weapon", true) ? "1" : "0");
            File.WriteAllText(iniPath, ini, new UTF8Encoding(false));

            string serversPath = ResolveServersFile(mods);
            var book = LoadBookUnlocked();
            string err;
            UpsertServerUnlocked(new Dictionary<string, object>
            {
                { "host", srvHost },
                { "port", srvPort },
                { "name", Str(srv, "name", FormatHostPort(srvHost, srvPort)) },
                { "password", srvPw },
                { "source", Str(srv, "source", "played") },
            }, book, out err);
            int listed = WritePluginServerList(serversPath, book, ServerKeyOf(srvHost, srvPort));
            return new Dictionary<string, object>
            {
                { "iniPath", iniPath },
                { "serversPath", serversPath },
                { "listed", listed },
            };
        }

        private static string SetIniKey(string text, string key, string value)
        {
            var re = new Regex(@"^([ \t]*)" + Regex.Escape(key) + @"[ \t]*=.*$", RegexOptions.Multiline);
            if (re.IsMatch(text))
            {
                return re.Replace(text, delegate(Match m) { return m.Groups[1].Value + key + " = " + value; }, 1);
            }
            return text.TrimEnd() + "\n" + key + " = " + value + "\n";
        }

        /* ----------------------------------------------------------- UDP 探测与 LAN */

        private byte[] BuildInfoReq()
        {
            byte[] pkt = new byte[12];
            BitConverter.GetBytes(MAGIC).CopyTo(pkt, 0);
            pkt[4] = (byte)PROTOCOL_VERSION;
            pkt[5] = TYPE_INFO_REQ;
            byte[] nonce = new byte[4];
            lock (Rng) Rng.NextBytes(nonce);
            Array.Copy(nonce, 0, pkt, 8, 4);
            return pkt;
        }

        private static Dictionary<string, object> ParseInfoRes(byte[] buf)
        {
            if (buf == null || buf.Length < 26) return null;
            if (BitConverter.ToUInt32(buf, 0) != MAGIC) return null;
            if (buf[4] != PROTOCOL_VERSION) return null;
            if (buf[5] != TYPE_INFO_RES) return null;
            int nameLen = buf[21];
            if (22 + nameLen + 4 > buf.Length) return null;
            return new Dictionary<string, object>
            {
                { "players", (int)buf[16] },
                { "maxPlayers", (int)buf[17] },
                { "hz", (int)BitConverter.ToUInt16(buf, 18) },
                { "passwordRequired", buf[20] != 0 },
                { "serverName", Encoding.UTF8.GetString(buf, 22, nameLen) },
                { "uptimeSec", (long)BitConverter.ToUInt32(buf, 22 + nameLen) },
            };
        }

        private static string SocketErrorToChinese(SocketError code)
        {
            switch (code)
            {
                case SocketError.NetworkUnreachable: return "本机没有可用的 IPv6 路由";
                case SocketError.HostUnreachable: return "地址不可达（对方不在线或防火墙阻挡）";
                case SocketError.NetworkDown: return "网络未连接";
                case SocketError.AccessDenied: return "被系统封锁（防火墙 / 权限）";
                case SocketError.TimedOut: return "没有回应";
                default: return code.ToString();
            }
        }

        private async Task<Dictionary<string, object>> ProbeServerAsync(string host, int port, int timeoutMs)
        {
            var sw = Stopwatch.StartNew();
            bool v6 = (host ?? "").IndexOf(':') >= 0;
            UdpClient udp = null;
            try
            {
                udp = new UdpClient(v6 ? AddressFamily.InterNetworkV6 : AddressFamily.InterNetwork);
                udp.Client.ReceiveTimeout = timeoutMs;
                byte[] req = BuildInfoReq();

                IPAddress ip;
                string bareHost = (host ?? "").Split('%')[0];
                if (IPAddress.TryParse(bareHost, out ip))
                {
                    await udp.SendAsync(req, req.Length, new IPEndPoint(ip, port)).ConfigureAwait(false);
                }
                else
                {
                    await udp.SendAsync(req, req.Length, host, port).ConfigureAwait(false);
                }

                long deadline = sw.ElapsedMilliseconds + timeoutMs;
                while (true)
                {
                    long remain = deadline - sw.ElapsedMilliseconds;
                    if (remain <= 0) break;
                    Task<UdpReceiveResult> recvTask = udp.ReceiveAsync();
                    Task done = await Task.WhenAny(recvTask, Task.Delay((int)remain)).ConfigureAwait(false);
                    if (done != recvTask) break;
                    UdpReceiveResult res = await recvTask.ConfigureAwait(false);
                    var info = ParseInfoRes(res.Buffer);
                    if (info == null) continue;
                    info["reachable"] = true;
                    info["pingMs"] = (int)Math.Max(0, sw.ElapsedMilliseconds);
                    return info;
                }
                return new Dictionary<string, object> { { "reachable", false }, { "error", "没有回应" } };
            }
            catch (SocketException sex)
            {
                return new Dictionary<string, object> { { "reachable", false }, { "error", SocketErrorToChinese(sex.SocketErrorCode) }, { "code", sex.SocketErrorCode.ToString() } };
            }
            catch (Exception ex)
            {
                return new Dictionary<string, object> { { "reachable", false }, { "error", ex.Message } };
            }
            finally
            {
                if (udp != null) try { udp.Close(); } catch { }
            }
        }

        private static List<string> BroadcastTargets()
        {
            var set = new HashSet<string> { "255.255.255.255" };
            try
            {
                foreach (NetworkInterface ni in NetworkInterface.GetAllNetworkInterfaces())
                {
                    if (ni.OperationalStatus != OperationalStatus.Up) continue;
                    if (ni.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
                    foreach (UnicastIPAddressInformation ua in ni.GetIPProperties().UnicastAddresses)
                    {
                        if (ua.Address.AddressFamily != AddressFamily.InterNetwork || ua.IPv4Mask == null) continue;
                        byte[] ip = ua.Address.GetAddressBytes();
                        byte[] mask = ua.IPv4Mask.GetAddressBytes();
                        if (ip.Length != 4 || mask.Length != 4) continue;
                        byte[] bcast = new byte[4];
                        for (int i = 0; i < 4; i++) bcast[i] = (byte)(ip[i] | (~mask[i] & 0xff));
                        set.Add(new IPAddress(bcast).ToString());
                    }
                }
            }
            catch { }
            return new List<string>(set);
        }

        private static string RouteFingerprint(Dictionary<string, object> r)
        {
            if (!BoolVal(r, "reachable", false)) return null;
            string name = Str(r, "serverName", "");
            if (string.IsNullOrEmpty(name)) return null;
            return name + "|" + IntVal(r, "maxPlayers", 0) + "|" + IntVal(r, "hz", 0) + "|" + (BoolVal(r, "passwordRequired", false) ? "1" : "0");
        }

        private static List<Dictionary<string, object>> GroupRoutes(List<Dictionary<string, object>> rows, int uptimeTolerance)
        {
            var groups = new List<KeyValuePair<string, List<Dictionary<string, object>>>>();
            foreach (var r in rows)
            {
                string fp = RouteFingerprint(r);
                List<Dictionary<string, object>> bucket = null;
                if (fp != null)
                {
                    long upR = HasNonNull(r, "uptimeSec") ? Convert.ToInt64(r["uptimeSec"]) : -1000000000L;
                    foreach (var g in groups)
                    {
                        if (g.Key != fp) continue;
                        var prim = g.Value[0];
                        long upP = HasNonNull(prim, "uptimeSec") ? Convert.ToInt64(prim["uptimeSec"]) : -1000000000L;
                        if (Math.Abs(upP - upR) <= uptimeTolerance) { bucket = g.Value; break; }
                    }
                }
                if (bucket != null) bucket.Add(r);
                else groups.Add(new KeyValuePair<string, List<Dictionary<string, object>>>(fp, new List<Dictionary<string, object>> { r }));
            }

            var outList = new List<Dictionary<string, object>>();
            foreach (var g in groups)
            {
                var prim = new Dictionary<string, object>(g.Value[0]);
                if (g.Value.Count > 1)
                {
                    var extras = g.Value.GetRange(1, g.Value.Count - 1);
                    extras.Sort(delegate(Dictionary<string, object> a, Dictionary<string, object> b)
                    {
                        return IntVal(a, "pingMs", 1000000000).CompareTo(IntVal(b, "pingMs", 1000000000));
                    });
                    var alts = new List<Dictionary<string, object>>();
                    var routes = new List<string>();
                    foreach (var ex in extras)
                    {
                        string h = Str(ex, "host", "");
                        int p = IntVal(ex, "port", DEFAULT_PORT);
                        alts.Add(new Dictionary<string, object> { { "host", h }, { "port", p }, { "pingMs", IntVal(ex, "pingMs", 0) } });
                        routes.Add(h + ":" + p);
                    }
                    prim["alternates"] = alts;
                    prim["routes"] = routes;
                }
                outList.Add(prim);
            }
            return outList;
        }

        private async Task<List<Dictionary<string, object>>> ScanLanAsync(List<int> ports, int timeoutMs)
        {
            if (ports.Count == 0) ports.Add(DEFAULT_PORT);
            if (ports.Count > 12) ports = ports.GetRange(0, 12);
            var targets = BroadcastTargets();
            if (targets.Count > 32) targets = targets.GetRange(0, 32);

            var found = new Dictionary<string, Dictionary<string, object>>();
            var sw = Stopwatch.StartNew();
            UdpClient udp = null;
            try
            {
                udp = new UdpClient(new IPEndPoint(IPAddress.Any, 0));
                udp.EnableBroadcast = true;
                byte[] pkt = BuildInfoReq();
                foreach (int port in ports)
                {
                    foreach (string t in targets)
                    {
                        try
                        {
                            IPAddress ip = IPAddress.Parse(t);
                            udp.Send(pkt, pkt.Length, new IPEndPoint(ip, port));
                        }
                        catch { }
                    }
                }

                long deadline = sw.ElapsedMilliseconds + timeoutMs;
                while (true)
                {
                    long remain = deadline - sw.ElapsedMilliseconds;
                    if (remain <= 0) break;
                    Task<UdpReceiveResult> recvTask = udp.ReceiveAsync();
                    Task done = await Task.WhenAny(recvTask, Task.Delay((int)remain)).ConfigureAwait(false);
                    if (done != recvTask) break;
                    UdpReceiveResult res = await recvTask.ConfigureAwait(false);
                    var parsed = ParseInfoRes(res.Buffer);
                    if (parsed == null) continue;
                    string host = res.RemoteEndPoint.Address.ToString();
                    int port = res.RemoteEndPoint.Port;
                    string key = host + ":" + port;
                    if (found.ContainsKey(key)) continue;
                    parsed["host"] = host;
                    parsed["port"] = port;
                    parsed["reachable"] = true;
                    parsed["discovered"] = true;
                    parsed["pingMs"] = (int)Math.Max(0, sw.ElapsedMilliseconds);
                    found[key] = parsed;
                }
            }
            catch { }
            finally
            {
                if (udp != null) try { udp.Close(); } catch { }
            }

            var grouped = GroupRoutes(new List<Dictionary<string, object>>(found.Values), 3);
            grouped.Sort(delegate(Dictionary<string, object> a, Dictionary<string, object> b)
            {
                return IntVal(a, "pingMs", 0).CompareTo(IntVal(b, "pingMs", 0));
            });
            return grouped;
        }

        private List<Dictionary<string, object>> CollectKnownServersUnlocked(PathsInfo paths)
        {
            var book = LoadBookUnlocked();
            var byKey = new Dictionary<string, Dictionary<string, object>>();
            Action<Dictionary<string, object>> add = delegate(Dictionary<string, object> e)
            {
                if (e == null) return;
                string h = Str(e, "host", "");
                int p = IntVal(e, "port", 0);
                if (string.IsNullOrEmpty(h) || p <= 0) return;
                string k = ServerKeyOf(h, p);
                if (!byKey.ContainsKey(k)) byKey[k] = e;
            };

            foreach (var s in book) add(s);
            var sel = LoadSelectionUnlocked();
            var selSrv = DictVal(sel, "server");
            if (selSrv != null)
            {
                var copy = new Dictionary<string, object>(selSrv);
                copy["source"] = "selected";
                add(copy);
            }
            foreach (var s in ParsePluginServerList(paths.serversFile)) add(s);
            var profData = LoadProfilesUnlocked();
            foreach (object item in ListVal(profData, "profiles"))
            {
                var prof = item as Dictionary<string, object>;
                var ps = DictVal(prof, "server");
                string ph = Str(ps, "host", "");
                if (!string.IsNullOrEmpty(ph))
                {
                    int pp = IntVal(ps, "port", DEFAULT_PORT);
                    add(new Dictionary<string, object>
                    {
                        { "name", Str(ps, "name", ph + ":" + pp) },
                        { "host", ph },
                        { "port", pp },
                        { "password", Str(ps, "password", "") },
                        { "source", "profile" },
                    });
                }
            }

            var all = new List<Dictionary<string, object>>(byKey.Values);
            string selKey = selSrv != null ? ServerKeyOf(selSrv) : null;
            all.Sort(delegate(Dictionary<string, object> a, Dictionary<string, object> b)
            {
                int ao = (!string.IsNullOrEmpty(selKey) && ServerKeyOf(a) == selKey) ? 0 : 1;
                int bo = (!string.IsNullOrEmpty(selKey) && ServerKeyOf(b) == selKey) ? 0 : 1;
                return ao.CompareTo(bo);
            });
            return all;
        }

        /* ----------------------------------------------------------- 游戏启动与进程 */

        private bool IsGameRunning()
        {
            lock (RunLock)
            {
                if (!IsRunning || RunningPid <= 0) return false;
                try
                {
                    Process p = Process.GetProcessById(RunningPid);
                    if (!p.HasExited) return true;
                }
                catch { }
                IsRunning = false;
                RunningPid = 0;
                RunningStartedAt = null;
                RunningMode = null;
                RunningProfileId = null;
                RunningProfileName = null;
                RunningServer = null;
                return false;
            }
        }

        internal sealed class LaunchException : Exception
        {
            public readonly string Code;
            public LaunchException(string msg, string code) : base(msg) { Code = code; }
        }

        private void AssertLaunchable(PathsInfo paths, bool force)
        {
            if (IsGameRunning()) throw new LaunchException("游戏已经在运行中", "ALREADY_RUNNING");
            if (string.IsNullOrEmpty(paths.larp)) throw new LaunchException("找不到 LARP 安装（需要含 bin\\larp.exe 的文件夹）", "NO_LARP");
            if (string.IsNullOrEmpty(paths.mods)) throw new LaunchException("LARP 目录下没有 mods 文件夹", "NO_MODS");
            if (!File.Exists(paths.launchScript)) throw new LaunchException("找不到 LARP 启动脚本：" + paths.launchScript, "NO_SCRIPT");
            if (!force && !File.Exists(Path.Combine(paths.mods, "GTA6Coop.asi")))
            {
                throw new LaunchException("mods 里没有 GTA6Coop.asi —— 现在启动能进游戏但不会联机。把外挂放进 " + paths.mods + " 再按一次，或选“照常启动”", "NO_PLUGIN");
            }
            if (!force && !File.Exists(Path.Combine(paths.mods, "ViceHook.dll")))
            {
                throw new LaunchException("mods 里没有 ViceHook.dll（外挂的载入器），外挂不会被载起。请先安装 ViceHook", "NO_HOOK");
            }
        }

        private Dictionary<string, object> LaunchGameUnlocked(PathsInfo paths, Dictionary<string, object> profile, string mode, Dictionary<string, object> serverOverride, bool force)
        {
            AssertLaunchable(paths, force);
            var written = WritePluginConfigUnlocked(paths, profile, serverOverride);
            string args = "-NoProfile -ExecutionPolicy Bypass -File \"" + paths.launchScript + "\"";
            if (mode == "S") args += " -SeriesS";

            var psi = new ProcessStartInfo
            {
                FileName = "powershell.exe",
                Arguments = args,
                WorkingDirectory = paths.larp,
                UseShellExecute = false,
                CreateNoWindow = false,
            };
            Process proc = Process.Start(psi);
            var srv = serverOverride ?? DictVal(profile, "server");
            string sh = Str(srv, "host", "127.0.0.1");
            int sp = IntVal(srv, "port", DEFAULT_PORT);
            string sn = Str(srv, "name", sh + ":" + sp);

            lock (RunLock)
            {
                IsRunning = true;
                RunningPid = proc != null ? proc.Id : 0;
                RunningStartedAt = DateTime.UtcNow.ToString("o");
                RunningMode = mode == "S" ? "S" : "X";
                RunningProfileId = Str(profile, "id", "");
                RunningProfileName = Str(profile, "name", "");
                RunningServer = new Dictionary<string, object> { { "host", sh }, { "port", sp }, { "name", sn } };
            }
            SaveSelectionUnlocked(new Dictionary<string, object> { { "host", sh }, { "port", sp }, { "name", sn } }, Str(profile, "id", null), true);

            return new Dictionary<string, object>
            {
                { "game", true },
                { "pid", RunningPid },
                { "startedAt", RunningStartedAt },
                { "mode", RunningMode },
                { "profileId", RunningProfileId },
                { "profileName", RunningProfileName },
                { "server", RunningServer },
                { "written", written },
            };
        }

        private Dictionary<string, object> BuildState()
        {
            PathsInfo paths = DetectPaths();
            int saveFiles;
            long saveBytes;
            DateTime saveMt;
            CountFiles(paths.saves, out saveFiles, out saveBytes, out saveMt);

            List<Dictionary<string, object>> profilesOut = new List<Dictionary<string, object>>();
            List<Dictionary<string, object>> book;
            Dictionary<string, object> selection;

            lock (StoreLock)
            {
                var pdata = LoadProfilesUnlocked();
                foreach (object item in ListVal(pdata, "profiles"))
                {
                    var p = item as Dictionary<string, object>;
                    if (p == null) continue;
                    var copy = new Dictionary<string, object>(p);
                    string metaRaw = ReadTextFile(Path.Combine(SavesDir, Str(p, "id", ""), "meta.json"));
                    Dictionary<string, object> backup = !string.IsNullOrEmpty(metaRaw) ? ParseJsonDict(metaRaw) : null;
                    if (backup != null && backup.Count == 0) backup = null;
                    copy["hasBackup"] = backup != null;
                    copy["backup"] = backup;
                    profilesOut.Add(copy);
                }

                book = LoadBookUnlocked();
                selection = LoadSelectionUnlocked();
                var selSrv = DictVal(selection, "server");
                if (selSrv != null)
                {
                    string sk = ServerKeyOf(selSrv);
                    foreach (var bs in book)
                    {
                        if (ServerKeyOf(bs) == sk)
                        {
                            selSrv["password"] = Str(bs, "password", "");
                            selSrv["name"] = Str(bs, "name", Str(selSrv, "name", ""));
                            break;
                        }
                    }
                }
            }

            bool gameActive = IsGameRunning();
            Dictionary<string, object> runObj;
            lock (RunLock)
            {
                runObj = new Dictionary<string, object>
                {
                    { "game", gameActive },
                    { "pid", gameActive ? (object)RunningPid : null },
                    { "startedAt", gameActive ? RunningStartedAt : null },
                    { "mode", gameActive ? RunningMode : null },
                    { "profileId", gameActive ? RunningProfileId : null },
                    { "profileName", gameActive ? RunningProfileName : null },
                    { "server", gameActive ? RunningServer : null },
                };
            }

            string asiPath = string.IsNullOrEmpty(paths.mods) ? "" : Path.Combine(paths.mods, "GTA6Coop.asi");
            long asiSize = 0;
            try { if (!string.IsNullOrEmpty(asiPath) && File.Exists(asiPath)) asiSize = new FileInfo(asiPath).Length; } catch { }

            return new Dictionary<string, object>
            {
                { "launcherVersion", LAUNCHER_VERSION },
                { "protocolVersion", PROTOCOL_VERSION },
                { "defaultPort", DEFAULT_PORT },
                { "paths", new Dictionary<string, object>
                    {
                        { "larp", paths.larp },
                        { "game", paths.game },
                        { "saves", paths.saves },
                        { "mods", paths.mods },
                        { "launchScript", paths.launchScript },
                        { "serversFile", paths.serversFile },
                        { "ok", paths.ok },
                        { "problems", paths.problems },
                    }
                },
                { "running", runObj },
                { "selection", selection },
                { "book", book },
                { "save", new Dictionary<string, object>
                    {
                        { "found", !string.IsNullOrEmpty(paths.saves) },
                        { "files", saveFiles },
                        { "bytes", saveBytes },
                        { "updatedAt", saveMt != DateTime.MinValue ? saveMt.ToString("o") : null },
                    }
                },
                { "mods", new Dictionary<string, object>
                    {
                        { "viceHook", !string.IsNullOrEmpty(paths.mods) && File.Exists(Path.Combine(paths.mods, "ViceHook.dll")) },
                        { "plugin", !string.IsNullOrEmpty(asiPath) && File.Exists(asiPath) },
                        { "pluginSize", asiSize },
                        { "trainer", !string.IsNullOrEmpty(paths.mods) && File.Exists(Path.Combine(paths.mods, "worldsmith.dll")) },
                    }
                },
                { "profiles", profilesOut },
            };
        }

        /* ----------------------------------------------------------- HTTP API */

        internal sealed class HttpReply
        {
            public int Status;
            public string ContentType;
            public byte[] Body;
        }

        private static HttpReply JsonReply(int status, object obj)
        {
            return new HttpReply
            {
                Status = status,
                ContentType = "application/json; charset=utf-8",
                Body = Encoding.UTF8.GetBytes(NewJson().Serialize(obj)),
            };
        }

        private static HttpReply ErrorReply(int status, string message, string code)
        {
            var d = new Dictionary<string, object> { { "error", message } };
            if (!string.IsNullOrEmpty(code)) d["code"] = code;
            return JsonReply(status, d);
        }

        internal async Task<HttpReply> HandleApiAsync(string method, string pathOnly, string queryString, string bodyText)
        {
            if (method == "GET" && (pathOnly == "/" || pathOnly == "/index.html"))
            {
                byte[] html = ResourceStore.ReadBytes("index.html");
                if (html == null) return new HttpReply { Status = 404, ContentType = "text/plain; charset=utf-8", Body = Encoding.UTF8.GetBytes("index.html missing") };
                return new HttpReply { Status = 200, ContentType = "text/html; charset=utf-8", Body = html };
            }
            if (method == "GET" && pathOnly == "/healthz")
            {
                return new HttpReply { Status = 200, ContentType = "text/plain; charset=utf-8", Body = Encoding.UTF8.GetBytes("ok") };
            }
            if (method == "GET" && pathOnly == "/api/state")
            {
                return JsonReply(200, BuildState());
            }
            if (method == "GET" && pathOnly == "/api/logs")
            {
                int lines = 80;
                Match mLines = Regex.Match(queryString ?? "", @"(?:^|&)lines=(\d+)");
                if (mLines.Success) int.TryParse(mLines.Groups[1].Value, out lines);
                if (lines < 10) lines = 10;
                if (lines > 400) lines = 400;
                string larp = FindLarpRoot();
                string text = "";
                if (!string.IsNullOrEmpty(larp))
                {
                    string raw = ReadTextFile(Path.Combine(larp, "logs", "play.log"));
                    if (!string.IsNullOrEmpty(raw))
                    {
                        string[] all = raw.Split(new[] { "\r\n", "\n" }, StringSplitOptions.None);
                        int start = Math.Max(0, all.Length - lines);
                        text = string.Join("\n", all, start, all.Length - start);
                    }
                }
                return JsonReply(200, new Dictionary<string, object> { { "text", text } });
            }
            if (method == "GET" && pathOnly == "/api/servers")
            {
                int limit = 60;
                Match mLim = Regex.Match(queryString ?? "", @"(?:^|&)limit=(\d+)");
                if (mLim.Success) int.TryParse(mLim.Groups[1].Value, out limit);
                if (limit < 1) limit = 1;
                if (limit > 60) limit = 60;

                PathsInfo paths = DetectPaths();
                List<Dictionary<string, object>> candidates;
                lock (StoreLock) { candidates = CollectKnownServersUnlocked(paths); }
                int probeCount = Math.Min(limit, candidates.Count);
                var toProbe = candidates.GetRange(0, probeCount);
                var rest = candidates.GetRange(probeCount, candidates.Count - probeCount);

                var probedRaw = new Dictionary<string, object>[toProbe.Count];
                using (var sem = new SemaphoreSlim(8))
                {
                    var tasks = new List<Task>();
                    for (int i = 0; i < toProbe.Count; i++)
                    {
                        int idx = i;
                        var entry = toProbe[idx];
                        tasks.Add(Task.Run(async delegate
                        {
                            await sem.WaitAsync().ConfigureAwait(false);
                            try
                            {
                                var probe = await ProbeServerAsync(Str(entry, "host", ""), IntVal(entry, "port", DEFAULT_PORT), 1200).ConfigureAwait(false);
                                var merged = new Dictionary<string, object>(entry);
                                foreach (var kv in probe) merged[kv.Key] = kv.Value;
                                merged["probed"] = true;
                                probedRaw[idx] = merged;
                            }
                            finally { sem.Release(); }
                        }));
                    }
                    await Task.WhenAll(tasks).ConfigureAwait(false);
                }

                var list = new List<Dictionary<string, object>>();
                foreach (var r in probedRaw) if (r != null) list.Add(r);
                var grouped = GroupRoutes(list, 3);
                foreach (var r in rest)
                {
                    var copy = new Dictionary<string, object>(r);
                    copy["reachable"] = false;
                    copy["probed"] = false;
                    copy["error"] = "未探测（列表太长）";
                    grouped.Add(copy);
                }
                return JsonReply(200, new Dictionary<string, object>
                {
                    { "servers", grouped },
                    { "total", candidates.Count },
                    { "probed", probeCount },
                });
            }

            Dictionary<string, object> body = ParseJsonDict(bodyText);

            if (method == "POST" && pathOnly == "/api/discover")
            {
                PathsInfo paths = DetectPaths();
                var portSet = new HashSet<int> { DEFAULT_PORT };
                lock (StoreLock)
                {
                    foreach (var s in LoadBookUnlocked()) portSet.Add(IntVal(s, "port", DEFAULT_PORT));
                    foreach (var s in CollectKnownServersUnlocked(paths)) portSet.Add(IntVal(s, "port", DEFAULT_PORT));
                }
                var bodyPorts = ListVal(body, "ports");
                if (bodyPorts != null)
                {
                    foreach (object x in bodyPorts)
                    {
                        try
                        {
                            int pv = Convert.ToInt32(x, CultureInfo.InvariantCulture);
                            if (pv > 0 && pv <= 65535) portSet.Add(pv);
                        }
                        catch { }
                    }
                }
                int timeoutMs = IntVal(body, "timeoutMs", 1600);
                if (timeoutMs < 400) timeoutMs = 400;
                if (timeoutMs > 4000) timeoutMs = 4000;

                var portsList = new List<int>(portSet);
                var found = await ScanLanAsync(portsList, timeoutMs).ConfigureAwait(false);
                lock (StoreLock)
                {
                    var book = LoadBookUnlocked();
                    foreach (var f in found)
                    {
                        string h = Str(f, "host", "");
                        int p = IntVal(f, "port", DEFAULT_PORT);
                        string nm = Str(f, "serverName", "");
                        if (string.IsNullOrEmpty(nm)) nm = h + ":" + p;
                        f["name"] = nm;
                        var item = new Dictionary<string, object>
                        {
                            { "host", h },
                            { "port", p },
                            { "name", nm },
                            { "source", "lan" },
                        };
                        if (f.ContainsKey("routes")) item["routes"] = f["routes"];
                        string err;
                        UpsertServerUnlocked(item, book, out err);
                    }
                }
                return JsonReply(200, new Dictionary<string, object>
                {
                    { "found", found },
                    { "ports", portsList },
                    { "targets", BroadcastTargets() },
                    { "count", found.Count },
                });
            }

            if (method == "POST" && pathOnly == "/api/book")
            {
                PathsInfo paths = DetectPaths();
                lock (StoreLock)
                {
                    var book = LoadBookUnlocked();
                    if (BoolVal(body, "remove", false))
                    {
                        string key = ServerKeyOf(Str(body, "host", ""), IntVal(body, "port", 0));
                        int before = book.Count;
                        book.RemoveAll(delegate(Dictionary<string, object> s) { return ServerKeyOf(s) == key; });
                        SaveBookUnlocked(book);
                        WritePluginServerList(paths.serversFile, book, null);
                        return JsonReply(200, new Dictionary<string, object> { { "ok", true }, { "removed", before - book.Count }, { "count", book.Count } });
                    }
                    string err;
                    var entry = UpsertServerUnlocked(body, book, out err);
                    if (entry == null) return ErrorReply(400, err, null);
                    WritePluginServerList(paths.serversFile, book, ServerKeyOf(entry));
                    return JsonReply(200, new Dictionary<string, object> { { "ok", true }, { "entry", entry }, { "count", book.Count } });
                }
            }

            if (method == "POST" && pathOnly == "/api/select")
            {
                PathsInfo paths = DetectPaths();
                string rawAddr = HasNonNull(body, "address")
                    ? Str(body, "address", "")
                    : FormatHostPort(Str(body, "host", ""), IntVal(body, "port", DEFAULT_PORT));
                Endpoint addr = ParseAddress(rawAddr, DEFAULT_PORT);
                if (addr == null) return ErrorReply(400, "地址不合法（例：192.168.1.20:24888）", null);

                lock (StoreLock)
                {
                    var book = LoadBookUnlocked();
                    var input = new Dictionary<string, object>
                    {
                        { "host", addr.host },
                        { "port", addr.port },
                        { "source", Str(body, "source", "manual") },
                    };
                    if (HasNonNull(body, "name")) input["name"] = Str(body, "name", "");
                    if (HasNonNull(body, "password")) input["password"] = Str(body, "password", "");
                    string err;
                    var entry = UpsertServerUnlocked(input, book, out err);
                    if (entry == null) return ErrorReply(400, err, null);
                    bool hasPid = body.ContainsKey("profileId");
                    SaveSelectionUnlocked(entry, hasPid ? Str(body, "profileId", null) : null, hasPid);
                    WritePluginServerList(paths.serversFile, book, ServerKeyOf(entry));
                    return JsonReply(200, new Dictionary<string, object> { { "ok", true }, { "server", entry }, { "selection", LoadSelectionUnlocked() } });
                }
            }

            if (method == "POST" && pathOnly == "/api/profiles")
            {
                lock (StoreLock)
                {
                    var data = LoadProfilesUnlocked();
                    var list = ListVal(data, "profiles");
                    string id = Str(body, "id", "");
                    if (!string.IsNullOrEmpty(id))
                    {
                        int idx = list.FindIndex(delegate(object x) { return Str(x as Dictionary<string, object>, "id", "") == id; });
                        if (idx < 0) return ErrorReply(404, "找不到这个角色", null);
                        var updated = SanitizeProfile(body, list[idx] as Dictionary<string, object>);
                        list[idx] = updated;
                        SaveProfilesUnlocked(data);
                        return JsonReply(200, new Dictionary<string, object> { { "profile", updated } });
                    }
                    int nextId = IntVal(data, "nextId", 1);
                    var created = SanitizeProfile(body, null);
                    created["id"] = "p" + nextId;
                    created["createdAt"] = DateTime.UtcNow.ToString("o");
                    data["nextId"] = nextId + 1;
                    list.Add(created);
                    SaveProfilesUnlocked(data);
                    return JsonReply(200, new Dictionary<string, object> { { "profile", created } });
                }
            }

            Match mProf = Regex.Match(pathOnly, @"^/api/profiles/([^/]+)/(backup|restore|apply|delete)$");
            if (method == "POST" && mProf.Success)
            {
                string id = Uri.UnescapeDataString(mProf.Groups[1].Value);
                string action = mProf.Groups[2].Value;
                PathsInfo paths = DetectPaths();
                string backupDir = Path.Combine(SavesDir, id);

                try
                {
                    lock (StoreLock)
                    {
                        var data = LoadProfilesUnlocked();
                        var list = ListVal(data, "profiles");
                        int idx = list.FindIndex(delegate(object x) { return Str(x as Dictionary<string, object>, "id", "") == id; });
                        if (idx < 0) return ErrorReply(404, "找不到这个角色", null);
                        var profile = list[idx] as Dictionary<string, object>;

                        if (action == "delete")
                        {
                            list.RemoveAt(idx);
                            SaveProfilesUnlocked(data);
                            if (Directory.Exists(backupDir)) Directory.Delete(backupDir, true);
                            return JsonReply(200, new Dictionary<string, object> { { "ok", true } });
                        }
                        if (action == "apply")
                        {
                            var written = WritePluginConfigUnlocked(paths, profile, null);
                            return JsonReply(200, new Dictionary<string, object> { { "ok", true }, { "written", written } });
                        }
                        if (action == "backup")
                        {
                            if (string.IsNullOrEmpty(paths.saves)) throw new Exception("找不到当前存档");
                            if (IsGameRunning()) throw new Exception("请先完全退出游戏再备份");
                            if (Directory.Exists(backupDir)) Directory.Delete(backupDir, true);
                            Directory.CreateDirectory(backupDir);
                            string saveDst = Path.Combine(backupDir, "save");
                            CopyDir(paths.saves, saveDst);
                            int files;
                            long bytes;
                            DateTime mt;
                            CountFiles(saveDst, out files, out bytes, out mt);
                            var meta = new Dictionary<string, object>
                            {
                                { "at", DateTime.UtcNow.ToString("o") },
                                { "files", files },
                                { "bytes", bytes },
                                { "source", paths.saves },
                                { "profileName", Str(profile, "name", "") },
                            };
                            File.WriteAllText(Path.Combine(backupDir, "meta.json"), NewJson().Serialize(meta), Encoding.UTF8);
                            return JsonReply(200, new Dictionary<string, object> { { "ok", true }, { "meta", meta }, { "backup", meta } });
                        }
                        if (action == "restore")
                        {
                            if (string.IsNullOrEmpty(paths.saves)) throw new Exception("找不到当前存档");
                            if (IsGameRunning()) throw new Exception("请先完全退出游戏再还原");
                            string src = Path.Combine(backupDir, "save");
                            if (!Directory.Exists(src)) throw new Exception("这个角色还没有备份");
                            string snapshot = Path.Combine(backupDir, "before-restore-" + DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                            CopyDir(paths.saves, snapshot);
                            RemoveDirContents(paths.saves);
                            CopyDir(src, paths.saves);
                            int files;
                            long bytes;
                            DateTime mt;
                            CountFiles(paths.saves, out files, out bytes, out mt);
                            return JsonReply(200, new Dictionary<string, object>
                            {
                                { "ok", true },
                                { "restored", new Dictionary<string, object> { { "files", files }, { "bytes", bytes } } },
                                { "snapshot", snapshot },
                            });
                        }
                    }
                }
                catch (Exception ex)
                {
                    return ErrorReply(400, ex.Message, null);
                }
            }

            if (method == "POST" && pathOnly == "/api/launch")
            {
                string id = Str(body, "id", "");
                string mode = Str(body, "mode", "X") == "S" ? "S" : "X";
                bool force = BoolVal(body, "force", false);
                PathsInfo paths = DetectPaths();
                try
                {
                    lock (StoreLock)
                    {
                        var data = LoadProfilesUnlocked();
                        var list = ListVal(data, "profiles");
                        var profile = list.Find(delegate(object x) { return Str(x as Dictionary<string, object>, "id", "") == id; }) as Dictionary<string, object>;
                        if (profile == null) return ErrorReply(404, "找不到这个角色", null);
                        var info = LaunchGameUnlocked(paths, profile, mode, null, force);
                        return JsonReply(200, new Dictionary<string, object> { { "ok", true }, { "running", info } });
                    }
                }
                catch (LaunchException lex)
                {
                    return ErrorReply(400, lex.Message, lex.Code);
                }
                catch (Exception ex)
                {
                    return ErrorReply(400, ex.Message, "LAUNCH_FAILED");
                }
            }

            if (method == "POST" && pathOnly == "/api/play")
            {
                PathsInfo paths = DetectPaths();
                bool force = BoolVal(body, "force", false);
                Dictionary<string, object> profile = null;
                Dictionary<string, object> server = null;

                lock (StoreLock)
                {
                    var data = LoadProfilesUnlocked();
                    var list = ListVal(data, "profiles");
                    var sel = LoadSelectionUnlocked();
                    string wantedId = Str(body, "profileId", Str(sel, "profileId", ""));
                    if (!string.IsNullOrEmpty(wantedId))
                    {
                        profile = list.Find(delegate(object x) { return Str(x as Dictionary<string, object>, "id", "") == wantedId; }) as Dictionary<string, object>;
                    }
                    if (profile == null && list.Count == 1) profile = list[0] as Dictionary<string, object>;
                    if (profile == null && !HasNonNull(body, "createProfile"))
                    {
                        return ErrorReply(400, list.Count > 0 ? "先选一个角色再按玩" : "还没有角色 —— 建一个（名字与昵称）就能开始", "NO_PROFILE");
                    }

                    string rawAddr = HasNonNull(body, "address")
                        ? Str(body, "address", "")
                        : (HasNonNull(body, "host") ? FormatHostPort(Str(body, "host", ""), IntVal(body, "port", DEFAULT_PORT)) : "");
                    if (!string.IsNullOrEmpty(rawAddr))
                    {
                        Endpoint addr = ParseAddress(rawAddr, DEFAULT_PORT);
                        if (addr == null) return ErrorReply(400, "地址不合法（例：192.168.1.20:24888）", "BAD_ADDRESS");
                        server = new Dictionary<string, object> { { "host", addr.host }, { "port", addr.port } };
                    }
                    else if (DictVal(sel, "server") != null)
                    {
                        server = DictVal(sel, "server");
                    }
                    else if (profile != null && DictVal(profile, "server") != null && !string.IsNullOrEmpty(Str(DictVal(profile, "server"), "host", "")))
                    {
                        server = DictVal(profile, "server");
                    }

                    if (server == null) return ErrorReply(400, "先选一台服务器，或在下面直接输地址", "NO_SERVER");

                    if (profile == null && HasNonNull(body, "createProfile"))
                    {
                        var cpInput = DictVal(body, "createProfile") ?? new Dictionary<string, object>();
                        int nextId = IntVal(data, "nextId", 1);
                        profile = SanitizeProfile(cpInput, null);
                        profile["id"] = "p" + nextId;
                        profile["createdAt"] = DateTime.UtcNow.ToString("o");
                        if (!cpInput.ContainsKey("server"))
                        {
                            profile["server"] = new Dictionary<string, object>
                            {
                                { "host", Str(server, "host", "127.0.0.1") },
                                { "port", IntVal(server, "port", DEFAULT_PORT) },
                                { "password", "" },
                            };
                        }
                        data["nextId"] = nextId + 1;
                        list.Add(profile);
                        SaveProfilesUnlocked(data);
                    }
                    if (profile == null) return ErrorReply(400, "先建立一个角色", "NO_PROFILE");

                    string sHost = Str(server, "host", "");
                    int sPort = IntVal(server, "port", DEFAULT_PORT);
                    string sKey = ServerKeyOf(sHost, sPort);
                    Dictionary<string, object> bookEntry = null;
                    foreach (var b in LoadBookUnlocked())
                    {
                        if (ServerKeyOf(b) == sKey) { bookEntry = b; break; }
                    }

                    string pw = HasNonNull(body, "password")
                        ? SafeListValue(Str(body, "password", ""))
                        : (!string.IsNullOrEmpty(Str(bookEntry, "password", ""))
                            ? Str(bookEntry, "password", "")
                            : (ServerKeyOf(DictVal(profile, "server")) == sKey ? Str(DictVal(profile, "server"), "password", "") : ""));

                    string sName = Str(server, "name", "");
                    if (string.IsNullOrEmpty(sName)) sName = Str(bookEntry, "name", "");
                    if (string.IsNullOrEmpty(sName)) sName = FormatHostPort(sHost, sPort);

                    server = new Dictionary<string, object>
                    {
                        { "host", sHost },
                        { "port", sPort },
                        { "name", sName },
                        { "password", pw },
                    };
                }

                if (!force && string.IsNullOrEmpty(Str(server, "password", "")))
                {
                    var probe = await ProbeServerAsync(Str(server, "host", ""), IntVal(server, "port", DEFAULT_PORT), 1200).ConfigureAwait(false);
                    if (BoolVal(probe, "reachable", false) && BoolVal(probe, "passwordRequired", false))
                    {
                        return JsonReply(200, new Dictionary<string, object>
                        {
                            { "ok", false },
                            { "needPassword", true },
                            { "server", server },
                            { "info", probe },
                            { "error", "这台服务器要密码" },
                            { "code", "NEED_PASSWORD" },
                        });
                    }
                    if (!BoolVal(probe, "reachable", false))
                    {
                        string addrDisplay = FormatHostPort(Str(server, "host", ""), IntVal(server, "port", DEFAULT_PORT));
                        return JsonReply(200, new Dictionary<string, object>
                        {
                            { "ok", false },
                            { "unreachable", true },
                            { "server", server },
                            { "probe", probe },
                            { "error", "连不上 " + addrDisplay + " —— " + Str(probe, "error", "没有回应") + "。还是要启动的话按“照常启动”，进游戏后再按 F7 重连。" },
                            { "code", "UNREACHABLE" },
                        });
                    }
                    string pName = Str(probe, "serverName", "");
                    if (!string.IsNullOrEmpty(pName)) server["name"] = pName;
                }

                try
                {
                    lock (StoreLock)
                    {
                        var book = LoadBookUnlocked();
                        var upIn = new Dictionary<string, object>(server);
                        upIn["source"] = Str(body, "source", "played");
                        string err;
                        var upEntry = UpsertServerUnlocked(upIn, book, out err);
                        if (upEntry == null) return ErrorReply(400, err, "BAD_ADDRESS");
                        SaveSelectionUnlocked(upEntry, Str(profile, "id", null), true);

                        string mode = Str(body, "mode", "X") == "S" ? "S" : "X";
                        var info = LaunchGameUnlocked(paths, profile, mode, upEntry, force);
                        bool pluginInstalled = !string.IsNullOrEmpty(paths.mods) && File.Exists(Path.Combine(paths.mods, "GTA6Coop.asi"));
                        var resObj = new Dictionary<string, object>
                        {
                            { "ok", true },
                            { "running", info },
                            { "server", upEntry },
                            { "profile", new Dictionary<string, object>
                                {
                                    { "id", Str(profile, "id", "") },
                                    { "name", Str(profile, "name", "") },
                                    { "nickname", Str(profile, "nickname", "") },
                                }
                            },
                            { "pluginInstalled", pluginInstalled },
                        };
                        if (!pluginInstalled) resObj["warning"] = "联机外挂未安装（mods\\GTA6Coop.asi 不存在）——游戏会启动，但不会有 F7 / 同步功能";
                        return JsonReply(200, resObj);
                    }
                }
                catch (LaunchException lex)
                {
                    return ErrorReply(400, lex.Message, lex.Code);
                }
                catch (Exception ex)
                {
                    return ErrorReply(400, ex.Message, "LAUNCH_FAILED");
                }
            }

            if (method == "POST" && pathOnly == "/api/select-profile")
            {
                lock (StoreLock)
                {
                    string pid = Str(body, "profileId", null);
                    if (!string.IsNullOrEmpty(pid))
                    {
                        var list = ListVal(LoadProfilesUnlocked(), "profiles");
                        if (!list.Exists(delegate(object x) { return Str(x as Dictionary<string, object>, "id", "") == pid; }))
                        {
                            return ErrorReply(404, "找不到这个角色", null);
                        }
                    }
                    SaveSelectionUnlocked(null, pid, true);
                    return JsonReply(200, new Dictionary<string, object> { { "ok", true }, { "selection", LoadSelectionUnlocked() } });
                }
            }

            if (method == "POST" && pathOnly == "/api/stop")
            {
                if (!IsGameRunning()) return JsonReply(200, new Dictionary<string, object> { { "ok", true }, { "already", true } });
                int pid;
                lock (RunLock)
                {
                    pid = RunningPid;
                    IsRunning = false;
                    RunningPid = 0;
                    RunningStartedAt = null;
                    RunningMode = null;
                    RunningProfileId = null;
                    RunningProfileName = null;
                    RunningServer = null;
                }
                try { Process.GetProcessById(pid).Kill(); } catch { }
                return JsonReply(200, new Dictionary<string, object> { { "ok", true } });
            }

            return ErrorReply(404, "not found", null);
        }
    }

    internal sealed class LocalHttpServer
    {
        private readonly LauncherBackend Backend;
        private TcpListener Listener;
        private volatile bool Stopping;
        internal int Port { get; private set; }

        internal LocalHttpServer(LauncherBackend backend)
        {
            Backend = backend;
        }

        internal void Start(int? explicitPort)
        {
            int wantPort = explicitPort.HasValue ? explicitPort.Value : 8765;
            try
            {
                Listener = new TcpListener(IPAddress.Loopback, wantPort);
                Listener.Start();
            }
            catch (SocketException)
            {
                if (explicitPort.HasValue) throw;
                Listener = new TcpListener(IPAddress.Loopback, 0);
                Listener.Start();
            }
            Port = ((IPEndPoint)Listener.LocalEndpoint).Port;
            var acceptThread = new Thread(AcceptLoop) { IsBackground = true, Name = "LauncherHttpAccept" };
            acceptThread.Start();
        }

        internal void Stop()
        {
            Stopping = true;
            try { if (Listener != null) Listener.Stop(); } catch { }
        }

        private void AcceptLoop()
        {
            while (!Stopping)
            {
                try
                {
                    TcpClient client = Listener.AcceptTcpClient();
                    Task unused = Task.Run(delegate { return HandleClientAsync(client); });
                }
                catch
                {
                    if (Stopping) break;
                }
            }
        }

        private async Task HandleClientAsync(TcpClient client)
        {
            using (client)
            {
                try
                {
                    client.ReceiveTimeout = 10000;
                    client.SendTimeout = 10000;
                    NetworkStream ns = client.GetStream();

                    var headerBuf = new MemoryStream();
                    byte[] tmp = new byte[4096];
                    int headerEnd = -1;
                    while (headerBuf.Length < 65536)
                    {
                        int n = await ns.ReadAsync(tmp, 0, tmp.Length).ConfigureAwait(false);
                        if (n <= 0) break;
                        headerBuf.Write(tmp, 0, n);
                        byte[] cur = headerBuf.ToArray();
                        headerEnd = FindHeaderEnd(cur);
                        if (headerEnd >= 0) break;
                    }
                    if (headerEnd < 0) return;

                    byte[] allRead = headerBuf.ToArray();
                    string headerText = Encoding.ASCII.GetString(allRead, 0, headerEnd);
                    string[] lines = headerText.Split(new[] { "\r\n" }, StringSplitOptions.None);
                    if (lines.Length == 0) return;
                    string[] reqLine = lines[0].Split(' ');
                    if (reqLine.Length < 2) return;
                    string method = reqLine[0].ToUpperInvariant();
                    string rawTarget = reqLine[1];
                    int qIdx = rawTarget.IndexOf('?');
                    string pathOnly = qIdx >= 0 ? rawTarget.Substring(0, qIdx) : rawTarget;
                    string queryString = qIdx >= 0 ? rawTarget.Substring(qIdx + 1) : "";

                    int contentLength = 0;
                    for (int i = 1; i < lines.Length; i++)
                    {
                        int col = lines[i].IndexOf(':');
                        if (col <= 0) continue;
                        if (lines[i].Substring(0, col).Trim().Equals("Content-Length", StringComparison.OrdinalIgnoreCase))
                        {
                            int.TryParse(lines[i].Substring(col + 1).Trim(), out contentLength);
                        }
                    }

                    string bodyText = "";
                    if (contentLength > 0 && contentLength <= 1048576)
                    {
                        byte[] bodyBytes = new byte[contentLength];
                        int bodyStart = headerEnd + 4;
                        int already = Math.Min(contentLength, allRead.Length - bodyStart);
                        if (already > 0) Array.Copy(allRead, bodyStart, bodyBytes, 0, already);
                        int pos = already;
                        while (pos < contentLength)
                        {
                            int n = await ns.ReadAsync(bodyBytes, pos, contentLength - pos).ConfigureAwait(false);
                            if (n <= 0) break;
                            pos += n;
                        }
                        bodyText = Encoding.UTF8.GetString(bodyBytes, 0, pos);
                    }

                    LauncherBackend.HttpReply reply = await Backend.HandleApiAsync(method, pathOnly, queryString, bodyText).ConfigureAwait(false);
                    string reason = reply.Status == 200 ? "OK" : (reply.Status == 400 ? "Bad Request" : (reply.Status == 404 ? "Not Found" : "Error"));
                    string respHead = "HTTP/1.1 " + reply.Status + " " + reason + "\r\n"
                        + "Content-Type: " + reply.ContentType + "\r\n"
                        + "Cache-Control: no-store\r\n"
                        + "Content-Length: " + reply.Body.Length + "\r\n"
                        + "Connection: close\r\n\r\n";
                    byte[] headBytes = Encoding.ASCII.GetBytes(respHead);
                    await ns.WriteAsync(headBytes, 0, headBytes.Length).ConfigureAwait(false);
                    await ns.WriteAsync(reply.Body, 0, reply.Body.Length).ConfigureAwait(false);
                    await ns.FlushAsync().ConfigureAwait(false);
                }
                catch { }
            }
        }

        private static int FindHeaderEnd(byte[] buf)
        {
            for (int i = 0; i <= buf.Length - 4; i++)
            {
                if (buf[i] == 13 && buf[i + 1] == 10 && buf[i + 2] == 13 && buf[i + 3] == 10) return i;
            }
            return -1;
        }
    }

    public static class Program
    {
        [STAThread]
        public static void Main(string[] args)
        {
            string localAppData = Environment.GetEnvironmentVariable("LOCALAPPDATA");
            if (string.IsNullOrEmpty(localAppData)) localAppData = Path.GetTempPath();
            string dataDir = Path.Combine(localAppData, "GTA6Coop", "launcher");

            ResourceStore.InitEmbeddedDependencies(dataDir);

            bool noWindow = false;
            int? explicitPort = null;
            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i];
                if (a == "--no-window" || a == "--headless") noWindow = true;
                else if (a == "--port" && i + 1 < args.Length)
                {
                    int p;
                    if (int.TryParse(args[i + 1], out p) && p > 0 && p <= 65535) explicitPort = p;
                    i++;
                }
            }

            var backend = new LauncherBackend(dataDir);
            backend.InitLog();

            var http = new LocalHttpServer(backend);
            try
            {
                http.Start(explicitPort);
            }
            catch (Exception ex)
            {
                backend.Log("[X] 启动本地服务失败: " + ex.Message);
                if (!noWindow)
                {
                    MessageBox.Show("启动器无法监听本地端口：" + ex.Message, "GTA6Coop 启动器", MessageBoxButton.OK, MessageBoxImage.Error);
                }
                Environment.Exit(1);
                return;
            }

            string url = "http://127.0.0.1:" + http.Port + "/";
            backend.Log("[i] GTA6Coop Launcher " + LauncherBackend.LAUNCHER_VERSION + " (native) -> " + url);

            if (noWindow)
            {
                var quit = new ManualResetEvent(false);
                Console.CancelKeyPress += delegate(object s, ConsoleCancelEventArgs e) { e.Cancel = true; quit.Set(); };
                quit.WaitOne();
                http.Stop();
                return;
            }

            RunDesktopWindow(url, backend, http);
        }

        private static void SetTitleBarDarkMode(Window win, bool dark)
        {
            try
            {
                IntPtr hwnd = new WindowInteropHelper(win).Handle;
                if (hwnd == IntPtr.Zero) return;
                int useDark = dark ? 1 : 0;
                if (NativeMethods.DwmSetWindowAttribute(hwnd, 20, ref useDark, sizeof(int)) != 0)
                {
                    NativeMethods.DwmSetWindowAttribute(hwnd, 19, ref useDark, sizeof(int));
                }
            }
            catch { }
        }

        private static ImageSource LoadWindowIcon()
        {
            try
            {
                string exePath = Assembly.GetExecutingAssembly().Location;
                using (var icon = System.Drawing.Icon.ExtractAssociatedIcon(exePath))
                {
                    if (icon != null)
                    {
                        return Imaging.CreateBitmapSourceFromHIcon(
                            icon.Handle,
                            Int32Rect.Empty,
                            BitmapSizeOptions.FromEmptyOptions());
                    }
                }
            }
            catch { }
            return null;
        }

        private static void RunDesktopWindow(string url, LauncherBackend backend, LocalHttpServer http)
        {
            var app = new Application();
            var win = new Window
            {
                Title = "GTA6Coop 启动器",
                Width = 1200,
                Height = 780,
                MinWidth = 920,
                MinHeight = 620,
                WindowStartupLocation = WindowStartupLocation.CenterScreen,
                Background = new SolidColorBrush(Color.FromRgb(255, 255, 255)),
            };
            ImageSource icon = LoadWindowIcon();
            if (icon != null) win.Icon = icon;

            var webView = new WebView2
            {
                DefaultBackgroundColor = System.Drawing.Color.White,
            };
            win.Content = webView;

            win.SourceInitialized += delegate { SetTitleBarDarkMode(win, false); };

            win.Loaded += async delegate
            {
                try
                {
                    string userDataFolder = Path.Combine(backend.DataDir, "webview2");
                    Directory.CreateDirectory(userDataFolder);
                    CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, userDataFolder);
                    await webView.EnsureCoreWebView2Async(env);

                    webView.CoreWebView2.Settings.AreDefaultContextMenusEnabled = false;
                    webView.CoreWebView2.Settings.AreBrowserAcceleratorKeysEnabled = false;
                    webView.CoreWebView2.Settings.IsStatusBarEnabled = false;
                    webView.CoreWebView2.Settings.IsZoomControlEnabled = false;

                    webView.CoreWebView2.NewWindowRequested += delegate(object s, CoreWebView2NewWindowRequestedEventArgs ev)
                    {
                        ev.Handled = true;
                    };

                    webView.CoreWebView2.WebMessageReceived += delegate(object s, CoreWebView2WebMessageReceivedEventArgs ev)
                    {
                        try
                        {
                            string json = ev.WebMessageAsJson;
                            bool dark = json.IndexOf("\"dark\":true", StringComparison.OrdinalIgnoreCase) >= 0;
                            win.Dispatcher.Invoke(delegate
                            {
                                SetTitleBarDarkMode(win, dark);
                                win.Background = new SolidColorBrush(dark ? Color.FromRgb(24, 24, 27) : Color.FromRgb(255, 255, 255));
                                webView.DefaultBackgroundColor = dark ? System.Drawing.Color.FromArgb(24, 24, 27) : System.Drawing.Color.White;
                            });
                        }
                        catch { }
                    };

                    webView.CoreWebView2.Navigate(url);
                }
                catch (Exception ex)
                {
                    backend.Log("[X] WebView2 初始化失败: " + ex);
                    MessageBox.Show(
                        "桌面窗口引擎（Microsoft Edge WebView2）初始化失败，将尝试使用系统浏览器打开。\n\n原因：" + ex.Message,
                        "GTA6Coop 启动器",
                        MessageBoxButton.OK,
                        MessageBoxImage.Warning);
                    try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); } catch { }
                }
            };

            win.Closed += delegate
            {
                try { webView.Dispose(); } catch { }
                http.Stop();
                app.Shutdown();
            };

            app.Run(win);
            http.Stop();
        }
    }
}
