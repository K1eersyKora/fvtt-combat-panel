using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("FVTT 缓存客户端")]
[assembly: AssemblyProduct("FVTT Cache Client")]
[assembly: AssemblyVersion("0.2.0.0")]
[assembly: AssemblyFileVersion("0.2.0.0")]

internal static class Program {
 public static string Root=AppDomain.CurrentDomain.BaseDirectory;
 public static string Data=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"FVTTCacheClient");
 public static string Smoke=null;
 public static string SmokeGameUrl=null;
 public static JavaScriptSerializer Json=new JavaScriptSerializer();
 [STAThread] static void Main(string[] args){
  for(int i=0;i<args.Length;i++){if(args[i]=="--smoke"&&i+1<args.Length)Smoke=Path.GetFullPath(args[++i]);if(args[i]=="--data-dir"&&i+1<args.Length)Data=Path.GetFullPath(args[++i]);if(args[i]=="--smoke-game-url"&&i+1<args.Length)SmokeGameUrl=args[++i];}
  bool created;using(var mutex=new Mutex(true,Smoke==null?"Local\\FVTTCacheClient":"Local\\FVTTCacheClientSmoke",out created)){
   if(!created){MessageBox.Show("缓存客户端已经在运行。","FVTT 缓存客户端");return;}
   Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
   Application.ThreadException+=(s,e)=>{if(Smoke==null)MessageBox.Show(e.Exception.Message,"FVTT 缓存客户端");};
   try{Directory.CreateDirectory(Data);Application.Run(new Launcher());}catch(Exception e){if(Smoke!=null){Directory.CreateDirectory(Smoke);File.WriteAllText(Path.Combine(Smoke,"native-error.txt"),e.ToString());}else MessageBox.Show(e.Message,"无法启动缓存客户端");}
  }
 }
 public static string Quote(string value){return "\""+value.Replace("\"","\\\"")+"\"";}
 public static string S(Dictionary<string,object> x,string k){object v;return x.TryGetValue(k,out v)&&v!=null?Convert.ToString(v):"";}
 public static bool LocalHttp(string url){Uri uri;return Uri.TryCreate(url,UriKind.Absolute,out uri)&&uri.Scheme=="http"&&uri.Host=="127.0.0.1";}
 public static void OpenFolder(string folder){if(!Path.IsPathRooted(folder))return;Directory.CreateDirectory(folder);Process.Start(new ProcessStartInfo("explorer.exe",Quote(Path.GetFullPath(folder))){UseShellExecute=true});}
}

