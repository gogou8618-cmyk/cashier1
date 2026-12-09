using System.Runtime.CompilerServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Effects;

namespace CashierGold.App;

/// <summary>Shared professional dialog shell + themed message dialog + report printing.</summary>
public static class UiKit
{
    public static Brush Res(string key) => (Brush)Application.Current.FindResource(key);
    static Style St(string key) => (Style)Application.Current.FindResource(key);

    public static Window? ActiveWindow() =>
        Application.Current?.Windows.OfType<Window>().FirstOrDefault(w => w.IsActive && w.IsVisible)
        ?? Application.Current?.MainWindow;

    sealed class OwnerBackdropState
    {
        public int Count;
        public Effect? PreviousEffect;
        public FrameworkElement? EffectTarget;
        public Panel? DimHost;
        public Border? DimOverlay;
    }

    static readonly ConditionalWeakTable<Window, OwnerBackdropState> BackdropStates = new();

    static Brush FrozenBrush(string hex)
    {
        var b = new SolidColorBrush((Color)ColorConverter.ConvertFromString(hex));
        b.Freeze();
        return b;
    }

    static Brush FrozenGradient(params (string color, double offset)[] stops)
    {
        var g = new LinearGradientBrush { StartPoint = new Point(0, 0), EndPoint = new Point(1, 1) };
        foreach (var (c, o) in stops)
            g.GradientStops.Add(new GradientStop((Color)ColorConverter.ConvertFromString(c), o));
        g.Freeze();
        return g;
    }

    static void ApplyDarkGlassResources(FrameworkElement target)
    {
        var r = target.Resources;
        r["TextBrush"] = FrozenBrush("#F4F7FB");
        r["MutedTextBrush"] = FrozenBrush("#CBD5E1");
        r["ButtonTextBrush"] = FrozenBrush("#F4F7FB");
        r["GlassModalTextBrush"] = FrozenBrush("#F4F7FB");
        r["GlassModalMutedBrush"] = FrozenBrush("#CBD5E1");
        r["InputBrush"] = FrozenBrush("#8A070C16");
        r["InputFocusBrush"] = FrozenBrush("#CC0E1728");
        r["GlassModalInputBrush"] = FrozenBrush("#8A070C16");
        r["BorderBrush"] = FrozenBrush("#3DFFFFFF");
        r["HairlineBrush"] = FrozenBrush("#24FFFFFF");
        r["SpecularTopBrush"] = FrozenBrush("#47FFFFFF");
        r["ButtonBrush"] = FrozenBrush("#1AFFFFFF");
        r["ButtonHoverBrush"] = FrozenBrush("#2BFFFFFF");
        r["ButtonPressedBrush"] = FrozenBrush("#3DFFFFFF");
        r["HeaderBrush"] = FrozenBrush("#D60A111E");
        r["TableHeadBgBrush"] = FrozenBrush("#14FFFFFF");
        r["InsetBrush"] = FrozenBrush("#70070C16");
        r["RowBrush"] = FrozenBrush("#0DFFFFFF");
        r["RowHoverBrush"] = FrozenBrush("#18FFFFFF");
        r["ProgressTrackBrush"] = FrozenBrush("#2A3B52");
        r["GoldBrush"] = FrozenBrush("#EAB949");
        r["GoldBrightBrush"] = FrozenBrush("#F7D378");
        r["GoldSoftBrush"] = FrozenBrush("#4A3812");
        r["CyanBrush"] = FrozenBrush("#5CE1F6");
        r["LinkBrush"] = FrozenBrush("#5CE1F6");
        r["DangerBrush"] = FrozenBrush("#FB7185");
        r["DangerSoftBrush"] = FrozenBrush("#441524");
        r["SuccessBrush"] = FrozenBrush("#34D399");
        r["SuccessSoftBrush"] = FrozenBrush("#0E3F30");
        r["WarningBrush"] = FrozenBrush("#F59E0B");
        r["CardBrush"] = FrozenGradient(("#75101A2C", 0d), ("#8C0D1524", 1d));
        r["CardGoldBrush"] = FrozenGradient(("#801A1B2A", 0d), ("#96090D16", 1d));
        r["GlassEdgeBrush"] = FrozenGradient(("#B8F7D378", 0d), ("#8CEAB949", 0.5d), ("#68B8862E", 1d));
        r["GlassEdgeSoftBrush"] = FrozenGradient(("#48FFFFFF", 0d), ("#28FFFFFF", 0.45d), ("#445CE1F6", 1d));
    }

