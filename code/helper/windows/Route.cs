// A private stdin lease. Only the fixed-size TTR2 loopback credential may
// cross the UAC boundary. Subscription data stays in the unelevated core.
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

static class Route {
    const string Settings = @"Software\Microsoft\Windows\CurrentVersion\Internet Settings";
    const string Journal = @"Software\TitoraCode\ProxyLease";
    const string Device = "TitoraTun";
    static readonly string Self = typeof(Route).Assembly.Location;
    static readonly string Engine = Path.GetFullPath(Path.Combine(Path.GetDirectoryName(Self), @"..\mihomo\mihomo.exe"));
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static readonly Stream Input = Console.OpenStandardInput(), Output = Console.OpenStandardOutput();

    [DllImport("wininet.dll", SetLastError=true)]
    static extern bool InternetSetOption(IntPtr h, int option, IntPtr data, int length);
    [DllImport("iphlpapi.dll")]
    static extern uint GetBestInterface(uint address, out uint index);
    [DllImport("kernel32.dll")]
    static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe, out uint pid);
    [DllImport("kernel32.dll")]
    static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe, out uint pid);

    static bool IsTunnel(NetworkInterface adapter) =>
        adapter.OperationalStatus == OperationalStatus.Up &&
        (adapter.NetworkInterfaceType == NetworkInterfaceType.Ppp ||
         adapter.NetworkInterfaceType == NetworkInterfaceType.Tunnel ||
         adapter.Description.IndexOf("Wintun", StringComparison.OrdinalIgnoreCase) >= 0 ||
         adapter.Description.IndexOf("WireGuard", StringComparison.OrdinalIgnoreCase) >= 0 ||
         adapter.Name == Device);

    static int Uplink() {
        // During a lease the best route belongs to the TUN. The initial
        // physical adapter remains available via its configured gateway.
        uint best;
        if (GetBestInterface(0x01010101, out best) != 0) return 1;
        var adapters = NetworkInterface.GetAllNetworkInterfaces().Where(a =>
            a.OperationalStatus == OperationalStatus.Up && !IsTunnel(a) &&
            a.Supports(NetworkInterfaceComponent.IPv4) &&
            a.GetIPProperties().GatewayAddresses.Any(g => g.Address.AddressFamily == System.Net.Sockets.AddressFamily.InterNetwork)).ToList();
        var selected = adapters.FirstOrDefault(a => a.GetIPProperties().GetIPv4Properties().Index == best);
        if (selected == null && adapters.Count == 1) selected = adapters[0];
        if (selected == null) return 1;
        var utf8 = Encoding.UTF8.GetBytes(selected.Name);
        Output.Write(utf8, 0, utf8.Length);
        return 0;
    }

    static void Notify() {
        if (!InternetSetOption(IntPtr.Zero, 39, IntPtr.Zero, 0) ||
            !InternetSetOption(IntPtr.Zero, 37, IntPtr.Zero, 0)) throw new IOException();
    }
    static void Reply(Stream output, char value) {
        output.WriteByte((byte)value);
        output.Flush();
    }
    static byte[] ReadFrame(Stream input) {
        var data = new byte[38];
        for (int offset = 0; offset < data.Length;) {
            int count = input.Read(data, offset, data.Length - offset);
            if (count == 0) throw new EndOfStreamException();
            offset += count;
        }
        return data;
    }
    static int Port(byte[] data) => data[4] * 256 + data[5];
    static bool Valid(byte[] data, bool system) =>
        Encoding.ASCII.GetString(data, 0, 4) == (system ? "TTP2" : "TTR2") &&
        Port(data) >= 1024 && data.Skip(6).All(b => system ? b == 0 : Uri.IsHexDigit((char)b));

    static bool Active(RegistryKey key) => (int)key.GetValue("ProxyEnable", 0) != 0 ||
        !String.IsNullOrEmpty(key.GetValue("AutoConfigURL") as string);
    static bool Owns(RegistryKey key, string server) =>
        String.Equals(server, key.GetValue("ProxyServer")) && (int)key.GetValue("ProxyEnable",0) == 1 &&
        String.IsNullOrEmpty(key.GetValue("AutoConfigURL") as string);

    // Only undo the exact loopback endpoint we installed. Never replace a
    // different proxy that the user or another app selected in the meantime.
    static void Restore(RegistryKey key) {
        using (var log = Registry.CurrentUser.OpenSubKey(Journal)) {
            if (log == null) return;
            var port = (int)log.GetValue("Port",0);
            if (port >= 1024 && port <= 65535 && String.Equals(key.GetValue("ProxyServer"),"127.0.0.1:" + port)) {
                if ((int)key.GetValue("ProxyEnable",0) == 1) key.SetValue("ProxyEnable",0);
                if (log.GetValue("Old") is string old) key.SetValue("ProxyServer", old);
                else key.DeleteValue("ProxyServer",false);
                if (log.GetValue("Absent") != null) key.DeleteValue("ProxyEnable",false);
                Notify();
            }
        }
        Registry.CurrentUser.DeleteSubKey(Journal,false);
    }

    static void Desktop(RegistryKey key, int port) {
        string server = "127.0.0.1:" + port;
        using (var log = Registry.CurrentUser.CreateSubKey(Journal)) {
            if (key.GetValue("ProxyServer") is string old) log.SetValue("Old",old);
            if (key.GetValue("ProxyEnable") == null) log.SetValue("Absent",1);
            log.SetValue("Port",port);
            log.Flush();
        }
        bool changed = false;
        try {
            if (Active(key)) { Reply(Output,'#'); return; }
            key.SetValue("ProxyServer",server);
            key.SetValue("ProxyEnable",1);
            Notify();
            if (!Owns(key,server)) throw new IOException();
            Reply(Output,'+');
            while (Input.ReadByte() == '?') {
                if (!Owns(key,server)) { changed = true; break; }
                Reply(Output,'+');
            }
        } finally { Restore(key); }
        Reply(Output,changed ? 'R' : '.');
    }

    static void Elevate(byte[] frame) {
        var name = "TitoraRoute-" + Guid.NewGuid().ToString("N");
        using (var pipe = new NamedPipeServerStream(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous)) {
            var start = new ProcessStartInfo(Self, "--tun " + name + " " + Process.GetCurrentProcess().Id) {
                UseShellExecute = true, Verb = "runas", WorkingDirectory = Path.GetDirectoryName(Self),
                WindowStyle = ProcessWindowStyle.Hidden
            };
            // EOF while UAC is open cancels the lease before any route is installed.
            var first = Task.Run(() => Input.ReadByte());
            using (var elevated = Process.Start(start)) {
                if (!pipe.WaitForConnectionAsync().Wait(10000) ||
                    !GetNamedPipeClientProcessId(pipe.SafePipeHandle,out var pid) || pid != elevated.Id) throw new IOException();
                if (first.IsCompleted) return;
                pipe.Write(frame,0,frame.Length);
                int result = pipe.ReadByte();
                if (result < 0) throw new IOException();
                Reply(Output,(char)result);
                if (result != '+') return;
                for (int next = first.Result; next == '?'; next = Input.ReadByte()) {
                    Reply(pipe,'?');
                    result = pipe.ReadByte();
                    if (result < 0) throw new IOException();
                    Reply(Output,(char)result);
                    if (result != '+') return;
                }
                Reply(pipe,'-');
                Reply(Output,pipe.ReadByte() == '.' ? '.' : 'X');
            }
        }
    }

    static string Digest(string file) {
        using (var stream = File.OpenRead(file))
        using (var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-","");
    }

    static byte[] TunConfig(byte[] frame) {
        if (Digest(Engine) != "91252A65F22B21FE9185872F38B58E793C994BD2A3749DF2327612C827EEF292" ||
            Digest(Path.Combine(Path.GetDirectoryName(Engine),"wintun.dll")) != "E5DA8447DC2C320EDC0FC52FA01885C103DE8C118481F683643CACC3220DAFCE") throw new IOException();
        var config = new System.Collections.Generic.Dictionary<string,object> {
            ["mode"]="rule", ["ipv6"]=true, ["log-level"]="silent", ["allow-lan"]=false,
            ["profile"]=new { }, ["tun"]=new System.Collections.Generic.Dictionary<string,object>{
                ["enable"]=true, ["device"]=Device, ["stack"]="gvisor", ["auto-route"]=true,
                ["strict-route"]=true, ["auto-detect-interface"]=true,
                ["inet6-address"]=new[]{"fdfe:dcba:9876::1/126"},
                ["route-exclude-address"]=new[]{"10.0.0.0/8","172.16.0.0/12","192.168.0.0/16","169.254.0.0/16","fc00::/7","fe80::/10"},
                ["dns-hijack"]=new[]{"any:53","tcp://any:53"}
            },
            ["dns"]=new {enable=true,ipv6=true,nameserver=new[]{"https://223.5.5.5/dns-query","https://1.1.1.1/dns-query"}},
            ["proxies"]=new[]{new{name="Workspace",type="socks5",server="127.0.0.1",port=Port(frame),username="titora",password=Encoding.ASCII.GetString(frame,6,32),udp=true}},
            ["rules"]=new[]{"PROCESS-PATH,"+Engine+",DIRECT","IP-CIDR,127.0.0.0/8,DIRECT,no-resolve","IP-CIDR,::1/128,DIRECT,no-resolve","MATCH,Workspace"}
        };
#if TUN_FIXTURE
        // Separate test binary only. CI installs two documentation host routes
        // on this adapter. Never replace the runner's default route or DNS.
        var tun = (System.Collections.Generic.Dictionary<string,object>)config["tun"];
        tun["auto-route"] = false;
        tun["strict-route"] = false;
        tun.Remove("dns-hijack");
        tun.Remove("route-exclude-address");
        config.Remove("dns");
        config["log-level"] = "info";
#endif
        return Encoding.UTF8.GetBytes(Json.Serialize(config));
    }
    static ProcessStartInfo EngineStart(bool validate) {
        var dir = Path.GetDirectoryName(Engine);
        var start = new ProcessStartInfo(Engine, validate ? "-t -d . -f -" : "-d . -f -") { UseShellExecute=false,
            CreateNoWindow=true, RedirectStandardInput=true, WorkingDirectory=dir };
        start.EnvironmentVariables.Clear();
        var windows=Environment.GetFolderPath(Environment.SpecialFolder.Windows);
        start.EnvironmentVariables["SystemRoot"]=windows;
        start.EnvironmentVariables["WINDIR"]=windows;
        start.EnvironmentVariables["Path"]=Environment.SystemDirectory+";"+windows;
        start.EnvironmentVariables["TEMP"]=Path.Combine(windows,"Temp");
        start.EnvironmentVariables["TMP"]=Path.Combine(windows,"Temp");
#if TUN_FIXTURE
        start.RedirectStandardOutput=true;
        start.RedirectStandardError=true;
#endif
        return start;
    }
    static void Tun(string name, uint parent) {
        if (!name.StartsWith("TitoraRoute-",StringComparison.Ordinal) || !Guid.TryParseExact(name.Substring(12),"N",out _) ||
            !new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator)) return;
        using (var pipe = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous, TokenImpersonationLevel.Identification)) {
            pipe.Connect(5000);
            if (!GetNamedPipeServerProcessId(pipe.SafePipeHandle,out var pid) || pid != parent) return;
            using (var process = Process.GetProcessById((int)parent))
                if (!String.Equals(process.MainModule.FileName,Self,StringComparison.OrdinalIgnoreCase)) return;
            var read = Task.Run(() => ReadFrame(pipe));
            if (!read.Wait(5000)) return;
            var frame = read.Result;
            if (!Valid(frame,false)) return;
            if (NetworkInterface.GetAllNetworkInterfaces().Any(IsTunnel)) { Reply(pipe,'#'); return; }
            byte[] json = TunConfig(frame);
            var start = EngineStart(false);
            using (var child = Process.Start(start)) {
                try {
                    Job.Attach(child);
#if TUN_FIXTURE
                    child.OutputDataReceived+=(s,e)=>TraceFixture(e.Data);
                    child.ErrorDataReceived+=(s,e)=>TraceFixture(e.Data);
                    child.BeginOutputReadLine();
                    child.BeginErrorReadLine();
#endif
                    child.StandardInput.BaseStream.Write(json,0,json.Length);
                    child.StandardInput.Close();
                    for (int i=0;i<120 && !child.HasExited && !Ready();++i) Thread.Sleep(100);
#if TUN_FIXTURE
                    TraceFixture(String.Join(", ",NetworkInterface.GetAllNetworkInterfaces().Select(a=>a.Name+" "+a.OperationalStatus)));
#endif
                    if (child.HasExited || !Ready()) throw new IOException();
                    Reply(pipe,'+');
                    // Allow a slow dual-stack verification after startup. A stalled
                    // owner must never keep privileged forwarding indefinitely.
                    var signal = new byte[1];
                    for (;;) {
                        var next = pipe.ReadAsync(signal,0,1);
                        if (!next.Wait(60000) || next.Result != 1 || signal[0] != '?') break;
    #if TUN_FIXTURE
                    TraceFixture(String.Join(", ",NetworkInterface.GetAllNetworkInterfaces().Select(a=>a.Name+" "+a.OperationalStatus)));
#endif
                    if (child.HasExited || !Ready()) throw new IOException();
                        Reply(pipe,'+');
                    }
                } finally {
                    if (!child.HasExited) child.Kill();
                    if (!child.WaitForExit(3000)) throw new IOException();
                }
            }
            for (int i=0;i<20 && Ready();++i) Thread.Sleep(100);
            Reply(pipe, Ready() ? 'X' : '.');
        }
    }
    static bool Ready() => NetworkInterface.GetAllNetworkInterfaces().Any(a => a.Name == Device && a.OperationalStatus == OperationalStatus.Up);

    // The job handle remains in this short-lived process. A hard exit
    // closes the last handle and terminates the elevated network core.
    static class Job {
        [DllImport("kernel32.dll")] static extern IntPtr CreateJobObject(IntPtr attrs, IntPtr name);
        [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int info, byte[] data, int size);
        [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
        public static void Attach(Process child) {
            var job=CreateJobObject(IntPtr.Zero,IntPtr.Zero);
            // JOBOBJECT_EXTENDED_LIMIT_INFORMATION on x64, LimitFlags at byte 16.
            var limits=new byte[144];
            BitConverter.GetBytes(0x2000).CopyTo(limits,16);
            if (job==IntPtr.Zero || !SetInformationJobObject(job,9,limits,limits.Length) ||
                !AssignProcessToJobObject(job,child.Handle)) throw new IOException();
        }
    }
#if TUN_FIXTURE
    static void TraceFixture(string line) {
        try { if (line!=null) File.AppendAllText(Self+".log",line+Environment.NewLine); } catch {}
    }
#endif
    static int Main(string[] args) {
        try {
            if (args.Length == 1 && args[0] == "--uplink") return Uplink();
            if (args.Length == 3 && args[0] == "--tun") { Tun(args[1],uint.Parse(args[2])); return 0; }
            using (var mutex = new Mutex(false,@"Local\TitoraCode.Route.v1")) {
                try { if (!mutex.WaitOne(0)) { Reply(Output,'#'); return 1; } } catch (AbandonedMutexException) {}
                using (var key=Registry.CurrentUser.OpenSubKey(Settings,true)) {
                    Restore(key);
                    if (args.Length == 1 && args[0]=="--recover") return 0;
                    if (args.Length != 0) return 1;
                    var frame=ReadFrame(Input);
                    if (Active(key)) { Reply(Output,'#'); return 1; }
                    if (Valid(frame,true)) Desktop(key,Port(frame));
                    else if (Valid(frame,false)) Elevate(frame);
                    else return 1;
                }
            }
            return 0;
        } catch (Exception error) {
#if TUN_FIXTURE
            TraceFixture(error.ToString());
#else
            _ = error;
#endif
            try { Reply(Output,'!'); } catch {}
            return 1;
        }
    }
}
