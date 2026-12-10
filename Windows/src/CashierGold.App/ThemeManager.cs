using System.Windows;
using System.Windows.Media;

namespace CashierGold.App;

// Obsidian Crystal Glass + Neon Tech design tokens aligned 1:1 with the Windows Preview theme.
public static class ThemeManager
{
    public static bool IsDark { get; private set; } = true;

    public static void Apply(bool dark)
    {
        IsDark = dark;

        // ---- Main canvas & frosted crystal glass surfaces matching src/index.css ----
        Set("AppBackground", dark ? "#05080F" : "#E4ECF6");
        Set("HeaderBrush", dark ? "#D60B121E" : "#EDF2F7FC");
        SetGradient("CardBrush", dark
            ? new[] { ("#94141F32", 0d), ("#7C0D1522", 0.48d), ("#A4080D16", 1d) }
            : new[] { ("#E6FFFFFF", 0d), ("#D2F8FBFF", 0.55d), ("#C4E4ECF6", 1d) });
        SetGradient("CardGoldBrush", dark
            ? new[] { ("#9C1C1B24", 0d), ("#84121622", 0.50d), ("#AA090D16", 1d) }
            : new[] { ("#F2FFFAEB", 0d), ("#DCF7E5B2", 0.55d), ("#E6FFFFFF", 1d) });
        Set("InsetBrush", dark ? "#76070C15" : "#D6EBF1F9");
        Set("TextBrush", dark ? "#F4F7FB" : "#0F172A");
        Set("MutedTextBrush", dark ? "#98A8B8" : "#334155");
        Set("InputBrush", dark ? "#8C070B13" : "#EBFFFFFF");
        Set("InputFocusBrush", dark ? "#CC0E1728" : "#FFFFFFFF");
        Set("BorderBrush", dark ? "#24FFFFFF" : "#290F172A");
        Set("HairlineBrush", dark ? "#16FFFFFF" : "#180F172A");
        Set("SpecularTopBrush", dark ? "#38FFFFFF" : "#FAFFFFFF");
        Set("ButtonBrush", dark ? "#8A121C2D" : "#E8FFFFFF");
        Set("ButtonHoverBrush", dark ? "#BA1A2942" : "#FFFFFFFF");
        Set("ButtonPressedBrush", dark ? "#DB233754" : "#FFE2ECF6");
        Set("ButtonTextBrush", dark ? "#F4F7FB" : "#0F172A");
        Set("UserCardBrush", dark ? "#8E0D1626" : "#DCF6F9FD");
        Set("IconTileBrush", dark ? "#90111B2C" : "#E6EFF6FC");
        Set("ProgressTrackBrush", dark ? "#203044" : "#D5E1EE");
        Set("TableHeadBgBrush", dark ? "#12FFFFFF" : "#100F172A");
        Set("RowBrush", dark ? "#0BFFFFFF" : "#0A0F172A");
        Set("RowHoverBrush", dark ? "#16FFFFFF" : "#120F172A");
        Set("ChartGridBrush", dark ? "#1E2D40" : "#CBD8E6");
        Set("ChartAreaBrush", dark ? "#6809101C" : "#D9EAF3FC");
        Set("DonutTrackBrush", dark ? "#68070C15" : "#DCE7F3");

        // Ambient subtle 56px background grid brush matching body CSS grid
        SetGridPattern("GridPatternBrush", dark ? "#07FFFFFF" : "#080F172A");

        // Header / Toolbar / Footer crystal glass chrome
        Set("GlassTitleBrush", dark ? "#CC0A101B" : "#CCF8FAFC");
        Set("GlassTitleOverlayBrush", dark ? "#4005080F" : "#30FFFFFF");
        Set("GlassTitleReflectionBrush", dark ? "#10FFFFFF" : "#26FFFFFF");
        Set("GlassFooterBrush", dark ? "#D60A101B" : "#D6F8FAFC");
        Set("GlassToolbarBrush", dark ? "#92090F1A" : "#D1FFFFFF");
        Set("SearchBrush", dark ? "#8A0A111D" : "#EBFFFFFF");
        Set("UserToolbarBrush", dark ? "#940E1728" : "#EBFFFFFF");
        Set("ChromeMutedTextBrush", dark ? "#98A8B8" : "#475569");
        Set("ChromeTextBrush", dark ? "#F4F7FB" : "#0F172A");
        SetGradient("ChromeEdgeBrush", dark
            ? new[] { ("#405CE1F6", 0d), ("#30FFFFFF", 0.35d), ("#60EAB949", 0.65d), ("#405CE1F6", 1d) }
            : new[] { ("#380369A1", 0d), ("#A0FFFFFF", 0.35d), ("#669A6700", 0.65d), ("#380369A1", 1d) });

        // Fixed dark smoked translucent glass for ALL dialogs, flyouts & messages (Dark + Light)
        Set("GlassModalBrush", "#BD0A111E");
        Set("GlassModalTextBrush", "#F4F7FB");
        Set("GlassModalMutedBrush", "#CBD5E1");
        Set("GlassModalInputBrush", "#9E070C16");

        // ---- Interactive crystal accents: Neon Cyan & Brushed Gold ----
        Set("CyanBrush", dark ? "#5CE1F6" : "#0369A1");
        Set("LinkBrush", dark ? "#5CE1F6" : "#0369A1");
        Set("UserIconBrush", "#1CA9C9");
        Set("DonutBrush", dark ? "#34D399" : "#047857");
        Set("DonutGoldBrush", dark ? "#EAB949" : "#9A6700");
        Set("DonutRedBrush", dark ? "#FB7185" : "#BE123C");
        SetVerticalGradient("ChartBarBrush", dark
            ? new[] { ("#5CE1F6", 0d), ("#167CF2", 1d) }
            : new[] { ("#0369A1", 0d), ("#167CF2", 1d) });

        // ---- Vivid KPI tile gradients matching WindowsPreviewShell.tsx ----
        Set("KpiGreenBrush", "#10B981");
        Set("KpiBlueBrush", "#167CF2");
        Set("KpiPurpleBrush", "#9333EA");
        Set("KpiOrangeBrush", "#F59E0B");
        Set("KpiCyanBrush", "#0891B2");
        Set("KpiBlue2Brush", "#0E4DA4");
        SetGradient("KpiBlueGradient", new[] { ("#167CF2", 0d), ("#0E4DA4", 1d) });
        SetGradient("KpiGreenGradient", new[] { ("#10B981", 0d), ("#067A54", 1d) });
        SetGradient("KpiOrangeGradient", new[] { ("#F59E0B", 0d), ("#B45309", 1d) });
        SetGradient("KpiPurpleGradient", new[] { ("#9333EA", 0d), ("#581C87", 1d) });

        // ---- Status colours matching src/index.css ----
        Set("DangerBrush", dark ? "#FB7185" : "#BE123C");
        Set("DangerSoftBrush", dark ? "#2E121D" : "#FEE2E8");
        Set("WarningBrush", dark ? "#F59E0B" : "#B45309");
        Set("SuccessBrush", dark ? "#34D399" : "#047857");
        Set("SuccessSoftBrush", dark ? "#0E342A" : "#E6F8F1");
        Set("ConnectionBrush", dark ? "#0C2D25" : "#EAF9F3");

        // ---- Brushed Gold & Crystal Specular Hairline Edges ----
        Set("GoldBrush", dark ? "#EAB949" : "#9A6700");
        Set("GoldBrightBrush", dark ? "#F7D378" : "#B87E0A");
        Set("GoldSoftBrush", dark ? "#33260E" : "#FEF3C7");
        SetGradient("GlassEdgeBrush", dark
            ? new[] { ("#A8F7D378", 0d), ("#80EAB949", 0.55d), ("#60B8862E", 1d) }
            : new[] { ("#B8B87E0A", 0d), ("#889A6700", 0.55d), ("#667A5100", 1d) });

        SetGradient("GlassEdgeSoftBrush", dark
            ? new[] { ("#38FFFFFF", 0d), ("#22FFFFFF", 0.48d), ("#3A5CE1F6", 1d) }
            : new[] { ("#F5FFFFFF", 0d), ("#2E0F172A", 0.52d), ("#440369A1", 1d) });

        // ---- Sidebar: translucent dark crystal glass, matched to the Returns-page reference ----
        Set("SidebarBrush", dark ? "#96080E18" : "#C6080E18");
        Set("SidebarBorderBrush", "#665CE1F6");
        SetGradient("SidebarAccentBrush", new[] { ("#665CE1F6", 0d), ("#50EAB949", 0.52d), ("#665CE1F6", 1d) });
        Set("SidebarDividerBrush", "#24FFFFFF");
        Set("SidebarButtonBrush", "#70070C15");
        Set("SidebarButtonTextBrush", "#F4F7FB");
        Set("SidebarButtonBorderBrush", "#24FFFFFF");
        Set("SidebarButtonHoverBrush", "#8818263A");
        SetVerticalGradient("NavSelectedBrush", new[] { ("#305CE1F6", 0d), ("#B8162A40", 0.58d), ("#C4102032", 1d) });
        Set("NavSelectedBorderBrush", "#B85CE1F6");
        Set("NavSelectedTextBrush", "#F7D378");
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

    static void SetVerticalGradient(string key, (string color, double offset)[] stops)
    {
        if (Application.Current is null) return;
        var brush = new LinearGradientBrush { StartPoint = new Point(0, 0), EndPoint = new Point(0, 1) };
        foreach (var stop in stops) brush.GradientStops.Add(new GradientStop((Color)ColorConverter.ConvertFromString(stop.color), stop.offset));
        brush.Freeze();
        Application.Current.Resources[key] = brush;
    }

    static void SetGridPattern(string key, string lineHex)
    {
        if (Application.Current is null) return;
        var lineColor = (Color)ColorConverter.ConvertFromString(lineHex);
        var pen = new Pen(new SolidColorBrush(lineColor), 1);
        var geom = new GeometryGroup();
        geom.Children.Add(new LineGeometry(new Point(0, 0), new Point(56, 0)));
        geom.Children.Add(new LineGeometry(new Point(0, 0), new Point(0, 56)));
        var drawing = new GeometryDrawing(null, pen, geom);
        var db = new DrawingBrush(drawing)
        {
            TileMode = TileMode.Tile,
            Viewport = new Rect(0, 0, 56, 56),
            ViewportUnits = BrushMappingMode.Absolute
        };
        db.Freeze();
        Application.Current.Resources[key] = db;
    }
}
