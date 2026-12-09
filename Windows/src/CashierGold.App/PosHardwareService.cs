using System.Printing;
using System.Runtime.InteropServices;
using System.Text;

namespace CashierGold.App;

public static class PosHardwareService
{
    // Standard ESC/POS cash drawer kick commands (Pin 2 + Pin 5)
    private static readonly byte[] CashDrawerKickBytes =
    {
        0x1B, 0x70, 0x00, 0x19, 0xFA,
        0x1B, 0x70, 0x01, 0x19, 0xFA
    };

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct DOCINFO
    {
        [MarshalAs(UnmanagedType.LPWStr)]
        public string pDocName;
        [MarshalAs(UnmanagedType.LPWStr)]
        public string? pOutputFile;
        [MarshalAs(UnmanagedType.LPWStr)]
        public string pDataType;
    }

    [DllImport("winspool.Drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern bool OpenPrinter(string szPrinter, out IntPtr hPrinter, IntPtr pd);

    [DllImport("winspool.Drv", EntryPoint = "ClosePrinter", SetLastError = true, ExactSpelling = true)]
    private static extern bool ClosePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern bool StartDocPrinter(IntPtr hPrinter, int level, [In] ref DOCINFO di);

    [DllImport("winspool.Drv", EntryPoint = "EndDocPrinter", SetLastError = true, ExactSpelling = true)]
    private static extern bool EndDocPrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "StartPagePrinter", SetLastError = true, ExactSpelling = true)]
    private static extern bool StartPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "EndPagePrinter", SetLastError = true, ExactSpelling = true)]
    private static extern bool EndPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "WritePrinter", SetLastError = true, ExactSpelling = true)]
    private static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, int dwCount, out int dwWritten);

    [DllImport("winspool.Drv", EntryPoint = "GetDefaultPrinterW", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern bool GetDefaultPrinter(StringBuilder pszBuffer, ref int pcchBuffer);

    public static List<string> GetInstalledPrinters()
    {
        var names = new List<string>();
        try
        {
            using var server = new LocalPrintServer();
            foreach (var queue in server.GetPrintQueues(new[] { EnumeratedPrintQueueTypes.Local, EnumeratedPrintQueueTypes.Connections }))
            {
                if (!string.IsNullOrWhiteSpace(queue.FullName))
                    names.Add(queue.FullName);
            }
        }
        catch { }
        return names.Distinct(StringComparer.OrdinalIgnoreCase).OrderBy(x => x).ToList();
    }

    public static string? GetDefaultPrinterName()
    {
        try
        {
            int size = 0;
            GetDefaultPrinter(new StringBuilder(0), ref size);
            if (size > 0)
            {
                var sb = new StringBuilder(size);
                if (GetDefaultPrinter(sb, ref size) && !string.IsNullOrWhiteSpace(sb.ToString()))
                    return sb.ToString();
            }
        }
        catch { }

        try
        {
            using var server = new LocalPrintServer();
            return server.DefaultPrintQueue?.FullName;
        }
        catch { }

        return null;
    }

    private static bool IsVirtualPrinterName(string? name)
    {
        if (string.IsNullOrWhiteSpace(name)) return true;
        return name.Contains("Microsoft Print to PDF", StringComparison.OrdinalIgnoreCase)
            || name.Contains("Microsoft XPS", StringComparison.OrdinalIgnoreCase)
            || name.Contains("OneNote", StringComparison.OrdinalIgnoreCase)
            || name.Contains("Fax", StringComparison.OrdinalIgnoreCase);
    }

    public static PrintQueue? ResolvePrintQueue(string? preferredName)
    {
        try
        {
            var server = new LocalPrintServer();
            var queues = server.GetPrintQueues(new[] { EnumeratedPrintQueueTypes.Local, EnumeratedPrintQueueTypes.Connections }).ToList();
            if (!string.IsNullOrWhiteSpace(preferredName))
            {
                var target = preferredName.Trim();
                foreach (var queue in queues)
                {
                    if (string.Equals(queue.FullName, target, StringComparison.OrdinalIgnoreCase) ||
                        string.Equals(queue.Name, target, StringComparison.OrdinalIgnoreCase))
                        return queue;
                }
            }

            try
            {
                if (server.DefaultPrintQueue != null && !IsVirtualPrinterName(server.DefaultPrintQueue.FullName))
                    return server.DefaultPrintQueue;
            }
            catch { }

            var physical = queues.FirstOrDefault(q => !IsVirtualPrinterName(q.FullName));
            if (physical != null) return physical;

            return server.DefaultPrintQueue ?? queues.FirstOrDefault();
        }
        catch
        {
            return null;
        }
    }

    public static bool OpenCashDrawer(string? preferredPrinterName = null)
    {
        var printerName = !string.IsNullOrWhiteSpace(preferredPrinterName)
            ? preferredPrinterName.Trim()
            : (ResolvePrintQueue(null)?.FullName ?? GetDefaultPrinterName());

        if (string.IsNullOrWhiteSpace(printerName) || IsVirtualPrinterName(printerName))
            return false;

        return SendRawBytesToPrinter(printerName, CashDrawerKickBytes, "CashierGold CashDrawer Kick");
    }

    public static bool SendRawBytesToPrinter(string printerName, byte[] bytes, string documentName = "CashierGold Raw Job")
    {
        IntPtr pUnmanagedBytes = IntPtr.Zero;
        IntPtr hPrinter = IntPtr.Zero;
        try
        {
            if (!OpenPrinter(printerName, out hPrinter, IntPtr.Zero))
                return false;

            var di = new DOCINFO
            {
                pDocName = documentName,
                pDataType = "RAW"
            };

            if (!StartDocPrinter(hPrinter, 1, ref di))
                return false;

            try
            {
                if (!StartPagePrinter(hPrinter))
                    return false;

                try
                {
                    pUnmanagedBytes = Marshal.AllocCoTaskMem(bytes.Length);
                    Marshal.Copy(bytes, 0, pUnmanagedBytes, bytes.Length);
                    return WritePrinter(hPrinter, pUnmanagedBytes, bytes.Length, out var written) && written == bytes.Length;
                }
                finally
                {
                    EndPagePrinter(hPrinter);
                }
            }
            finally
            {
                EndDocPrinter(hPrinter);
            }
        }
        catch
        {
            return false;
        }
        finally
        {
            if (pUnmanagedBytes != IntPtr.Zero) Marshal.FreeCoTaskMem(pUnmanagedBytes);
            if (hPrinter != IntPtr.Zero) ClosePrinter(hPrinter);
        }
    }
}
