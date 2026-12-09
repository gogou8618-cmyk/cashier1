using System.Windows;
using System.Windows.Controls;
using System.Windows.Markup;
using System.Windows.Media;

namespace CashierGold.App;

/// <summary>Hand-drawn colour icons (vector). WPF cannot render colour emoji, so every icon is drawn here.</summary>
public static class Icons
{
    sealed record Part(string Data, string C1, string? C2 = null, string? Stroke = null, double Th = 0);
    static Part F(string d, string c1, string? c2 = null) => new(d, c1, c2);
    static Part S(string d, string stroke, double th = 2) => new(d, "", null, stroke, th);
    static readonly Dictionary<string, ImageSource> cache = new();

    static readonly Dictionary<string, Part[]> defs = new(StringComparer.OrdinalIgnoreCase)
    {
        ["home"] = new[] { F("M12,2.5 L1.8,11.8 H5 V21 H19 V11.8 H22.2 Z", "#FFC93C", "#F08A00"), F("M9.5,21 V14.5 H14.5 V21 Z", "#7A4300"), F("M17,4 H19.5 V8 L17,5.8 Z", "#E5484D") },
        ["cart"] = new[] { S("M1.8,3.5 H5 L7.8,15.5 H19", "#9AA9BD", 2), F("M6,6.5 H21.5 L19.3,14 H7.9 Z", "#2EDC8C", "#0EA968"), F("M8.3,20 A1.9,1.9 0 1 0 12.1,20 A1.9,1.9 0 1 0 8.3,20 Z", "#FFB020"), F("M15.3,20 A1.9,1.9 0 1 0 19.1,20 A1.9,1.9 0 1 0 15.3,20 Z", "#FFB020") },
        ["returns"] = new[] { F("M12,4 A8,8 0 1 1 4.4,9.5 L7.2,10.4 A5,5 0 1 0 12,7 V10 L6.5,5.2 L12,0.5 Z", "#FF8A3D", "#E5484D") },
        ["stock"] = new[] { F("M12,2.5 L21,7 L12,11.5 L3,7 Z", "#FFD27A", "#F5A524"), F("M3,7 L12,11.5 V21.5 L3,17 Z", "#D98A1F", "#B86A0A"), F("M21,7 L12,11.5 V21.5 L21,17 Z", "#F5A524", "#D98A1F") },
        ["purchases"] = new[] { F("M5,2.5 H19 A1.5,1.5 0 0 1 20.5,4 V21 L17.5,19 L14.5,21 L12,19 L9.5,21 L6.5,19 L3.5,21 V4 A1.5,1.5 0 0 1 5,2.5 Z", "#5CC8FF", "#1D7FE0"), S("M7.5,8 H16.5 M7.5,12 H16.5 M7.5,16 H13", "#FFFFFF", 1.7) },
        ["transfers"] = new[] { F("M3,7 H15 V3.5 L21.5,9 L15,14.5 V11 H3 Z", "#4DA3FF", "#2563EB"), F("M21,17 H9 V13.5 L2.5,19 L9,24.5 V21 H21 Z", "#FFB020", "#F08A00") },
        ["bag"] = new[] { F("M4,8 H20 L21,21.5 H3 Z", "#FF6FAE", "#D6336C"), S("M8,10 V6.5 A4,4 0 0 1 16,6.5 V10", "#FFE3EF", 2) },
        ["card"] = new[] { F("M3.5,5 H20.5 A1.8,1.8 0 0 1 22.3,6.8 V17.2 A1.8,1.8 0 0 1 20.5,19 H3.5 A1.8,1.8 0 0 1 1.7,17.2 V6.8 A1.8,1.8 0 0 1 3.5,5 Z", "#5B8CFF", "#6A3DE8"), F("M1.7,8.5 H22.3 V11.5 H1.7 Z", "#1B1F3B"), F("M4.5,14.5 H10 V16.5 H4.5 Z", "#FFD27A") },
        ["cash"] = new[] { F("M2.5,6 H21.5 V18 H2.5 Z", "#34D399", "#059669"), F("M12,8 A4,4 0 1 0 12,16 A4,4 0 1 0 12,8 Z", "#FFE08A", "#F5A524"), F("M5,9 A1,1 0 1 0 5,11 A1,1 0 1 0 5,9 Z M19,13 A1,1 0 1 0 19,15 A1,1 0 1 0 19,13 Z", "#D1FAE5") },
        ["chart"] = new[] { F("M3,13 H7 V21 H3 Z", "#4DA3FF", "#2563EB"), F("M9.5,7 H13.5 V21 H9.5 Z", "#34D399", "#059669"), F("M16,3 H20 V21 H16 Z", "#FFB020", "#F08A00") },
        ["report"] = new[] { F("M5,2.5 H14.5 L19.5,7.5 V21 A1.5,1.5 0 0 1 18,22.5 H5 A1.5,1.5 0 0 1 3.5,21 V4 A1.5,1.5 0 0 1 5,2.5 Z", "#C084FC", "#7C3AED"), F("M14.5,2.5 V7.5 H19.5 Z", "#E9D5FF"), S("M7,12 H16 M7,15.5 H16 M7,19 H12", "#FFFFFF", 1.6) },
        ["store"] = new[] { F("M2.5,9 L4.5,3 H19.5 L21.5,9 Z", "#FF8A3D", "#E5484D"), F("M4,9 H20 V21 H4 Z", "#FFE3C2", "#FFC27A"), F("M9.5,21 V14 H14.5 V21 Z", "#7A4300"), F("M2.5,9 A2.9,2.9 0 0 0 8.3,9 A2.9,2.9 0 0 0 14.1,9 A2.9,2.9 0 0 0 20,9 H21.5 Z", "#FFFFFF") },
        ["users"] = new[] { F("M9,3.5 A3.6,3.6 0 1 0 9,10.7 A3.6,3.6 0 1 0 9,3.5 Z", "#4DA3FF", "#2563EB"), F("M2,21 A7,7 0 0 1 16,21 Z", "#4DA3FF", "#2563EB"), F("M17,5.5 A3,3 0 1 0 17,11.5 A3,3 0 1 0 17,5.5 Z", "#FFB020"), F("M15.5,14.2 A6,6 0 0 1 22.5,21 H17.5 A8,8 0 0 0 15.5,14.2 Z", "#FFB020", "#F08A00") },
        ["user"] = new[] { F("M12,3 A4.5,4.5 0 1 0 12,12 A4.5,4.5 0 1 0 12,3 Z", "#FFD27A", "#F5A524"), F("M3.5,22 A8.5,8.5 0 0 1 20.5,22 Z", "#4DA3FF", "#2563EB") },
        ["gear"] = new[] { F("M12,1.8 L14.2,4.6 L17.7,3.8 L18.3,7.4 L21.7,8.8 L20.2,12 L21.7,15.2 L18.3,16.6 L17.7,20.2 L14.2,19.4 L12,22.2 L9.8,19.4 L6.3,20.2 L5.7,16.6 L2.3,15.2 L3.8,12 L2.3,8.8 L5.7,7.4 L6.3,3.8 L9.8,4.6 Z", "#B8C4D6", "#6B7C93"), F("M12,8.2 A3.8,3.8 0 1 0 12,15.8 A3.8,3.8 0 1 0 12,8.2 Z", "#1E3247") },
        ["cloud"] = new[] { F("M6.5,19 A4.5,4.5 0 0 1 6,10.1 A6.5,6.5 0 0 1 18.4,8.9 A5,5 0 0 1 18,19 Z", "#7DD3FC", "#2B8CF0") },
        ["logout"] = new[] { F("M3,3 H12 V6 H6 V18 H12 V21 H3 Z", "#8895A8", "#5C6B80"), F("M10,10 H17 V6.5 L23,12 L17,17.5 V14 H10 Z", "#FF6B6B", "#E5484D") },
        ["crown"] = new[] { F("M2.5,18.5 L1.5,6.5 L7,11 L12,3 L17,11 L22.5,6.5 L21.5,18.5 Z", "#FFD84D", "#F59E0B"), F("M2.5,20 H21.5 V22 H2.5 Z", "#D98A1F"), F("M12,9 A1.5,1.5 0 1 0 12,12 A1.5,1.5 0 1 0 12,9 Z", "#E5484D") },
        ["play"] = new[] { F("M12,1.5 A10.5,10.5 0 1 0 12,22.5 A10.5,10.5 0 1 0 12,1.5 Z", "#34D399", "#059669"), F("M9.5,7 L17,12 L9.5,17 Z", "#FFFFFF") },
        ["stop"] = new[] { F("M12,1.5 A10.5,10.5 0 1 0 12,22.5 A10.5,10.5 0 1 0 12,1.5 Z", "#FF6B6B", "#D6283A"), F("M8,8 H16 V16 H8 Z", "#FFFFFF") },
        ["print"] = new[] { F("M6.5,2.5 H17.5 V8 H6.5 Z", "#E2E8F0", "#B8C4D6"), F("M2.5,8 H21.5 A1.5,1.5 0 0 1 23,9.5 V16.5 H18 V13 H6 V16.5 H1 V9.5 A1.5,1.5 0 0 1 2.5,8 Z", "#64748B", "#334155"), F("M6.5,14.5 H17.5 V21.5 H6.5 Z", "#FFFFFF"), S("M8.5,17 H15.5 M8.5,19.5 H13", "#94A3B8", 1.2), F("M19,10 A1,1 0 1 0 19,12 A1,1 0 1 0 19,10 Z", "#34D399") },
        ["edit"] = new[] { F("M3,21 L4,15.5 L16.5,3 L21,7.5 L8.5,20 Z", "#FFC93C", "#F08A00"), F("M16.5,3 L18.5,1 A1.6,1.6 0 0 1 20.8,1 L23,3.2 A1.6,1.6 0 0 1 23,5.5 L21,7.5 Z", "#FF6B8A"), F("M3,21 L4,15.5 L8.5,20 Z", "#FFE3B0") },
        ["trash"] = new[] { F("M4.5,6.5 H19.5 L18.3,21 A1.5,1.5 0 0 1 16.8,22.5 H7.2 A1.5,1.5 0 0 1 5.7,21 Z", "#FF7A85", "#D6283A"), F("M3,4 H21 V6.5 H3 Z", "#94A3B8"), F("M9,2 H15 V4 H9 Z", "#64748B"), S("M9.5,10 V19 M14.5,10 V19", "#FFFFFF", 1.6) },
        ["eye"] = new[] { F("M1.5,12 Q12,0.5 22.5,12 Q12,23.5 1.5,12 Z", "#E2E8F0", "#94A3B8"), F("M12,6.5 A5.5,5.5 0 1 0 12,17.5 A5.5,5.5 0 1 0 12,6.5 Z", "#4DA3FF", "#2563EB"), F("M12,10 A2,2 0 1 0 12,14 A2,2 0 1 0 12,10 Z", "#0B1A2A") },
        ["check"] = new[] { F("M12,1.5 A10.5,10.5 0 1 0 12,22.5 A10.5,10.5 0 1 0 12,1.5 Z", "#34D399", "#059669"), S("M6.5,12.5 L10.5,16.5 L17.5,8.5", "#FFFFFF", 2.6) },
        ["cross"] = new[] { F("M12,1.5 A10.5,10.5 0 1 0 12,22.5 A10.5,10.5 0 1 0 12,1.5 Z", "#FF6B6B", "#D6283A"), S("M8,8 L16,16 M16,8 L8,16", "#FFFFFF", 2.6) },
        ["warn"] = new[] { F("M12,2 L23,21.5 H1 Z", "#FFC93C", "#F08A00"), S("M12,9 V14.5", "#3B2300", 2.4), F("M12,16.7 A1.3,1.3 0 1 0 12,19.3 A1.3,1.3 0 1 0 12,16.7 Z", "#3B2300") },
        ["info"] = new[] { F("M12,1.5 A10.5,10.5 0 1 0 12,22.5 A10.5,10.5 0 1 0 12,1.5 Z", "#4DA3FF", "#2563EB"), S("M12,10.5 V17", "#FFFFFF", 2.6), F("M12,6 A1.5,1.5 0 1 0 12,9 A1.5,1.5 0 1 0 12,6 Z", "#FFFFFF") },
        ["question"] = new[] { F("M12,1.5 A10.5,10.5 0 1 0 12,22.5 A10.5,10.5 0 1 0 12,1.5 Z", "#FFC93C", "#F08A00"), S("M8.5,9 A3.6,3.6 0 1 1 12.8,12.4 Q12,13 12,14.5", "#3B2300", 2.3), F("M12,16.5 A1.4,1.4 0 1 0 12,19.3 A1.4,1.4 0 1 0 12,16.5 Z", "#3B2300") },
        ["clock"] = new[] { F("M12,1.5 A10.5,10.5 0 1 0 12,22.5 A10.5,10.5 0 1 0 12,1.5 Z", "#A78BFA", "#6D28D9"), F("M12,4.5 A7.5,7.5 0 1 0 12,19.5 A7.5,7.5 0 1 0 12,4.5 Z", "#F5F3FF"), S("M12,7.5 V12 L15.5,14", "#6D28D9", 2) },
        ["bolt"] = new[] { F("M13.5,1.5 L4,13.5 H11 L9.5,22.5 L20,9.5 H13 Z", "#FFD84D", "#F59E0B") },
        ["plus"] = new[] { F("M12,1.5 A10.5,10.5 0 1 0 12,22.5 A10.5,10.5 0 1 0 12,1.5 Z", "#34D399", "#059669"), S("M12,6.5 V17.5 M6.5,12 H17.5", "#FFFFFF", 2.6) },
        ["search"] = new[] { F("M10,2.5 A7.5,7.5 0 1 0 10,17.5 A7.5,7.5 0 1 0 10,2.5 Z M10,5 A5,5 0 1 1 10,15 A5,5 0 1 1 10,5 Z", "#4DA3FF", "#2563EB"), S("M15.5,15.5 L21.5,21.5", "#F5A524", 3) },
        ["lock"] = new[] { S("M7.5,10.5 V7 A4.5,4.5 0 0 1 16.5,7 V10.5", "#9AA9BD", 2.4), F("M4.5,10.5 H19.5 A1.5,1.5 0 0 1 21,12 V20.5 A1.5,1.5 0 0 1 19.5,22 H4.5 A1.5,1.5 0 0 1 3,20.5 V12 A1.5,1.5 0 0 1 4.5,10.5 Z", "#FFC93C", "#F08A00"), F("M12,14 A1.8,1.8 0 1 0 12,17.6 A1.8,1.8 0 1 0 12,14 Z", "#3B2300") },
        ["refresh"] = new[] { F("M12,3 A9,9 0 0 1 20.6,9.5 L23,8.5 L21.5,15 L15.5,12.5 L18,11.5 A6,6 0 0 0 12,6 Z", "#4DA3FF", "#2563EB"), F("M12,21 A9,9 0 0 1 3.4,14.5 L1,15.5 L2.5,9 L8.5,11.5 L6,12.5 A6,6 0 0 0 12,18 Z", "#34D399", "#059669") },
        ["wifi"] = new[] { S("M2,9 Q12,0 22,9", "#34D399", 2.4), S("M5.5,13 Q12,7 18.5,13", "#34D399", 2.4), S("M9,16.8 Q12,14 15,16.8", "#34D399", 2.4), F("M12,18.5 A1.7,1.7 0 1 0 12,21.9 A1.7,1.7 0 1 0 12,18.5 Z", "#34D399") },
        ["upload"] = new[] { F("M12,2 L20,11 H15 V17 H9 V11 H4 Z", "#4DA3FF", "#2563EB"), F("M3,19 H21 V22 H3 Z", "#94A3B8") },
        ["db"] = new[] { F("M4,5 A8,3 0 0 1 20,5 V8 A8,3 0 0 1 4,8 Z", "#FFD27A", "#F5A524"), F("M4,9 A8,3 0 0 0 20,9 V13 A8,3 0 0 1 4,13 Z", "#F5A524", "#D98A1F"), F("M4,14 A8,3 0 0 0 20,14 V18 A8,3 0 0 1 4,18 Z", "#D98A1F", "#B86A0A") },
        ["shield"] = new[] { F("M12,1.8 L21,5 V11.5 C21,17 17,20.8 12,22.5 C7,20.8 3,17 3,11.5 V5 Z", "#34D399", "#059669"), S("M7.5,12 L11,15.5 L17,8.5", "#FFFFFF", 2.3) },
        ["tag"] = new[] { F("M2.5,12 L12,2.5 H21 V11.5 L11.5,21 Z", "#FF8A3D", "#E5484D"), F("M16.5,6 A1.7,1.7 0 1 0 16.5,9.4 A1.7,1.7 0 1 0 16.5,6 Z", "#FFFFFF") },
        ["up"] = new[] { F("M12,3 L21,14 H15 V21 H9 V14 H3 Z", "#34D399", "#059669") },
        ["down"] = new[] { F("M12,21 L21,10 H15 V3 H9 V10 H3 Z", "#FF6B6B", "#D6283A") },
        ["dot"] = new[] { F("M12,4 A8,8 0 1 0 12,20 A8,8 0 1 0 12,4 Z", "#34D399", "#059669") },
        ["menu"] = new[] { F("M3,5 H21 V8 H3 Z", "#FFC93C", "#F08A00"), F("M3,10.5 H21 V13.5 H3 Z", "#4DA3FF", "#2563EB"), F("M3,16 H21 V19 H3 Z", "#34D399", "#059669") },
        ["globe"] = new[] { F("M12,1.5 A10.5,10.5 0 1 0 12,22.5 A10.5,10.5 0 1 0 12,1.5 Z", "#4DA3FF", "#1D4ED8"), F("M6,5 Q9,4 10,7 Q8,9 9,11 Q6,12 5,9 Z M13,12 Q17,11 18,14 Q16,19 13,19 Q12,16 13,12 Z", "#34D399"), S("M12,1.5 Q6,12 12,22.5 M12,1.5 Q18,12 12,22.5 M2,12 H22", "#FFFFFF", 0.9) },
        ["moon"] = new[] { F("M20.5,14.5 A9,9 0 1 1 9.5,3.5 A7.2,7.2 0 0 0 20.5,14.5 Z", "#FFE08A", "#F5A524"), F("M17,3 L17.8,5 L19.8,5.8 L17.8,6.6 L17,8.6 L16.2,6.6 L14.2,5.8 L16.2,5 Z", "#FFFFFF") },
        ["sun"] = new[] { F("M12,6.5 A5.5,5.5 0 1 0 12,17.5 A5.5,5.5 0 1 0 12,6.5 Z", "#FFD84D", "#F59E0B"), S("M12,1.5 V4 M12,20 V22.5 M1.5,12 H4 M20,12 H22.5 M4.6,4.6 L6.4,6.4 M17.6,17.6 L19.4,19.4 M4.6,19.4 L6.4,17.6 M17.6,6.4 L19.4,4.6", "#F59E0B", 2) },
        // Distinct icons for Expenses Log, Shift Report, Dashboard & Reports (no duplicates)
        ["expenses_log"] = new[] { F("M4,3.5 H16.5 L20.5,7.5 V20.5 A1.5,1.5 0 0 1 19,22 H4 A1.5,1.5 0 0 1 2.5,20.5 V5 A1.5,1.5 0 0 1 4,3.5 Z", "#FB7185", "#E11D48"), F("M16.5,3.5 V7.5 H20.5 Z", "#FECDD3"), S("M6.5,11 H14.5 M6.5,14.5 H12 M6.5,18 H10", "#FFFFFF", 1.7), F("M16,13.5 A3.5,3.5 0 1 0 16,20.5 A3.5,3.5 0 1 0 16,13.5 Z", "#FFD84D", "#F59E0B") },
        ["pay_cash"] = new[] { F("M2,6.5 H22 V17.5 H2 Z", "#34D399", "#059669"), F("M12,9 A3,3 0 1 0 12,15 A3,3 0 1 0 12,9 Z", "#FEF08A"), S("M4.5,9.5 H6.5 M17.5,14.5 H19.5", "#D1FAE5", 1.6) },
        ["pay_card"] = new[] { F("M2.5,5.5 H21.5 A1.5,1.5 0 0 1 23,7 V17 A1.5,1.5 0 0 1 21.5,18.5 H2.5 A1.5,1.5 0 0 1 1,17 V7 A1.5,1.5 0 0 1 2.5,5.5 Z", "#38BDF8", "#0284C7"), F("M1,9 H23 V12 H1 Z", "#0F172A"), F("M4.5,14.2 H9.5 V16 H4.5 Z", "#FDE047") },
        ["trader_bill"] = new[] { F("M4,2.5 H20 V21.5 L17,19.5 L14,21.5 L12,19.5 L10,21.5 L7,19.5 L4,21.5 Z", "#A78BFA", "#6D28D9"), S("M7.5,8 H16.5 M7.5,12 H14.5", "#FFFFFF", 1.8), F("M14.5,14 A2.5,2.5 0 1 0 14.5,19 A2.5,2.5 0 1 0 14.5,14 Z", "#FBBF24") },
        ["shop_cost"] = new[] { F("M3,9 H21 L19.2,20.5 H4.8 Z", "#F472B6", "#DB2777"), S("M7.5,9 L10.5,4 M16.5,9 L13.5,4", "#FCE7F3", 2), F("M12,12 A2.5,2.5 0 1 0 12,17 A2.5,2.5 0 1 0 12,12 Z", "#FEF08A") },
        ["shift_net"] = new[] { F("M3.5,4.5 H20.5 A1.5,1.5 0 0 1 22,6 V18 A1.5,1.5 0 0 1 20.5,19.5 H3.5 A1.5,1.5 0 0 1 2,18 V6 A1.5,1.5 0 0 1 3.5,4.5 Z", "#FBBF24", "#D97706"), F("M12,8 A4,4 0 1 0 12,16 A4,4 0 1 0 12,8 Z", "#FEF3C7"), F("M12,10.2 A1.8,1.8 0 1 0 12,13.8 A1.8,1.8 0 1 0 12,10.2 Z", "#B45309") },
        ["kpi_sales"] = new[] { F("M12,2.5 A9.5,9.5 0 1 0 12,21.5 A9.5,9.5 0 1 0 12,2.5 Z", "#60A5FA", "#1D4ED8"), F("M7.5,14 L11,10.5 L13.5,13 L17.5,8.5 L18.5,10 L13.5,15 L11,12.5 L8.5,15.5 Z", "#FFFFFF") },
        ["kpi_pur"] = new[] { F("M2.5,6.5 H14.5 V17 H2.5 Z", "#34D399", "#059669"), F("M14.5,9.5 H19.5 L22,12.5 V17 H14.5 Z", "#6EE7B7", "#10B981"), F("M5,17 A2.2,2.2 0 1 0 9.4,17 A2.2,2.2 0 1 0 5,17 Z M15.6,17 A2.2,2.2 0 1 0 20,17 A2.2,2.2 0 1 0 15.6,17 Z", "#FBBF24") },
        ["kpi_exp"] = new[] { F("M3,6 H19 A2,2 0 0 1 21,8 V18 A2,2 0 0 1 19,20 H3 Z", "#FB923C", "#EA580C"), F("M15,10.5 H22 V15.5 H15 A2.5,2.5 0 0 1 15,10.5 Z", "#FDE047") },
        ["kpi_net"] = new[] { F("M12,2 L21.5,9 L12,22 L2.5,9 Z", "#C084FC", "#7C3AED"), F("M7,9 L12,4.5 L17,9 L12,17 Z", "#EDE9FE") },
        ["shift_timer"] = new[] { F("M6,2.5 H18 V5.5 L14,11.5 L18,17.5 V21.5 H6 V17.5 L10,11.5 L6,5.5 Z", "#A78BFA", "#5B21B6"), F("M8,18.5 L12,14 L16,18.5 Z", "#FBBF24") },
        ["branch_hub"] = new[] { F("M12,2.5 A3,3 0 1 0 12,8.5 A3,3 0 1 0 12,2.5 Z", "#38BDF8", "#0284C7"), F("M3,15.5 A3,3 0 1 0 9,15.5 A3,3 0 1 0 3,15.5 Z M15,15.5 A3,3 0 1 0 21,15.5 A3,3 0 1 0 15,15.5 Z", "#34D399", "#059669"), S("M10.5,7.8 L6.8,13.5 M13.5,7.8 L17.2,13.5 M9,15.5 H15", "#E2E8F0", 1.7) },
        ["bell_warn"] = new[] { F("M12,2.5 A5.5,5.5 0 0 0 6.5,8 V13.5 L4,17 H20 L17.5,13.5 V8 A5.5,5.5 0 0 0 12,2.5 Z", "#FB7185", "#E11D48"), F("M10,18 A2,2 0 0 0 14,18 Z", "#FBBF24") },
        ["analytics_wave"] = new[] { F("M2.5,19 L7.5,12 L12,15 L17.5,6.5 L21.5,10 V19.5 H2.5 Z", "#38BDF8", "#2563EB"), S("M2.5,16 L7.5,10.5 L12,13.5 L17.5,5.5 L21.5,9", "#FDE047", 2.1) },
        ["trophy"] = new[] { F("M6,3.5 H18 V10 A6,6 0 0 1 6,10 Z", "#FBBF24", "#D97706"), S("M6,5.5 H3.2 Q2.5,9 6,10.5 M18,5.5 H20.8 Q21.5,9 18,10.5", "#F59E0B", 2), F("M10,15.5 H14 V19 H10 Z M7,19 H17 V21.5 H7 Z", "#D97706") },
        ["receipt_list"] = new[] { F("M5,2 H19 V22 L16.5,20 L14,22 L12,20 L10,22 L7.5,20 L5,22 Z", "#2DD4BF", "#0D9488"), S("M8,7 H16 M8,11 H16 M8,15 H13", "#FFFFFF", 1.8) },
        ["btn_sale"] = new[] { F("M3,4 H21 V15.5 H3 Z", "#38BDF8", "#0284C7"), F("M6,16.5 H18 V20.5 H6 Z", "#BAE6FD", "#7DD3FC"), S("M12,7 V12.5 M9.2,9.7 H14.8", "#FFFFFF", 2.2) },
        ["btn_pur"] = new[] { F("M3,7 H21 V20 H3 Z", "#10B981", "#047857"), F("M6,3 H18 V7 H6 Z", "#A7F3D0"), S("M7.5,11.5 V16 M10.5,11.5 V16 M13.5,11.5 V16 M16.5,11.5 V16", "#FFFFFF", 1.8) },
        ["btn_exp"] = new[] { F("M12,2 L19,10 H14.5 V16 H9.5 V10 H5 Z", "#FB7185", "#E11D48"), F("M4,17.5 H20 A2,2 0 0 1 20,21.5 H4 A2,2 0 0 1 4,17.5 Z", "#FBBF24", "#D97706") },
        ["btn_rep"] = new[] { F("M12,2.5 A9.5,9.5 0 1 0 21.5,12 H12 Z", "#A855F7", "#6D28D9"), F("M13.8,1.8 A9.5,9.5 0 0 1 22.2,10.2 H13.8 Z", "#FBBF24", "#F59E0B") },
        ["qa_sale"] = new[] { F("M4,3.5 H20 V19.5 H4 Z", "#60A5FA", "#2563EB"), S("M8,8.5 H16 M8,12 H13", "#FFFFFF", 1.8), F("M15.5,13.5 L19,17 L15.5,20.5 V18 H11.5 V16 H15.5 Z", "#34D399") },
        ["qa_pur"] = new[] { F("M3,8.5 L12,3.5 L21,8.5 V18.5 L12,22 L3,18.5 Z", "#34D399", "#059669"), S("M12,10.5 V17.5 M8.5,14 H15.5", "#FFFFFF", 2.2) },
        ["qa_prod"] = new[] { F("M3,12 L12,3 H20.5 V11.5 L11.5,20.5 Z", "#F472B6", "#DB2777"), S("M14.5,6.5 V10.5 M12.5,8.5 H16.5", "#FFFFFF", 2) },
        ["qa_rep"] = new[] { F("M2.5,16.5 A9.5,9.5 0 0 1 21.5,16.5 Z", "#C084FC", "#7C3AED"), S("M12,16.5 L16.5,10", "#FDE047", 2.4), F("M12,14.8 A1.7,1.7 0 1 0 12,18.2 A1.7,1.7 0 1 0 12,14.8 Z", "#FFFFFF") },
        ["act_feed"] = new[] { F("M2.5,4 H21.5 A1.5,1.5 0 0 1 23,5.5 V18.5 A1.5,1.5 0 0 1 21.5,20 H2.5 A1.5,1.5 0 0 1 1,18.5 V5.5 A1.5,1.5 0 0 1 2.5,4 Z", "#14B8A6", "#0F766E"), S("M3.5,13 H7 L9.5,8 L13,16.5 L15.5,11 H20.5", "#FFFFFF", 2.1) },
        ["inv_donut"] = new[] { F("M3,4 H21 V8 H3 Z", "#34D399", "#059669"), F("M3,10 H21 V14 H3 Z", "#FBBF24", "#D97706"), F("M3,16 H21 V20 H3 Z", "#FB7185", "#E11D48") },
        ["rep_total"] = new[] { F("M4,18 H20 V21 H4 Z", "#FBBF24", "#D97706"), F("M5,4 H19 V16 H5 Z", "#34D399", "#059669"), F("M12,7.5 A2.5,2.5 0 1 0 12,12.5 A2.5,2.5 0 1 0 12,7.5 Z", "#FEF08A") },
        ["rep_count"] = new[] { F("M4,3 H16.5 V18.5 H4 Z", "#60A5FA", "#2563EB"), F("M7.5,6.5 H20 V21.5 H7.5 Z", "#38BDF8", "#0284C7"), S("M10,11 H17.5 M10,14.5 H17.5", "#FFFFFF", 1.7) },
        ["rep_avg"] = new[] { F("M12,2.5 A9.5,9.5 0 1 0 12,21.5 A9.5,9.5 0 1 0 12,2.5 Z", "#F472B6", "#DB2777"), S("M7.5,12 H16.5", "#FFFFFF", 2.2), F("M12,6.5 A1.5,1.5 0 1 0 12,9.5 A1.5,1.5 0 1 0 12,6.5 Z M12,14.5 A1.5,1.5 0 1 0 12,17.5 A1.5,1.5 0 1 0 12,14.5 Z", "#FFFFFF") },
        ["clock_cyan"] = new[] { S("M12,2.5 A9.5,9.5 0 1 0 12,21.5 A9.5,9.5 0 1 0 12,2.5 Z", "#5CE1F6", 2.1), S("M12,6.5 V12 L15.5,14", "#5CE1F6", 2.1) },
    };

