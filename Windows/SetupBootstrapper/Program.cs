using System.Diagnostics;
using System.IO.Compression;
using System.Reflection;
using System.Text;

namespace CashierGoldSetup;

internal static class Program
{
    // كلمة سر التسطيب: تُطلب قبل بدء النسخ. غيّرها هنا قبل أي بناء رسمي لعميل جديد.
    private const string SetupPassword = "0141784783";

    static string ReadMaskedPassword()
    {
        var sb = new StringBuilder();
        while (true)
        {
            ConsoleKeyInfo key = Console.ReadKey(intercept: true);
            if (key.Key == ConsoleKey.Enter) { Console.WriteLine(); break; }
            if (key.Key == ConsoleKey.Backspace)
            {
                if (sb.Length > 0) { sb.Length--; Console.Write("\b \b"); }
                continue;
            }
            if (!char.IsControl(key.KeyChar))
            {
                sb.Append(key.KeyChar);
                Console.Write("*");
            }
        }
        return sb.ToString();
    }

    static int Main()
    {
        string log = Path.Combine(Path.GetTempPath(), "CashierGold-Setup-Error.txt");
        try
        {
            Console.WriteLine("Cashier Gold - Setup");
            Console.WriteLine("=====================");
            bool ok = false;
            for (int attempt = 1; attempt <= 3; attempt++)
            {
                Console.Write("Enter setup password: ");
                string entered = ReadMaskedPassword();
                if (entered == SetupPassword) { ok = true; break; }
                Console.WriteLine("Wrong password.");
            }
            if (!ok)
            {
                Console.WriteLine("Too many wrong attempts. Setup cancelled.");
                Console.WriteLine("Press Enter to close...");
                Console.ReadLine();
                return 1;
            }

            string installDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Cashier Gold");
            Directory.CreateDirectory(installDir);

            foreach (var p in Process.GetProcessesByName("CashierGold.App"))
            {
                try
                {
                    if (!p.HasExited)
                    {
                        p.CloseMainWindow();
                        if (!p.WaitForExit(2000)) p.Kill(true);
                        p.WaitForExit(3000);
                    }
                }
                catch { }
                finally { p.Dispose(); }
            }

            string tempZip = Path.Combine(Path.GetTempPath(), "CashierGold-payload.zip");
            if (File.Exists(tempZip)) File.Delete(tempZip);
            using (Stream? stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("CashierGoldSetup.payload.zip"))
            {
                if (stream == null) throw new InvalidOperationException("Setup payload was not found.");
                using FileStream fs = File.Create(tempZip); stream.CopyTo(fs);
            }

            using (ZipArchive archive = ZipFile.OpenRead(tempZip))
            {
                string root = Path.GetFullPath(installDir).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
                foreach (ZipArchiveEntry entry in archive.Entries)
                {
                    string destination = Path.GetFullPath(Path.Combine(installDir, entry.FullName));
                    if (!destination.StartsWith(root, StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException("Invalid setup payload.");
                    if (string.IsNullOrEmpty(entry.Name)) { Directory.CreateDirectory(destination); continue; }
                    Directory.CreateDirectory(Path.GetDirectoryName(destination)!);
                    Exception? last = null;
                    for (int attempt = 1; attempt <= 10; attempt++)
                    {
                        try { entry.ExtractToFile(destination, true); last = null; break; }
                        catch (Exception ex) { last = ex; Thread.Sleep(300); }
                    }
                    if (last != null) throw new IOException($"Could not replace '{destination}'. Close Cashier Gold and try again.", last);
                }
            }
            try { File.Delete(tempZip); } catch { }

            string exe = Path.Combine(installDir, "CashierGold.App.exe");
            if (!File.Exists(exe)) throw new FileNotFoundException("CashierGold.App.exe was not installed.", exe);

            string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
            string shortcut = Path.Combine(desktop, "Cashier Gold.lnk");
            string ps = "$ws=New-Object -ComObject WScript.Shell;" +
                        "$s=$ws.CreateShortcut('" + shortcut.Replace("'", "''") + "');" +
                        "$s.TargetPath='" + exe.Replace("'", "''") + "';" +
                        "$s.WorkingDirectory='" + installDir.Replace("'", "''") + "';" +
                        "$s.IconLocation='" + Path.Combine(installDir, "cashier-gold.ico").Replace("'", "''") + ",0';" +
                        "$s.Save();";
            string encoded = Convert.ToBase64String(Encoding.Unicode.GetBytes(ps));
            using (Process proc = Process.Start(new ProcessStartInfo
            {
                FileName = "powershell.exe", Arguments = "-NoProfile -ExecutionPolicy Bypass -EncodedCommand " + encoded,
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true
            })!)
            {
                proc.WaitForExit();
                if (proc.ExitCode != 0) throw new InvalidOperationException("Could not create desktop shortcut: " + proc.StandardError.ReadToEnd());
            }

            Process.Start(new ProcessStartInfo { FileName = exe, WorkingDirectory = installDir, UseShellExecute = true });
            return 0;
        }
        catch (Exception ex)
        {
            try { File.WriteAllText(log, ex.ToString()); } catch { }
            Console.Error.WriteLine("Cashier Gold Setup Error:"); Console.Error.WriteLine(ex);
            Console.Error.WriteLine("Details saved to: " + log); Console.WriteLine("Press Enter to close..."); Console.ReadLine(); return 1;
        }
    }
}