    public static void BindOwnerBackdrop(Window win)
    {
        Window? owner = win.Owner;
        if (owner == null || !owner.IsVisible || owner == win) return;
        bool active = false;
        void Attach()
        {
            if (active || owner.Dispatcher.HasShutdownStarted) return;
            active = true;
            var state = BackdropStates.GetOrCreateValue(owner);
            if (state.Count == 0)
            {
                var root = owner.Content as FrameworkElement;
                state.EffectTarget = root;
                if (root != null)
                {
                    state.PreviousEffect = root.Effect;
                    root.Effect = new BlurEffect { Radius = 7.5, KernelType = KernelType.Gaussian, RenderingBias = RenderingBias.Performance };
                }
                Panel? hostPanel = root as Panel ?? (root as Border)?.Child as Panel ?? (root as Decorator)?.Child as Panel;
                if (hostPanel != null)
                {
                    var dim = new Border
                    {
                        Background = new SolidColorBrush(Color.FromArgb(0x62, 0x02, 0x06, 0x12)),
                        IsHitTestVisible = false
                    };
                    if (hostPanel is Grid)
                    {
                        Grid.SetRowSpan(dim, 32);
                        Grid.SetColumnSpan(dim, 32);
                    }
                    Panel.SetZIndex(dim, int.MaxValue);
                    hostPanel.Children.Add(dim);
                    state.DimHost = hostPanel;
                    state.DimOverlay = dim;
                }
            }
            state.Count++;
        }
        void Release()
        {
            if (!active || owner.Dispatcher.HasShutdownStarted) return;
            active = false;
            if (!BackdropStates.TryGetValue(owner, out var state)) return;
            state.Count = Math.Max(0, state.Count - 1);
            if (state.Count == 0)
            {
                if (state.EffectTarget != null) state.EffectTarget.Effect = state.PreviousEffect;
                if (state.DimHost != null && state.DimOverlay != null) state.DimHost.Children.Remove(state.DimOverlay);
                state.EffectTarget = null;
                state.PreviousEffect = null;
                state.DimHost = null;
                state.DimOverlay = null;
            }
        }
        Attach();
        win.Closed += (_, _) => Release();
    }

    /// <summary>Borderless glass dialog with gold frame, icon + title bar and close button.</summary>
    public static Window Shell(string title, string icon, double width, double height, FrameworkElement body, Window? owner = null, bool resizable = false, bool darkGlass = true)
    {
        var work = SystemParameters.WorkArea;
        double maxW = work.Width > 0 ? Math.Max(340, work.Width - 20) : width;
        double maxH = work.Height > 0 ? Math.Max(300, work.Height - 20) : height;
        var win = new Window { Width = Math.Min(width, maxW), Height = Math.Min(height, maxH), MaxWidth = maxW, MaxHeight = maxH, WindowStartupLocation = WindowStartupLocation.CenterOwner, Owner = (owner ?? ActiveWindow()) is { IsVisible: true } ow ? ow : null };
        if (win.Owner == null) win.WindowStartupLocation = WindowStartupLocation.CenterScreen;
        if (resizable) win.ResizeMode = ResizeMode.CanResizeWithGrip;
        Chrome(win, title, icon, body, darkGlass);
        return win;
    }