    static Brush Hex(string c) => (Brush)new BrushConverter().ConvertFromString(c)!;

    public static ImageSource Get(string name)
    {
        if (cache.TryGetValue(name, out var img)) return img;
        if (!defs.TryGetValue(name, out var parts)) parts = defs["info"];
        var group = new DrawingGroup();
        group.Children.Add(new GeometryDrawing(Brushes.Transparent, null, new RectangleGeometry(new Rect(0, 0, 24, 24))));
        foreach (var p in parts)
        {
            Brush? fill = null; Pen? pen = null;
            if (!string.IsNullOrEmpty(p.C1))
                fill = p.C2 == null ? Hex(p.C1) : new LinearGradientBrush((Color)ColorConverter.ConvertFromString(p.C1), (Color)ColorConverter.ConvertFromString(p.C2), 90);
            if (p.Stroke != null) pen = new Pen(Hex(p.Stroke), p.Th) { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round, LineJoin = PenLineJoin.Round };
            try { group.Children.Add(new GeometryDrawing(fill, pen, Geometry.Parse(p.Data))); } catch { }
        }
        group.Freeze();
        var di = new DrawingImage(group); di.Freeze();
        cache[name] = di;
        return di;
    }

    /// <summary>Create a ready Image element.</summary>
    public static Image Img(string name, double size = 20, Thickness? margin = null) =>
        new() { Source = Get(name), Width = size, Height = size, Margin = margin ?? new Thickness(0), VerticalAlignment = VerticalAlignment.Center, Stretch = Stretch.Uniform };

