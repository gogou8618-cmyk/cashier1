using System.Linq;
using System.Text;
using System.Text.Json;

namespace CashierGold.Infrastructure;

/// <summary>
/// كود ربط واحد يجمع كل بيانات الاتصال اللازمة لجهاز فرع (رابط الخادم + كود الشركة + مفتاح الفرع + كود الفرع واسمه)
/// في نص واحد يُنسخ من جهاز صاحب الشركة ويُلصق في جهاز الفرع، بدل نسخ أربع خانات منفصلة يدويًا.
/// </summary>
public static class BranchPairing
{
    public sealed class Data
    {
        public string Url { get; set; } = "";
        public string Company { get; set; } = "";
        public string Key { get; set; } = "";
        public string Branch { get; set; } = "";
        public string Name { get; set; } = "";
    }

    const string Prefix = "CGPAIR1:";

    public static string Encode(string url, string company, string key, string branch, string name)
    {
        var d = new Data { Url = (url ?? "").Trim(), Company = (company ?? "").Trim(), Key = (key ?? "").Trim(), Branch = (branch ?? "").Trim(), Name = (name ?? "").Trim() };
        var json = JsonSerializer.Serialize(d);
        return Prefix + Convert.ToBase64String(Encoding.UTF8.GetBytes(json));
    }

    /// <summary>يفك كود الربط حتى لو المستخدم نسخ معاه مسافات/أسطر زيادة أو نص قبله.</summary>
    public static bool TryDecode(string? input, out Data data)
    {
        data = new Data();
        try
        {
            var s = input ?? "";
            var idx = s.IndexOf(Prefix, StringComparison.Ordinal);
            if (idx < 0) return false;
            s = s[(idx + Prefix.Length)..];
            s = new string(s.Where(c => !char.IsWhiteSpace(c)).ToArray());
            // تعويض علامات = المفقودة لو اتقصت أثناء النسخ من بعض التطبيقات
            var pad = s.Length % 4; if (pad != 0) s += new string('=', 4 - pad);
            var json = Encoding.UTF8.GetString(Convert.FromBase64String(s));
            var d = JsonSerializer.Deserialize<Data>(json);
            if (d is null || string.IsNullOrWhiteSpace(d.Url) || string.IsNullOrWhiteSpace(d.Key) || string.IsNullOrWhiteSpace(d.Branch)) return false;
            data = d;
            return true;
        }
        catch { return false; }
    }
}
