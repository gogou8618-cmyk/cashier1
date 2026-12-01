using System.Windows;
using System.Windows.Media;

namespace CashierGold.App;

// FIX76: Visual redesign — "Neon Tech" direction, chosen by the user from 4 mockups.
// Rules applied here:
//  - Gold stays a FRAME/accent only (outer window border, logo, crown, signature) — never the
//    overall fill color of the app.
//  - The right-hand sidebar is ALWAYS a dark glass panel, in both dark and light app themes —
//    so every Sidebar*/Nav* brush below is constant and does not change with `dark`.
//  - Dark mode background is lighter than before (less "off/too dim").
//  - The interactive accent colour across the app (links, selected states, highlights) is now
//    cyan, distinct from the gold frame.
//  - Existing hand-drawn colour icons (Icons.cs) are untouched — they are not theme-bound.
public static class ThemeManager
{
    public static bool IsDark { get; private set; } = true;

    public static void Apply(bool dark)
    {
        IsDark = dark;

        // ---- main content area (matches src/index.css crystal glassmorphism dark & light themes) ----
        Set("AppBackground", dark ? "#06090F" : "#EDF2F7");
        Set("HeaderBrush", dark ? "#D90F1724" : "#E8F8FAFC");
        SetGradient("CardBrush", dark
            ? new[] { ("#C8152033", 0d), ("#B20E1522", 0.48d), ("#D6090E17", 1d) }
            : new[] { ("#F0FFFFFF", 0d), ("#D9F8FBFF", 0.52d), ("#C4E7EEF7", 1d) });
        SetGradient("CardGoldBrush", dark
            ? new[] { ("#D6231C11", 0d), ("#BE171310", 0.48d), ("#E0080C15", 1d) }
            : new[] { ("#F4FFFAEB", 0d), ("#E4F9EBC3", 0.55d), ("#EAFFFFFF", 1d) });
        Set("InsetBrush", dark ? "#9E070B12" : "#C4F1F5F9");
        Set("TextBrush", dark ? "#F4F7FB" : "#0F172A");
        Set("MutedTextBrush", dark ? "#98A8B8" : "#526273");
        Set("InputBrush", dark ? "#B8070B13" : "#E6FFFFFF");
        Set("InputFocusBrush", dark ? "#D9101929" : "#FFFFFFFF");
        Set("BorderBrush", dark ? "#2B3C52" : "#CBD7E6");
        Set("SpecularTopBrush", dark ? "#3DF4FAFF" : "#F5FFFFFF");
        Set("ButtonBrush", dark ? "#CC141E2E" : "#EBF8FAFC");
        Set("ButtonHoverBrush", dark ? "#E61B2A40" : "#FFFFFFFF");
        Set("ButtonPressedBrush", dark ? "#FF22344D" : "#FFE2ECF6");
        Set("ButtonTextBrush", dark ? "#F4F7FB" : "#0F172A");
        Set("UserCardBrush", dark ? "#B80E1624" : "#E6F8FAFC");
        Set("IconTileBrush", dark ? "#BF121C2C" : "#E6EFF6FC");
        Set("ProgressTrackBrush", dark ? "#202D3E" : "#DCE6F2");
        Set("RowBrush", dark ? "#88101826" : "#99F4F8FC");
        Set("ChartGridBrush", dark ? "#243448" : "#D3E0EE");
        Set("ChartAreaBrush", dark ? "#101824" : "#EAF3FC");
        Set("DonutTrackBrush", dark ? "#1E2B3B" : "#DCE7F3");

        // Fixed dark crystal chrome for title bar, footer & sidebar
        Set("GlassTitleBrush", "#CC080D16");
        Set("GlassTitleOverlayBrush", "#80060A12");
        Set("GlassTitleReflectionBrush", "#18FFFFFF");
        Set("GlassFooterBrush", "#DE080D16");
        Set("GlassToolbarBrush", dark ? "#BA0A101A" : "#DDF8FAFC");
        Set("SearchBrush", dark ? "#A80B121E" : "#E6FFFFFF");
        Set("UserToolbarBrush", dark ? "#B8101A2B" : "#E6FFFFFF");

        // ---- interactive accent: crystal cyan & brushed gold ----
        Set("CyanBrush", dark ? "#5CE1F6" : "#088296");
        Set("LinkBrush", dark ? "#5CE1F6" : "#088296");
        Set("UserIconBrush", "#1CA9C9");
        Set("DonutBrush", dark ? "#34D399" : "#0D9466");
        Set("ChartBarBrush", dark ? "#5CE1F6" : "#0E85C8");

        // ---- KPI tile gradients ----
        Set("KpiGreenBrush", dark ? "#073C32" : "#12A874");
        Set("KpiBlueBrush", dark ? "#092E55" : "#1688F0");
        Set("KpiPurpleBrush", dark ? "#2A1453" : "#8240E8");
        Set("KpiOrangeBrush", dark ? "#4B2D0C" : "#F3A414");
        Set("KpiCyanBrush", dark ? "#0A3A43" : "#0AA7B7");
        Set("KpiBlue2Brush", dark ? "#0A2D52" : "#1479DB");
        SetGradient("KpiBlueGradient", dark ? new[] { ("#1B6FD8", 0d), ("#0A2F63", 1d) } : new[] { ("#1696F7", 0d), ("#0972CF", 1d) });
        SetGradient("KpiGreenGradient", dark ? new[] { ("#15A978", 0d), ("#08583D", 1d) } : new[] { ("#1DBF7F", 0d), ("#08925C", 1d) });
        SetGradient("KpiOrangeGradient", dark ? new[] { ("#EAB949", 0d), ("#9B640E", 1d) } : new[] { ("#F7B928", 0d), ("#D98406", 1d) });
        SetGradient("KpiPurpleGradient", dark ? new[] { ("#8B46E5", 0d), ("#491796", 1d) } : new[] { ("#9B4BFF", 0d), ("#6318C9", 1d) });

        // ---- status colours matching src/index.css ----
        Set("DangerBrush", dark ? "#FB7185" : "#C81E3A");
        Set("DangerSoftBrush", dark ? "#38121E" : "#FEE2E8");
        Set("WarningBrush", dark ? "#F59E0B" : "#C27803");
        Set("SuccessBrush", dark ? "#34D399" : "#0D9466");
        Set("SuccessSoftBrush", dark ? "#0D382B" : "#E6F8F1");
        Set("ConnectionBrush", dark ? "#0C2D25" : "#EAF9F3");

        // ---- brushed gold accent & crystal specular edges ----
        Set("GoldBrush", dark ? "#EAB949" : "#B07D19");
        Set("GoldBrightBrush", dark ? "#F7D378" : "#C89122");
        Set("GoldSoftBrush", dark ? "#3D2E10" : "#FEF3C7");
        SetGradient("GlassEdgeBrush", dark
            ? new[] { ("#99F7D378", 0d), ("#78EAB949", 0.5d), ("#55B8862E", 1d) }
            : new[] { ("#B0C89122", 0d), ("#88B07D19", 0.5d), ("#668A6112", 1d) });

        SetGradient("GlassEdgeSoftBrush", dark
            ? new[] { ("#665CE1F6", 0d), ("#45FFFFFF", 0.35d), ("#66EAB949", 0.65d), ("#555CE1F6", 1d) }
            : new[] { ("#66088296", 0d), ("#D9FFFFFF", 0.35d), ("#66B07D19", 0.65d), ("#55088296", 1d) });

        // ---- sidebar: ALWAYS translucent dark crystal glass ----
        Set("SidebarBrush", "#DB0A0F18");
        Set("SidebarBorderBrush", "#5CE1F6");
        SetGradient("SidebarAccentBrush", new[] { ("#995CE1F6", 0d), ("#BBEAB949", 0.52d), ("#885CE1F6", 1d) });
        Set("SidebarDividerBrush", "#243448");
        Set("SidebarButtonBrush", "#B8111927");
        Set("SidebarButtonTextBrush", "#EAF4FA");
        Set("SidebarButtonBorderBrush", "#26384E");
        Set("SidebarButtonHoverBrush", "#D616263A");
        Set("NavSelectedBrush", "#E61B2B3F");
        Set("NavSelectedTextBrush", "#F7D378");
        Set("ChromeMutedTextBrush", "#98A8B8");
        Set("ChromeTextBrush", "#F4F7FB");
    }

    static void Set(string key, string hex)
    {
        if (Application.Current is null) return;
        var color = (Color)ColorConverter.ConvertFromString(hex);
        var brush = new SolidColorBrush(color);
        brush.Freeze();
        Application.Current.Resources[key] = brush;
    }

    static void SetGradient(string key, (string color, double offset)[] stops)
    {
        if (Application.Current is null) return;
        var brush = new LinearGradientBrush { StartPoint = new Point(0, 0), EndPoint = new Point(1, 1) };
        foreach (var stop in stops) brush.GradientStops.Add(new GradientStop((Color)ColorConverter.ConvertFromString(stop.color), stop.offset));
        brush.Freeze();
        Application.Current.Resources[key] = brush;
    }
}
