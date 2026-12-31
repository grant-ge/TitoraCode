// One WebView2 environment per profile. Remote content has no Tauri bridge.
// Commands and replies travel only over inherited handles, never a TCP port.
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

sealed class Browser : ApplicationContext {
    internal sealed class Request {
        public string profile, label, password, locale, url;
        public int port;
        public bool chinese, newWindow;
    }

    readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 32768 };
    readonly StreamReader input = new StreamReader(Console.OpenStandardInput(),new UTF8Encoding(false,true));
    readonly StreamWriter output = new StreamWriter(Console.OpenStandardOutput(),new UTF8Encoding(false)){AutoFlush=true, NewLine="\n"};
    readonly List<Window> windows = new List<Window>();
    CoreWebView2Environment environment;
    Request first;
    string home, zone;
    int pages;
    Window active;
    bool stopped;
    string T(string zh,string en) => first.chinese ? zh : en;

    [STAThread]
    static void Main(string[] args) {
        if (args.Length == 1 && args[0] == "--default") {
            foreach(var scheme in new[]{"http","https"}) {
                using(var key=Microsoft.Win32.Registry.CurrentUser.OpenSubKey(
                    @"Software\Microsoft\Windows\Shell\Associations\UrlAssociations\"+scheme+@"\UserChoice")) {
                    if ((key?.GetValue("ProgId") as string)!="TitoraCode.URL") Environment.ExitCode=1;
                }
            }
            return;
        }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        var app = new Browser();
        Application.Idle += app.Begin;
        Application.Run(app);
    }

    async void Begin(object sender,EventArgs args) {
        Application.Idle -= Begin;
        string error = "engin";
        try {
            while (!stopped) {
                var line = await input.ReadLineAsync();
                if (line == null) break;
                var request = json.Deserialize<Request>(line);
                if (first == null) {
                    first = request;
                    error = "store";
                    Directory.CreateDirectory(first.profile);
                    error = "engin";
                    zone = Environment.GetEnvironmentVariable("TZ");
                    var proxy = first.port==0 ? "" : "--proxy-server=http://127.0.0.1:" + first.port + " --disable-quic";
                    var options = new CoreWebView2EnvironmentOptions(proxy,
                        String.IsNullOrEmpty(first.locale) ? null : first.locale);
                    environment = await CoreWebView2Environment.CreateAsync(null,first.profile,options);
                    home = File.ReadAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"home.html"))
                        .Replace("__LANG__",first.chinese ? "zh-CN" : "en")
                        .Replace("__ROUTE__",first.port==0 ? "system" : "proxy")
                        .Replace("__STORAGE__","profile").Replace("⌘L","Ctrl+L").Replace("this Mac","this PC");
                }
                var ok = await Open(request.url, request.newWindow);
                output.WriteLine(ok ? "ready" : "limit");
            }
        } catch { try { output.WriteLine(error); } catch {} }
        finally { Stop(); }
    }
    void Stop() {
        if (stopped) return;
        stopped=true;
        foreach(var w in windows.ToArray()) w.Close();
        ExitThread();
    }
    static bool Web(string url) =>
        Uri.TryCreate(url,UriKind.Absolute,out var u) && (u.Scheme=="http" || u.Scheme=="https") && String.IsNullOrEmpty(u.UserInfo);

    async Task<bool> Open(string url, bool newWindow) {
        if (stopped || (!String.IsNullOrEmpty(url) && !Web(url))) return false;
        bool create=active==null || newWindow;
        bool add=create || !String.IsNullOrEmpty(url);
        if ((create && windows.Count>=16) || (add && pages>=128)) return false;
        if (create) {
            active=new Window(this);
            windows.Add(active);
            active.Show();
        }
        var target=active;
        if (target.WindowState == FormWindowState.Minimized) target.WindowState=FormWindowState.Normal;
        target.Activate();
        target.BringToFront();
        if (add) await target.Add(url);
        return true;
    }

    sealed class Window : Form {
        readonly Browser owner;
        readonly TabControl tabs = new TabControl {
            Dock=DockStyle.Fill, SizeMode=TabSizeMode.Fixed, ItemSize=new Size(214,31), ShowToolTips=true
        };
        readonly TextBox address = new TextBox {Dock=DockStyle.Fill, Margin=new Padding(4,5,4,0)};
        WebView2 Current => tabs.SelectedTab?.Controls.OfType<WebView2>().FirstOrDefault();
        string NameOf(WebView2 view) => String.IsNullOrEmpty(view.CoreWebView2?.DocumentTitle)
            ? owner.T("新标签页","New tab") : view.CoreWebView2.DocumentTitle;
        public Window(Browser browser) {
            owner=browser;
            Text="Titora Browser";
            Size=new Size(1160,790);
            MinimumSize=new Size(650,420);
            Font=new Font("Segoe UI",10);
            KeyPreview=true;
            StartPosition=FormStartPosition.CenterScreen;
            var bar=new TableLayoutPanel { Dock=DockStyle.Top, Height=46, Padding=new Padding(6,5,6,4),
                ColumnCount=9, RowCount=1, BackColor=Color.WhiteSmoke };
            for(int i=0;i<9;i++) bar.ColumnStyles.Add(i==4 ? new ColumnStyle(SizeType.Percent,100) : new ColumnStyle(SizeType.Absolute,42));
            void ActionButton(string title,Action click) {
                var b=new Button {Text=title,FlatStyle=FlatStyle.Flat,Dock=DockStyle.Fill,Margin=new Padding(1)};
                b.FlatAppearance.BorderSize=0;
                b.Click+=(s,e)=>click();
                bar.Controls.Add(b);
            }
            ActionButton("←",()=>{if(Current?.CanGoBack==true)Current.GoBack();});
            ActionButton("→",()=>{if(Current?.CanGoForward==true)Current.GoForward();});
            ActionButton("↻",()=>Current?.Reload());
            ActionButton("⌂",()=>Current?.NavigateToString(owner.home));
            bar.Controls.Add(address);
            ActionButton("+",()=>Launch("",false));
            ActionButton("×",CloseTab);
            ActionButton("▾",ListTabs);
            ActionButton("☰",Tools);
            Controls.Add(tabs);
            Controls.Add(bar);
            Activated+=(s,e)=>owner.active=this;
            FormClosed+=(s,e)=>{
                owner.pages-=tabs.TabCount;
                owner.windows.Remove(this);
                if(owner.active==this)owner.active=owner.windows.LastOrDefault();
                if(owner.windows.Count==0)owner.Stop();
            };
            tabs.SelectedIndexChanged+=(s,e)=>RefreshAddress();
            address.KeyDown+=(s,e)=>{
                if (e.KeyCode!=Keys.Enter) return;
                e.SuppressKeyPress=true;
                string dest=address.Text.Trim();
                if (!dest.Contains("://")) dest="https://"+dest;
                if (Web(dest)) Current?.CoreWebView2?.Navigate(dest);
                else System.Media.SystemSounds.Beep.Play();
            };
        }
        void RefreshAddress() {
            var view=Current;
            if(view==null || view.IsDisposed)return;
            var uri=view.Source?.AbsoluteUri;
            address.Text=uri=="about:blank" ? "" : uri;
            Text=NameOf(view)+" — "+(String.IsNullOrEmpty(owner.first.label) ? "Titora Browser" : owner.first.label);
        }
        void CloseTab() {
            if(tabs.TabCount<=1){Close();return;}
            var page=tabs.SelectedTab;
            if (page==null)return;
            owner.pages--;
            tabs.TabPages.Remove(page);
            page.Dispose();
        }
        void ListTabs() {
            var menu=new ContextMenuStrip();
            foreach(TabPage tab in tabs.TabPages) {
                var entry=menu.Items.Add(tab.ToolTipText.Replace("&","&&"));
                entry.Click+=(s,e)=>tabs.SelectedTab=tab;
            }
            menu.Closed+=(s,e)=>menu.Dispose();
            menu.Show(Cursor.Position);
        }
        void Tools() {
            var menu=new ContextMenuStrip();
            menu.Items.Add(owner.T("新建窗口","New window"),null,(s,e)=>Launch("",true));
            menu.Items.Add(owner.T("网页检查器","Developer tools"),null,(s,e)=>Current?.CoreWebView2?.OpenDevToolsWindow());
            menu.Items.Add("WebView2 "+owner.environment.BrowserVersionString).Enabled=false;
            menu.Closed+=(s,e)=>menu.Dispose();
            menu.Show(Cursor.Position);
        }
        async void Launch(string url,bool window) {
            try {
                if (String.IsNullOrEmpty(url) && !window) {
                    if (owner.pages<128) await Add("");
                } else await owner.Open(url,window);
            } catch { if(!IsDisposed) MessageBox.Show(owner.T("网页初始化失败","Page initialization failed")); }
        }
        protected override bool ProcessCmdKey(ref Message msg,Keys key) {
            switch(key) {
                case Keys.Control|Keys.L:address.Focus();address.SelectAll();return true;
                case Keys.Control|Keys.T:Launch("",false);return true;
                case Keys.Control|Keys.N:Launch("",true);return true;
                case Keys.Control|Keys.W:CloseTab();return true;
                case Keys.Control|Keys.Tab:
                case Keys.Control|Keys.Shift|Keys.Tab:
                    if(tabs.TabCount>0)tabs.SelectedIndex=(tabs.SelectedIndex+tabs.TabCount+(key.HasFlag(Keys.Shift)?-1:1))%tabs.TabCount;
                    return true;
                default:return base.ProcessCmdKey(ref msg,key);
            }
        }

        public async Task Add(string url) {
            var page=new TabPage(owner.T("新标签页","New tab"));
            var view=new WebView2 { Dock=DockStyle.Fill };
            owner.pages++;
            page.Controls.Add(view);
            tabs.TabPages.Add(page);
            tabs.SelectedTab=page;
            try {
                await view.EnsureCoreWebView2Async(owner.environment);
                if(view.IsDisposed)return;
                var web=view.CoreWebView2;
                web.Settings.AreHostObjectsAllowed=false;
                web.Settings.IsWebMessageEnabled=false;
                web.Settings.IsStatusBarEnabled=true;
                web.PermissionRequested+=(s,e)=>e.State=CoreWebView2PermissionState.Deny;
                web.DownloadStarting+=(s,e)=>e.Cancel=true;
                web.NavigationStarting+=(s,e)=>{if(!Web(e.Uri) && e.Uri!="about:blank")e.Cancel=true;};
                web.NewWindowRequested+=(s,e)=>{
                    e.Handled=true;
                    if(Web(e.Uri) && e.IsUserInitiated)Launch(e.Uri,false);
                };
                web.BasicAuthenticationRequested+=(s,e)=>{
                    if(owner.first.port!=0 && Uri.TryCreate(e.Uri,UriKind.Absolute,out var uri)
                       && uri.Host=="127.0.0.1" && uri.Port==owner.first.port && uri.Scheme=="http") {
                        e.Response.UserName="titora";
                        e.Response.Password=owner.first.password;
                    } else e.Cancel=true;
                };
                web.DocumentTitleChanged+=(s,e)=>{
                    var title=NameOf(view);
                    page.Text=(title.Length>28 ? title.Substring(0,27)+"…" : title).Replace("&","&&");
                    page.ToolTipText=title;
                    if(view==Current)RefreshAddress();
                };
                web.SourceChanged+=(s,e)=>{if(view==Current)RefreshAddress();};
                if(!String.IsNullOrEmpty(owner.zone)) {
                    await web.CallDevToolsProtocolMethodAsync("Emulation.setTimezoneOverride",
                        owner.json.Serialize(new{timezoneId=owner.zone}));
                }
                if(view.IsDisposed)return;
                if(String.IsNullOrEmpty(url))view.NavigateToString(owner.home);
                else web.Navigate(url);
            } catch {
                if (!page.IsDisposed) {
                    owner.pages--;
                    tabs.TabPages.Remove(page);
                    page.Dispose();
                }
                throw;
            }
        }
    }
}