    /// <summary>Turns any Window into the borderless glass dialog style.</summary>
    public static void Chrome(Window win, string title, string icon, FrameworkElement body, bool darkGlass = true)
    {
        if (win.Owner == null && ActiveWindow() is { IsVisible: true } ow && ow != win)
        {
            win.Owner = ow;
            win.WindowStartupLocation = WindowStartupLocation.CenterOwner;
        }
        var work = SystemParameters.WorkArea;
        if (work.Width > 0 && work.Height > 0)
        {
            double maxW = Math.Max(340, work.Width - 20);
            double maxH = Math.Max(300, work.Height - 20);
            win.MaxWidth = Math.Min(win.MaxWidth, maxW);
            win.MaxHeight = Math.Min(win.MaxHeight, maxH);
            if (!double.IsNaN(win.Width) && win.Width > win.MaxWidth) win.Width = win.MaxWidth;
            if (!double.IsNaN(win.Height) && win.Height > win.MaxHeight) win.Height = win.MaxHeight;
            if (win.MinWidth > win.MaxWidth) win.MinWidth = win.MaxWidth;
            if (win.MinHeight > win.MaxHeight) win.MinHeight = win.MaxHeight;
        }
        win.WindowStyle = WindowStyle.None; win.AllowsTransparency = true; win.Background = Brushes.Transparent;
        win.ShowInTaskbar = false; if (win.ResizeMode == ResizeMode.CanResize) win.ResizeMode = ResizeMode.NoResize;
        win.FlowDirection = LanguageManager.Direction;
        var titleTextBrush = Res(darkGlass ? "GlassModalTextBrush" : "ChromeTextBrush");
        var contentTextBrush = Res(darkGlass ? "GlassModalTextBrush" : "TextBrush");
        var surfaceBrush = Res(darkGlass ? "GlassModalBrush" : "CardBrush");

        var head = new Grid { Height = 52 };
        head.ColumnDefinitions.Add(new ColumnDefinition());
        head.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var titleRow = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(18, 0, 18, 0), VerticalAlignment = VerticalAlignment.Center };
        titleRow.Children.Add(Icons.Img(icon, 26, new Thickness(0, 0, 10, 0)));
        titleRow.Children.Add(new TextBlock { Text = title, FontSize = 17, FontWeight = FontWeights.Bold, Foreground = titleTextBrush, VerticalAlignment = VerticalAlignment.Center });
        head.Children.Add(titleRow);
        var close = new Button { Width = 40, Height = 32, Margin = new Thickness(8, 0, 12, 0), Style = St("IconButtonStyle"), Foreground = titleTextBrush, Content = Icons.Img("cross", 20), ToolTip = LanguageManager.IsArabic ? "إغلاق" : "Close" };
        close.Click += (_, _) => { try { win.DialogResult = false; } catch { win.Close(); } };
        Grid.SetColumn(close, 1); head.Children.Add(close);
        var headBorder = new Border { Background = Res("GlassTitleBrush"), BorderBrush = Res("GlassEdgeBrush"), BorderThickness = new Thickness(0, 0, 0, 1), CornerRadius = new CornerRadius(18, 18, 0, 0), Child = head };
        headBorder.MouseLeftButtonDown += (_, e) => { if (e.ButtonState == MouseButtonState.Pressed) { try { win.DragMove(); } catch { } } };

