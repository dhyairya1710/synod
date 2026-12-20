// Test-only meter for synthetic, one-turn app-server chat. Both arms use the same
// binary and meter. Do not persist RPC messages, account information or prompts.
using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using System.Web.Script.Serialization;

class Meter {
    static int Main(string[] args) {
        var exe = Environment.GetEnvironmentVariable("BENCH_NATIVE_CODEX");
        if (args.Length < 2 || args[0] != "app-server" || args[1] != "--stdio" ||
            !Path.IsPathRooted(exe) || !String.Equals(Path.GetFileName(exe), "codex.exe",
                StringComparison.OrdinalIgnoreCase)) return 2;
        var psi = new ProcessStartInfo(exe, String.Join(" ", args.Select(
            a => "\"" + a.Replace("\"", "\\\"") + "\""))) {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true,
            RedirectStandardOutput = true, StandardOutputEncoding = new UTF8Encoding(false)
        };
        var path = Environment.GetEnvironmentVariable("BENCH_COUNTS");
        var json = new JavaScriptSerializer();
        using (var child = Process.Start(psi)) {
            try {
                var pump = new System.Threading.Thread(() => {
                    using (var input = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8)) {
                        using (var pipe = new StreamWriter(child.StandardInput.BaseStream, new UTF8Encoding(false))) {
                            pipe.AutoFlush = true;
                            string line;
                            while ((line = input.ReadLine()) != null) pipe.WriteLine(line);
                        }
                    }
                });
                pump.IsBackground = true;
                pump.Start();
                using (var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false))) {
                    output.AutoFlush = true;
                    string line;
                    while ((line = child.StandardOutput.ReadLine()) != null) {
                        if (line.Contains("thread/tokenUsage/updated")) {
                            dynamic message = json.DeserializeObject(line);
                            if (message["method"] == "thread/tokenUsage/updated") {
                                dynamic u = message["params"]["tokenUsage"]["total"];
                                var value = new { input = (int)u["inputTokens"],
                                    cached = (int)u["cachedInputTokens"], output = (int)u["outputTokens"] };
                                File.WriteAllText(path, json.Serialize(value));
                            }
                        }
                        output.WriteLine(line);
                    }
                }
                child.WaitForExit();
                return child.ExitCode;
            } finally {
                if (!child.HasExited) child.Kill();
            }
        }
    }
}