    /// <summary>Makes a TextBlock inside a Button use the Button's own foreground (instead of the global TextBlock colour).</summary>
    public static void FollowButton(TextBlock tb) =>
        tb.SetBinding(TextBlock.ForegroundProperty, new System.Windows.Data.Binding("Foreground") { RelativeSource = new System.Windows.Data.RelativeSource(System.Windows.Data.RelativeSourceMode.FindAncestor, typeof(Button), 1), FallbackValue = (Application.Current?.TryFindResource("TextBrush") as Brush) ?? Brushes.White });

    /// <summary>Icon + text content for buttons / headings.</summary>
    public static StackPanel Label(string icon, string text, double size = 18, Brush? fg = null, bool bold = true)
    {
        var sp = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
        sp.Children.Add(Img(icon, size, new Thickness(0, 0, 8, 0)));
        var tb = new TextBlock { Text = text, VerticalAlignment = VerticalAlignment.Center, FontWeight = bold ? FontWeights.SemiBold : FontWeights.Normal };
        if (fg != null) tb.Foreground = fg; else FollowButton(tb);
        sp.Children.Add(tb);
        return sp;
    }
}

public class IconExtension : MarkupExtension
{
    public string Name { get; set; } = "info";
    public IconExtension() { }
    public IconExtension(string name) { Name = name; }
    public override object ProvideValue(IServiceProvider serviceProvider) => Icons.Get(Name);
}

public class IcoExtension : MarkupExtension
{
    public string Name { get; set; } = "info";
    public double Size { get; set; } = 20;
    public IcoExtension() { }
    public IcoExtension(string name) { Name = name; }
    public override object ProvideValue(IServiceProvider serviceProvider) => Icons.Img(Name, Size);
}
