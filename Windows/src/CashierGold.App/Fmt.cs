using System.Globalization;

namespace CashierGold.App;

/// <summary>تنسيق موحّد للأرقام: بدون أصفار زائدة. الوزن فقط يحمل وحدة كجم.</summary>
public static class Fmt
{
    static readonly CultureInfo Inv = CultureInfo.InvariantCulture;
    public static string Num(decimal v) => v.ToString("#,##0.##", Inv);
    public static string Qty(decimal v) => v.ToString("#,##0.###", Inv);
    public static string Unit => LanguageManager.IsArabic ? "كجم" : "kg";
    public static string Qty(decimal v, bool weighed) => weighed ? Qty(v) + " " + Unit : Qty(v);

    public static string Time12(DateTime dt, bool includeSeconds = false)
    {
        bool ar = LanguageManager.IsArabic;
        string period = dt.Hour >= 12 ? (ar ? "مساءً" : "PM") : (ar ? "صباحًا" : "AM");
        string fmt = includeSeconds ? "hh:mm:ss" : "hh:mm";
        return dt.ToString(fmt, Inv) + " " + period;
    }

    public static string DateTime12(DateTime dt) =>
        dt.ToString("yyyy-MM-dd", Inv) + " " + Time12(dt);

    public static string DateTime12(DateTime? dt) =>
        dt.HasValue ? DateTime12(dt.Value) : (LanguageManager.IsArabic ? "مفتوح" : "Open");
}