        UIElement bodyContent = body is StackPanel
            ? new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto, HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled, Content = body }
            : body;

        var root = new Grid();
        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        root.RowDefinitions.Add(new RowDefinition());
        root.Children.Add(headBorder);
        Grid.SetRow(bodyContent, 1); root.Children.Add(bodyContent);

        var host = new Grid { Margin = new Thickness(14) };
        host.Children.Add(new Border
        {
            CornerRadius = new CornerRadius(18),
            Background = new SolidColorBrush(Color.FromArgb(24, 0, 0, 0)),
            IsHitTestVisible = false,
            Effect = new DropShadowEffect { BlurRadius = 26, ShadowDepth = 5, Opacity = 0.55, Color = Colors.Black }
        });
        var fgBorder = new Border
        {
            CornerRadius = new CornerRadius(18),
            Background = surfaceBrush,
            BorderBrush = Res("GlassEdgeBrush"),
            BorderThickness = new Thickness(1.4),
            Child = root,
            ClipToBounds = true,
            SnapsToDevicePixels = true
        };
        if (darkGlass) ApplyDarkGlassResources(fgBorder);
        host.Children.Add(fgBorder);
        win.Content = host;
        TextElement.SetForeground(fgBorder, contentTextBrush);
        TextOptions.SetTextFormattingMode(fgBorder, TextFormattingMode.Display);
        TextOptions.SetTextRenderingMode(fgBorder, TextRenderingMode.ClearType);
        BindOwnerBackdrop(win);
        win.Loaded += (_, _) => { try { PlaceholderService.RefreshAll(fgBorder); } catch { } };
        win.KeyDown += (_, e) => { if (e.Key == Key.Escape) { try { win.DialogResult = false; } catch { win.Close(); } } };
    }

    /// <summary>زر حوار موحّد (نص كامل بدون قص).</summary>
    public static Button DialogButton(string label, bool primary)
    {
        var lbl = new TextBlock { Text = label, FontSize = 15, FontWeight = FontWeights.SemiBold, LineHeight = 26, LineStackingStrategy = LineStackingStrategy.BlockLineHeight, TextAlignment = TextAlignment.Center, VerticalAlignment = VerticalAlignment.Center, HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 0, 0, 2) };
        Icons.FollowButton(lbl);
        return new Button { Content = lbl, MinWidth = 120, MinHeight = 46, Padding = new Thickness(22, 6, 22, 6), Margin = new Thickness(6, 0, 0, 0), Style = St(primary ? "GoldButtonStyle" : "ActionButtonStyle"), IsDefault = primary };
    }

    /// <summary>حوار إدخال نصي بنفس شكل رسائل البرنامج. يعيد null عند الإلغاء. validate يعيد نص الخطأ أو null.</summary>
    public static string? Prompt(string title, string icon, string heading, string initial, string note, string unit, Func<string, string?> validate)
    {
        bool ar = LanguageManager.IsArabic;
        string? output = null;
        Window? win = null;
        var modalText = Res("GlassModalTextBrush");
        var modalMuted = Res("GlassModalMutedBrush");
        var modalInput = Res("GlassModalInputBrush");
        var body = new StackPanel { Margin = new Thickness(26, 20, 26, 0), FlowDirection = LanguageManager.Direction };
        body.Children.Add(new TextBlock { Text = heading, FontSize = 15, FontWeight = FontWeights.SemiBold, TextWrapping = TextWrapping.Wrap, Foreground = modalText, Margin = new Thickness(0, 0, 0, 10) });
        var input = new TextBox { Text = initial, Height = 44, FontSize = 16, Background = modalInput, Foreground = modalText, CaretBrush = modalText, HorizontalContentAlignment = HorizontalAlignment.Center, VerticalContentAlignment = VerticalAlignment.Center };
        var host = new Grid(); host.Children.Add(input);
        if (!string.IsNullOrEmpty(unit))
            host.Children.Add(new TextBlock { Text = unit, Foreground = modalMuted, FontSize = 14, Margin = new Thickness(14, 0, 14, 0), VerticalAlignment = VerticalAlignment.Center, HorizontalAlignment = HorizontalAlignment.Right, IsHitTestVisible = false });
        body.Children.Add(host);
        if (!string.IsNullOrEmpty(note)) body.Children.Add(new TextBlock { Text = note, Foreground = modalMuted, Margin = new Thickness(0, 8, 0, 0), TextWrapping = TextWrapping.Wrap });
        var err = new TextBlock { Foreground = new SolidColorBrush(Color.FromRgb(251, 113, 133)), Margin = new Thickness(0, 8, 0, 0), TextWrapping = TextWrapping.Wrap, Visibility = Visibility.Collapsed };
        body.Children.Add(err);
        var btns = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Left, Margin = new Thickness(0, 16, 0, 20), FlowDirection = FlowDirection.LeftToRight };
        var ok = DialogButton(ar ? "حفظ" : "Save", true);
        var cancel = DialogButton(ar ? "إلغاء" : "Cancel", false);
        cancel.Background = modalInput; cancel.Foreground = modalText;
        ok.IsDefault = true; cancel.IsCancel = true;
        ok.Click += (_, _) =>
        {
            var msg = validate(input.Text.Trim());
            if (msg != null) { err.Text = msg; err.Visibility = Visibility.Visible; input.Focus(); input.SelectAll(); return; }
            output = input.Text.Trim(); win!.DialogResult = true;
        };
        cancel.Click += (_, _) => { win!.DialogResult = false; };
        btns.Children.Add(ok); btns.Children.Add(cancel); body.Children.Add(btns);
        win = Shell(title, icon, 440, 100, body, darkGlass: true);
        win.SizeToContent = SizeToContent.Height; win.MinWidth = 440;
        win.Loaded += (_, _) => { input.Focus(); input.SelectAll(); };
        win.ShowDialog();
        return output;
    }

    // ---------- themed message dialog ----------
    public static MessageBoxResult Message(string text, string caption, MessageBoxButton buttons, MessageBoxImage image)
    {
        bool ar = LanguageManager.IsArabic;
        string icon = image switch
        {
            MessageBoxImage.Question => "question",
            MessageBoxImage.Warning => "warn",
            MessageBoxImage.Error => "cross",
            _ => (text.StartsWith("تم") || text.StartsWith("Done") || text.Contains("successfully") || text.Contains("بنجاح")) ? "check" : "info"
        };
        var result = buttons switch { MessageBoxButton.YesNo => MessageBoxResult.No, MessageBoxButton.YesNoCancel => MessageBoxResult.Cancel, MessageBoxButton.OKCancel => MessageBoxResult.Cancel, _ => MessageBoxResult.OK };
        Window? win = null;

        var modalText = Res("GlassModalTextBrush");
        var modalInput = Res("GlassModalInputBrush");
        var msgPanel = new Grid { Margin = new Thickness(26, 22, 26, 8) };
        msgPanel.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        msgPanel.ColumnDefinitions.Add(new ColumnDefinition());
        var iconHost = new Border { Width = 64, Height = 64, CornerRadius = new CornerRadius(32), Background = modalInput, BorderBrush = Res("GlassEdgeBrush"), BorderThickness = new Thickness(1.2), Margin = new Thickness(0, 0, 18, 0), VerticalAlignment = VerticalAlignment.Top, Child = Icons.Img(icon, 38) };
        ((Image)iconHost.Child).HorizontalAlignment = HorizontalAlignment.Center;
        msgPanel.Children.Add(iconHost);
        var tb = new TextBlock { Text = text, TextWrapping = TextWrapping.Wrap, FontSize = 15, Foreground = modalText, VerticalAlignment = VerticalAlignment.Center, LineHeight = 24, MaxWidth = 420 };
        Grid.SetColumn(tb, 1); msgPanel.Children.Add(tb);

        var btns = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Left, Margin = new Thickness(24, 10, 24, 20), FlowDirection = FlowDirection.LeftToRight };
        Button Mk(string label, MessageBoxResult r, bool primary)
        {
            var b = DialogButton(label, primary);
            if (!primary) { b.Background = modalInput; b.Foreground = modalText; }
            b.Click += (_, _) => { result = r; win!.DialogResult = true; };
            return b;
        }
        switch (buttons)
        {
            case MessageBoxButton.YesNo: btns.Children.Add(Mk(ar ? "نعم" : "Yes", MessageBoxResult.Yes, true)); btns.Children.Add(Mk(ar ? "لا" : "No", MessageBoxResult.No, false)); break;
            case MessageBoxButton.YesNoCancel: btns.Children.Add(Mk(ar ? "نعم" : "Yes", MessageBoxResult.Yes, true)); btns.Children.Add(Mk(ar ? "لا" : "No", MessageBoxResult.No, false)); btns.Children.Add(Mk(ar ? "إلغاء" : "Cancel", MessageBoxResult.Cancel, false)); break;
            case MessageBoxButton.OKCancel: btns.Children.Add(Mk(ar ? "موافق" : "OK", MessageBoxResult.OK, true)); btns.Children.Add(Mk(ar ? "إلغاء" : "Cancel", MessageBoxResult.Cancel, false)); break;
            default: btns.Children.Add(Mk(ar ? "موافق" : "OK", MessageBoxResult.OK, true)); break;
        }
        var list = btns.Children.OfType<Button>().ToList();
        foreach (var b in list)
        {
            var ob = b.BorderBrush; var ot = b.BorderThickness;
            b.RenderTransformOrigin = new Point(0.5, 0.5);
            b.GotKeyboardFocus += (_, _) =>
            {
                b.BorderBrush = Brushes.White; b.BorderThickness = new Thickness(2.5);
                b.RenderTransform = new ScaleTransform(1.05, 1.05);
            };
            b.LostKeyboardFocus += (_, _) => { b.BorderBrush = ob; b.BorderThickness = ot; b.RenderTransform = Transform.Identity; };
        }
        var body = new StackPanel { FlowDirection = LanguageManager.Direction };
        body.Children.Add(msgPanel); body.Children.Add(btns);
        win = Shell(string.IsNullOrWhiteSpace(caption) ? "Cashier Gold" : caption, "crown", 540, 100, body, darkGlass: true);
        win.SizeToContent = SizeToContent.Height; win.MinWidth = 540; win.MaxWidth = 640;
        win.PreviewKeyDown += (_, e) =>
        {
            if (list.Count < 2) return;
            int step = e.Key is Key.Left or Key.Up ? -1 : e.Key is Key.Right or Key.Down ? 1 : 0;
            if (step == 0) return;
            int idx = list.FindIndex(b => b.IsKeyboardFocused);
            list[Math.Clamp((idx < 0 ? list.Count - 1 : idx) + step, 0, list.Count - 1)].Focus();
            e.Handled = true;
        };
        win.Loaded += (_, _) => (list.FirstOrDefault(b => b.IsDefault) ?? list[0]).Focus();
        win.ShowDialog();
        return result;
    }

    // ---------- shared building blocks ----------
    public static Border Card(UIElement child, double pad = 14, double margin = 5)
    {
        var b = new Border { BorderThickness = new Thickness(1.1), CornerRadius = new CornerRadius(14), Padding = new Thickness(pad), Margin = new Thickness(0, margin, 0, margin), Child = child };
        b.SetResourceReference(Border.BackgroundProperty, "CardBrush");
        b.SetResourceReference(Border.BorderBrushProperty, "GlassEdgeSoftBrush");
        return b;
    }

    public static Grid MetricRow(string icon, string label, string value, Brush? valueBrush = null)
    {
        var g = new Grid();
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        g.ColumnDefinitions.Add(new ColumnDefinition());
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        g.Children.Add(Icons.Img(icon, 26, new Thickness(0, 0, 12, 0)));
        var l = new TextBlock { Text = label, FontSize = 15, VerticalAlignment = VerticalAlignment.Center };
        l.SetResourceReference(TextBlock.ForegroundProperty, "MutedTextBrush");
        Grid.SetColumn(l, 1); g.Children.Add(l);
        var v = new TextBlock { Text = value, FontSize = 18, FontWeight = FontWeights.Bold, VerticalAlignment = VerticalAlignment.Center, FlowDirection = FlowDirection.LeftToRight };
        if (valueBrush != null) v.Foreground = valueBrush;
        else v.SetResourceReference(TextBlock.ForegroundProperty, "TextBrush");
        Grid.SetColumn(v, 2); g.Children.Add(v);
        return g;
    }

    // ---------- printing a simple report ----------
    public sealed record ReportLine(string Label, string Value, bool Bold = false);

    public static void PrintReport(string title, string subtitle, IEnumerable<ReportLine> lines, IEnumerable<string[]>? table = null, string[]? tableHeader = null)
    {
        try
        {
            var settings = CashierGold.Infrastructure.AppSettingsStore.Load();
            var receipt = settings.Receipt ?? new CashierGold.Infrastructure.ReceiptSettings();
            var dlg = new PrintDialog();
            var resolvedQueue = PosHardwareService.ResolvePrintQueue(receipt.PrinterName);
            if (receipt.DirectPrintReceipt && resolvedQueue != null)
            {
                dlg.PrintQueue = resolvedQueue;
            }
            else
            {
                if (resolvedQueue != null) dlg.PrintQueue = resolvedQueue;
                if (dlg.ShowDialog() != true) return;
            }
            var pageW = dlg.PrintableAreaWidth > 0 ? dlg.PrintableAreaWidth : 793;
            var pageH = dlg.PrintableAreaHeight > 0 ? dlg.PrintableAreaHeight : 1122;
            var doc = new FlowDocument
            {
                PageWidth = pageW, PageHeight = pageH, PagePadding = new Thickness(40),
                FlowDirection = LanguageManager.Direction, FontSize = 13, FontFamily = new FontFamily("Segoe UI"), ColumnWidth = 9999
            };
            doc.Blocks.Add(new Paragraph(new Run("Cashier Gold")) { FontSize = 12, Foreground = Brushes.DimGray, TextAlignment = TextAlignment.Center });
            doc.Blocks.Add(new Paragraph(new Run(title)) { FontSize = 24, FontWeight = FontWeights.Bold, TextAlignment = TextAlignment.Center, Margin = new Thickness(0, 4, 0, 2) });
            doc.Blocks.Add(new Paragraph(new Run(subtitle)) { FontSize = 12, Foreground = Brushes.DimGray, TextAlignment = TextAlignment.Center, Margin = new Thickness(0, 0, 0, 16) });
            var t = new Table { CellSpacing = 0 };
            t.Columns.Add(new TableColumn { Width = new GridLength(1, GridUnitType.Star) });
            t.Columns.Add(new TableColumn { Width = new GridLength(180) });
            var g = new TableRowGroup(); t.RowGroups.Add(g);
            foreach (var l in lines)
            {
                var r = new TableRow();
                r.Cells.Add(new TableCell(new Paragraph(new Run(l.Label)) { FontWeight = l.Bold ? FontWeights.Bold : FontWeights.Normal }) { BorderBrush = Brushes.LightGray, BorderThickness = new Thickness(0, 0, 0, 1), Padding = new Thickness(4, 6, 4, 6) });
                r.Cells.Add(new TableCell(new Paragraph(new Run(l.Value)) { FontWeight = FontWeights.Bold, TextAlignment = TextAlignment.Left }) { BorderBrush = Brushes.LightGray, BorderThickness = new Thickness(0, 0, 0, 1), Padding = new Thickness(4, 6, 4, 6) });
                g.Rows.Add(r);
            }
            doc.Blocks.Add(t);
            if (table != null && tableHeader != null)
            {
                var tt = new Table { CellSpacing = 0, Margin = new Thickness(0, 18, 0, 0) };
                for (int i = 0; i < tableHeader.Length; i++) tt.Columns.Add(new TableColumn { Width = new GridLength(i == 0 ? 2 : 1, GridUnitType.Star) });
                var gg = new TableRowGroup(); tt.RowGroups.Add(gg);
                var hr = new TableRow();
                foreach (var h in tableHeader) hr.Cells.Add(new TableCell(new Paragraph(new Run(h)) { FontWeight = FontWeights.Bold }) { Background = Brushes.Gainsboro, Padding = new Thickness(4) });
                gg.Rows.Add(hr);
                foreach (var row in table)
                {
                    var rr = new TableRow();
                    foreach (var c in row) rr.Cells.Add(new TableCell(new Paragraph(new Run(c))) { BorderBrush = Brushes.LightGray, BorderThickness = new Thickness(0, 0, 0, 1), Padding = new Thickness(4) });
                    gg.Rows.Add(rr);
                }
                doc.Blocks.Add(tt);
            }
            doc.Blocks.Add(new Paragraph(new Run(Fmt.DateTime12(DateTime.Now) + "   •   Designed by Abdulrahman")) { FontSize = 10, Foreground = Brushes.Gray, TextAlignment = TextAlignment.Center, Margin = new Thickness(0, 24, 0, 0) });
            dlg.PrintDocument(((IDocumentPaginatorSource)doc).DocumentPaginator, title);
        }
        catch (Exception ex) { LanguageManager.Box(ex.Message, "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Error); }
    }
}