internal sealed class Launcher:Form {
 private WebView2 view=new WebView2();private Process host;private string origin;
 private Dictionary<string,GameWindow> games=new Dictionary<string,GameWindow>();private bool stopping=false;
 public Launcher(){Text="FVTT 缓存客户端";MinimumSize=new Size(900,720);Size=new Size(1280,900);StartPosition=FormStartPosition.CenterScreen;BackColor=Color.FromArgb(16,21,29);view.Dock=DockStyle.Fill;Controls.Add(view);Shown+=async(s,e)=>await Start();FormClosed+=(s,e)=>Stop();if(Program.Smoke!=null){ShowInTaskbar=false;StartPosition=FormStartPosition.Manual;Location=new Point(-2200,0);}}
 private async Task Start(){try{
   var info=new ProcessStartInfo(Path.Combine(Program.Root,"runtime","node.exe"),Program.Quote(Path.Combine(Program.Root,"app","src","desktop-host.mjs"))+" --data-dir "+Program.Quote(Program.Data));info.UseShellExecute=false;info.CreateNoWindow=true;info.WindowStyle=ProcessWindowStyle.Hidden;info.RedirectStandardOutput=true;info.RedirectStandardError=true;info.RedirectStandardInput=true;info.StandardOutputEncoding=System.Text.Encoding.UTF8;info.StandardErrorEncoding=System.Text.Encoding.UTF8;
   host=Process.Start(info);host.ErrorDataReceived+=(s,e)=>{if(!String.IsNullOrEmpty(e.Data))try{File.AppendAllText(Path.Combine(Program.Data,"client.log"),DateTime.UtcNow.ToString("o")+" "+e.Data+Environment.NewLine);}catch{}};host.BeginErrorReadLine();
   var lineTask=host.StandardOutput.ReadLineAsync();if(await Task.WhenAny(lineTask,Task.Delay(20000))!=lineTask)throw new Exception("本地缓存服务启动超时。");
   var result=Program.Json.Deserialize<Dictionary<string,object>>(await lineTask);string url=Program.S(result,"url");if(!Program.LocalHttp(url))throw new Exception("本地服务返回了无效地址。");origin=new Uri(url).GetLeftPart(UriPartial.Authority);
   var options=new CoreWebView2EnvironmentOptions();options.AdditionalBrowserArguments="--force-high-performance-gpu";
   var env=await CoreWebView2Environment.CreateAsync(null,Path.Combine(Program.Data,"launcher-webview"),options);await view.EnsureCoreWebView2Async(env);
   view.CoreWebView2.Settings.AreDevToolsEnabled=true;view.CoreWebView2.WebMessageReceived+=Message;
   view.CoreWebView2.NavigationStarting+=(s,e)=>{if(!e.Uri.StartsWith(origin+"/",StringComparison.OrdinalIgnoreCase)&&e.Uri!="about:blank")e.Cancel=true;};
   if(Program.Smoke!=null)view.CoreWebView2.NavigationCompleted+=async(s,e)=>{try{await Task.Delay(2500);Directory.CreateDirectory(Program.Smoke);var state=await view.CoreWebView2.ExecuteScriptAsync("JSON.stringify({title:document.title,heading:document.querySelector('h1')?.textContent,servers:document.querySelectorAll('.server').length,status:document.querySelector('#status')?.textContent})");File.WriteAllText(Path.Combine(Program.Smoke,"native-smoke.json"),state);using(var stream=File.Create(Path.Combine(Program.Smoke,"native-ui.png")))await view.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,stream);if(Program.SmokeGameUrl!=null){var message=new {type="openGame",id="native-smoke-game",url=Program.SmokeGameUrl,name="原生游戏窗口验证",cacheDir=Path.Combine(Program.Data,"smoke-game")};await view.CoreWebView2.ExecuteScriptAsync("window.chrome.webview.postMessage("+Program.Json.Serialize(message)+")");for(int i=0;i<100&&!games.ContainsKey("native-smoke-game");i++)await Task.Delay(100);if(!games.ContainsKey("native-smoke-game"))throw new Exception("原生打开游戏消息未到达");await games["native-smoke-game"].SmokeCapture(Program.Smoke);}}catch(Exception ex){File.WriteAllText(Path.Combine(Program.Smoke,"native-error.txt"),ex.ToString());}finally{Close();}};
   view.CoreWebView2.Navigate(url);
  }catch(Exception e){if(Program.Smoke!=null){Directory.CreateDirectory(Program.Smoke);File.WriteAllText(Path.Combine(Program.Smoke,"native-error.txt"),e.ToString());Close();}else MessageBox.Show(this,e.Message,"启动失败");}}
 private async void Message(object sender,CoreWebView2WebMessageReceivedEventArgs e){
  try{if(!e.Source.StartsWith(origin+"/",StringComparison.OrdinalIgnoreCase))return;var msg=Program.Json.Deserialize<Dictionary<string,object>>(e.WebMessageAsJson);var type=Program.S(msg,"type");
   if(type=="chooseFolder"){using(var picker=new FolderBrowserDialog()){picker.Description="选择本地缓存目录";var current=Program.S(msg,"current");if(Directory.Exists(current))picker.SelectedPath=current;if(picker.ShowDialog(this)==DialogResult.OK)view.CoreWebView2.PostWebMessageAsJson(Program.Json.Serialize(new {type="folderSelected",path=picker.SelectedPath}));}}
   if(type=="openFolder")Program.OpenFolder(Program.S(msg,"path"));
   if(type=="openGame"){string id=Program.S(msg,"id"),url=Program.S(msg,"url");if(!Program.LocalHttp(url)||id.Length>80)return;GameWindow existing;if(games.TryGetValue(id,out existing)&&!existing.IsDisposed){existing.Activate();return;}var game=new GameWindow(url,Program.S(msg,"name"),Program.S(msg,"cacheDir"));games[id]=game;game.FormClosed+=(s,a)=>games.Remove(id);game.Show();await game.Initialize();}
   if(type=="closeGame"){GameWindow game;if(games.TryGetValue(Program.S(msg,"id"),out game))game.Close();}
  }catch(Exception ex){view.CoreWebView2.PostWebMessageAsJson(Program.Json.Serialize(new {type="error",message=ex.Message}));}
 }
 private void Stop(){if(stopping)return;stopping=true;foreach(var g in new List<GameWindow>(games.Values))g.Close();if(host!=null){try{host.StandardInput.WriteLine("quit");if(!host.WaitForExit(5000))host.Kill();}catch{}host.Dispose();}view.Dispose();}
}

