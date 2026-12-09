#nullable enable
using System.Diagnostics;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.Versioning;
using System.Security.Cryptography;
using System.Text;

namespace CashierGoldSetup;

internal static class Program
{
    // لا تحتفظ بكلمة مرور التسطيب كنص صريح داخل ملفات المصدر.
    private const int SetupPasswordIterations = 600_000;
    private const string SetupPasswordSalt = "qYVnj+7C+3mkhW7XnSdsUQ==";
    private const string SetupPasswordHash = "8tplsrdCo6dPPCuqwoCSSTiYrKaYhU0L5s7CCwqfhbY=";

    private static bool VerifySetupPassword(string candidate)
    {
        var salt = Convert.FromBase64String(SetupPasswordSalt);
        var expected = Convert.FromBase64String(SetupPasswordHash);
        var actual = Rfc2898DeriveBytes.Pbkdf2(candidate, salt, SetupPasswordIterations, HashAlgorithmName.SHA256, expected.Length);
        return CryptographicOperations.FixedTimeEquals(actual, expected);
    }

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

    [SupportedOSPlatform("windows")]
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
                if (VerifySetupPassword(entered)) { ok = true; break; }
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
            string shortcutPath = Path.Combine(desktop, "Cashier Gold.lnk");
            Type? shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType == null) throw new InvalidOperationException("WScript.Shell COM component is unavailable.");
            object? shell = Activator.CreateInstance(shellType);
            if (shell == null) throw new InvalidOperationException("Failed to initialize WScript.Shell.");
            object? lnk = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { shortcutPath });
            if (lnk == null) throw new InvalidOperationException("Failed to create desktop shortcut object.");
            Type lnkType = lnk.GetType();
            lnkType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, lnk, new object[] { exe });
            lnkType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, lnk, new object[] { installDir });
            lnkType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, lnk, new object[] { Path.Combine(installDir, "cashier-gold.ico") + ",0" });
            lnkType.InvokeMember("Save", BindingFlags.InvokeMethod, null, lnk, null);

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
