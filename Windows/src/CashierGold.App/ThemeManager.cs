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

        // ---- main content area (high-contrast crystal obsidian dark & frosted light themes) ----
        Set("AppBackground", dark ? "#060A12" : "#EDF2F7");
        Set("HeaderBrush", dark ? "#F2111B2E" : "#F2F8FAFC");
        SetGradient("CardBrush", dark
            ? new[] { ("#C8131D30", 0d), ("#BE0F1727", 0.50d), ("#CC0A101C", 1d) }
            : new[] { ("#E0FFFFFF", 0d), ("#D6F8FBFF", 0.52d), ("#CEE8F0F8", 1d) });
        SetGradient("CardGoldBrush", dark
            ? new[] { ("#F0121A2C", 0d), ("#E80E1423", 0.50d), ("#F5090D16", 1d) }
            : new[] { ("#F8FFFAEB", 0d), ("#EEF9EBC3", 0.55d), ("#F5FFFFFF", 1d) });
        Set("InsetBrush", dark ? "#E8090F1A" : "#E8F1F5F9");
        Set("TextBrush", dark ? "#F8FAFC" : "#0F172A");
        Set("MutedTextBrush", dark ? "#B6C6D8" : "#475569");
        Set("InputBrush", dark ? "#E6080D17" : "#F7FFFFFF");
        Set("InputFocusBrush", dark ? "#F5101A2C" : "#FFFFFFFF");
        Set("BorderBrush", dark ? "#384E6B" : "#CBD7E6");
        Set("SpecularTopBrush", dark ? "#4AF4FAFF" : "#F8FFFFFF");
        Set("ButtonBrush", dark ? "#EA152134" : "#F5F8FAFC");
        Set("ButtonHoverBrush", dark ? "#FA1D2D46" : "#FFFFFFFF");
        Set("ButtonPressedBrush", dark ? "#FF253A57" : "#FFE2ECF6");
        Set("ButtonTextBrush", dark ? "#F8FAFC" : "#0F172A");
        Set("UserCardBrush", dark ? "#DC0F1828" : "#EDF8FAFC");
        Set("IconTileBrush", dark ? "#DC131E30" : "#EDEFF6FC");
        Set("ProgressTrackBrush", dark ? "#243449" : "#DCE6F2");
        Set("RowBrush", dark ? "#BF111A2B" : "#C8F3F7FC");
        Set("ChartGridBrush", dark ? "#2B3E56" : "#D3E0EE");
        Set("ChartAreaBrush", dark ? "#121B2B" : "#EAF3FC");
        Set("DonutTrackBrush", dark ? "#223145" : "#DCE7F3");

        // Fixed dark crystal chrome for title bar, footer & sidebar
        Set("GlassTitleBrush", "#E6080D16");
        Set("GlassTitleOverlayBrush", "#80060A12");
        Set("GlassTitleReflectionBrush", "#18FFFFFF");
        Set("GlassFooterBrush", "#F0080D16");
        Set("GlassToolbarBrush", dark ? "#DC0B121E" : "#EEF8FAFC");
        Set("SearchBrush", dark ? "#DC0B1320" : "#F5FFFFFF");
        Set("UserToolbarBrush", dark ? "#DC101B2E" : "#F5FFFFFF");

        // Fixed dark smoked translucent glass for ALL messages & prompts (Dark + Light)
        Set("GlassModalBrush", "#940A111E");
        Set("GlassModalTextBrush", "#F4F7FB");
        Set("GlassModalMutedBrush", "#CBD5E1");
        Set("GlassModalInputBrush", "#8C070C16");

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
        Set("DangerSoftBrush", dark ? "#441524" : "#FEE2E8");
        Set("WarningBrush", dark ? "#F59E0B" : "#C27803");
        Set("SuccessBrush", dark ? "#34D399" : "#0D9466");
        Set("SuccessSoftBrush", dark ? "#0E3F30" : "#E6F8F1");
        Set("ConnectionBrush", dark ? "#0C2D25" : "#EAF9F3");

        // ---- brushed gold accent & crystal specular edges ----
        Set("GoldBrush", dark ? "#EAB949" : "#B07D19");
        Set("GoldBrightBrush", dark ? "#F7D378" : "#C89122");
        Set("GoldSoftBrush", dark ? "#3D2E10" : "#FEF3C7");
        SetGradient("GlassEdgeBrush", dark
            ? new[] { ("#CCF7D378", 0d), ("#AAEAB949", 0.5d), ("#88B8862E", 1d) }
            : new[] { ("#C8C89122", 0d), ("#A0B07D19", 0.5d), ("#788A6112", 1d) });

        SetGradient("GlassEdgeSoftBrush", dark
            ? new[] { ("#885CE1F6", 0d), ("#66FFFFFF", 0.35d), ("#88EAB949", 0.65d), ("#775CE1F6", 1d) }
            : new[] { ("#80088296", 0d), ("#E6FFFFFF", 0.35d), ("#80B07D19", 0.65d), ("#70088296", 1d) });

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
