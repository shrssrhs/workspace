using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Threading;
using System.Windows.Forms;

internal static class Workspace {
    const string Url = "http://127.0.0.1:8788";
    static readonly string Bin = AppDomain.CurrentDomain.BaseDirectory;
    static readonly string Root = Path.GetFullPath(Path.Combine(Bin, "..", ".."));

    static bool Ready() {
        try {
            var req = (HttpWebRequest)WebRequest.Create(Url + "/api/config");
            req.Timeout = 700;
            req.Proxy = null;
            using (var res = req.GetResponse())
            using (var reader = new StreamReader(res.GetResponseStream())) {
                string body = reader.ReadToEnd();
                return body.Contains("\"id\":\"openrouter\"") && !body.Contains("\"id\":\"anthropic\"");
            }
        } catch (WebException) { return false; }
    }

    static void EnsureServer() {
        if (Ready()) return;
        var info = new ProcessStartInfo(Path.Combine(Bin, "node.exe"), "--experimental-strip-types scripts/openrouter.ts");
        info.WorkingDirectory = Root;
        info.CreateNoWindow = true;
        info.UseShellExecute = false;
        using (var child = Process.Start(info)) {
            for (int i = 0; i < 70; i++) {
                Thread.Sleep(200);
                if (Ready()) return;
                if (child.HasExited) break;
            }
        }
        throw new Exception("Could not start Workspace on port 8788. Run openrouter.cmd to view the server output.");
    }

    static void OpenWindow() {
        foreach (var relative in new[] {@"Google\Chrome\Application\chrome.exe", @"Microsoft\Edge\Application\msedge.exe"}) {
            foreach (var folder in new[] {Environment.SpecialFolder.ProgramFiles,
                    Environment.SpecialFolder.ProgramFilesX86, Environment.SpecialFolder.LocalApplicationData}) {
                var browser = Path.Combine(Environment.GetFolderPath(folder), relative);
                if (!File.Exists(browser)) continue;
                try {
                    using (var process = Process.Start(browser, "--app=" + Url + "/")) {
                        if (!process.WaitForExit(1500)) return;
                    }
                    // Chromium may forward a new window to an already running instance.
                    foreach (var existing in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(browser))) {
                        using (existing) {
                            if (existing.MainWindowHandle != IntPtr.Zero) return;
                        }
                    }
                } catch (System.ComponentModel.Win32Exception) { continue; }
            }
        }
        Process.Start(Url);
    }

    [STAThread]
    static int Main(string[] args) {
        try {
            using (var gate = new Mutex(false, @"Local\WorkspaceOpenRouterStart")) {
                if (!gate.WaitOne(20000)) throw new Exception("Workspace is still starting.");
                try { EnsureServer(); } finally { gate.ReleaseMutex(); }
            }
            if (args.Length == 0) OpenWindow();
            else if (args[0] == "--phone") {
                Process.Start(new ProcessStartInfo(Path.Combine(Root, "phone.cmd")) {
                    WorkingDirectory = Root, UseShellExecute = true
                });
            }
            return 0;
        } catch (Exception error) {
            MessageBox.Show(error.Message, "Workspace", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