internal sealed class GameWindow:Form {
 private WebView2 view=new WebView2();private ToolStrip tools=new ToolStrip();private ToolStripLabel status=new ToolStripLabel("正在连接…");private string url,name,cacheDir;private System.Windows.Forms.Timer timer=new System.Windows.Forms.Timer();private bool polling;
 public GameWindow(string address,string title,string folder){url=address;name=title;cacheDir=folder;Text=title+" · FVTT 缓存客户端";Size=new Size(1500,950);MinimumSize=new Size(850,600);StartPosition=FormStartPosition.CenterScreen;BackColor=Color.Black;
  tools.GripStyle=ToolStripGripStyle.Hidden;tools.BackColor=Color.FromArgb(25,34,46);tools.ForeColor=Color.Gainsboro;tools.Padding=new Padding(8,5,8,5);tools.Font=new Font("Microsoft YaHei UI",9);tools.Items.Add("刷新",null,(s,e)=>view.Reload());tools.Items.Add("预下载可见资源",null,async(s,e)=>{if(view.CoreWebView2!=null)await view.CoreWebView2.ExecuteScriptAsync("globalThis.fccPreloadVisible?.().catch(e=>ui.notifications?.warn(e.message))");});tools.Items.Add("缓存目录",null,(s,e)=>Program.OpenFolder(cacheDir));tools.Items.Add(new ToolStripSeparator());tools.Items.Add(status);tools.Dock=DockStyle.Top;view.Dock=DockStyle.Fill;Controls.Add(view);Controls.Add(tools);timer.Interval=1800;timer.Tick+=async(s,e)=>await Poll();FormClosed+=(s,e)=>{timer.Stop();timer.Dispose();view.Dispose();};if(Program.Smoke!=null){ShowInTaskbar=false;StartPosition=FormStartPosition.Manual;Location=new Point(-2200,0);}
 }
 public async Task Initialize(){var options=new CoreWebView2EnvironmentOptions();options.AdditionalBrowserArguments="--force-high-performance-gpu";var env=await CoreWebView2Environment.CreateAsync(null,Path.Combine(cacheDir,"browser-profile"),options);await view.EnsureCoreWebView2Async(env);
  view.CoreWebView2.Settings.AreDevToolsEnabled=true;
  view.CoreWebView2.NewWindowRequested+=(s,e)=>{Uri target;if(Uri.TryCreate(e.Uri,UriKind.Absolute,out target)&&(target.Scheme=="https"||target.Scheme=="http")){e.Handled=true;Process.Start(new ProcessStartInfo(e.Uri){UseShellExecute=true});}};
  string script=File.ReadAllText(Path.Combine(Program.Root,"app","ui","asset-bridge.js"));view.CoreWebView2.NavigationCompleted+=async(s,e)=>{if(view.Source!=null&&view.Source.GetLeftPart(UriPartial.Authority)==url&&view.Source.AbsolutePath=="/game")await view.CoreWebView2.ExecuteScriptAsync(script);};view.CoreWebView2.Navigate(url+"/join");timer.Start();}
 public async Task SmokeCapture(string folder){for(int i=0;i<150;i++){if(view.CoreWebView2!=null&&view.Source!=null&&view.Source.AbsolutePath=="/join"&&view.CoreWebView2.DocumentTitle!="")break;await Task.Delay(100);}if(view.CoreWebView2==null)throw new Exception("游戏 WebView 初始化失败");await Task.Delay(600);var state=await view.CoreWebView2.ExecuteScriptAsync("JSON.stringify({title:document.title,url:location.origin+location.pathname,body:document.body.innerText.slice(0,200)})");File.WriteAllText(Path.Combine(folder,"native-game.json"),state);using(var stream=File.Create(Path.Combine(folder,"native-game.png")))await view.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,stream);}
 private async Task Poll(){if(polling||IsDisposed)return;polling=true;try{using(var web=new System.Net.Http.HttpClient()){web.Timeout=TimeSpan.FromSeconds(2);var raw=await web.GetStringAsync(url+"/__fcc/local/status");var state=Program.Json.Deserialize<Dictionary<string,object>>(raw);string text=Program.S(state,"mode")=="accelerated"?"增量加速":"兼容连接";text+="  ·  本地命中 "+Program.S(state,"cacheHits")+"  ·  下载 "+Program.S(state,"downloads");object p;if(state.TryGetValue("prefetch",out p)){var pre=p as Dictionary<string,object>;if(pre!=null&&Program.S(pre,"running")=="True")text+="  ·  预下载 "+Program.S(pre,"done")+" / "+Program.S(pre,"total");}status.Text=text;}}catch{status.Text="正在等待本地缓存服务…";}finally{polling=false;}}
}
