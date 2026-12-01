namespace CashierGold.Mobile;

public partial class DashboardPage : ContentPage
{
    private readonly ApiService _api = new();
    public DashboardPage(string displayName)
    {
        InitializeComponent();
        Welcome.Text = string.IsNullOrWhiteSpace(displayName) ? "نظرة عامة على نشاط متجرك" : $"مرحباً {displayName} • نظرة عامة على نشاط متجرك";
        Loaded += async (_, _) => await LoadAsync();
    }

    async void Refresh_Clicked(object sender, EventArgs e) => await LoadAsync();

    async Task LoadAsync()
    {
        try
        {
            var data = await _api.GetDashboardAsync(App.BranchCode);
            if (data == null) return;
            Sales.Text = data.TodaySales.ToString("N2");
            Invoices.Text = data.TodayInvoices.ToString();
            Products.Text = data.Products.ToString();
            NetSales.Text = data.NetSales.ToString("N2");
            RecentList.ItemsSource = data.RecentSales;
            TopList.ItemsSource = data.TopProducts;
            BuildChart(data.SevenDays);
        }
        catch (Exception ex) { System.Diagnostics.Debug.WriteLine(ex); }
    }

    void BuildChart(List<DaySales> days)
    {
        Chart.Children.Clear();
        var max = Math.Max(1m, days.Count == 0 ? 1m : days.Max(x => x.Total));
        var grid = new Grid { ColumnSpacing = 5, VerticalOptions = LayoutOptions.Fill };
        for (var i = 0; i < Math.Max(days.Count, 1); i++) grid.ColumnDefinitions.Add(new ColumnDefinition(GridLength.Star));
        for (var i = 0; i < days.Count; i++)
        {
            var bar = new BoxView { BackgroundColor = Color.FromArgb("#F6B72E"), VerticalOptions = LayoutOptions.End, HeightRequest = Math.Max(4, (double)(days[i].Total / max) * 130) };
            var label = new Label { Text = days[i].Day, FontSize = 10, TextColor = Color.FromArgb("#8EA7C2"), HorizontalTextAlignment = TextAlignment.Center, VerticalOptions = LayoutOptions.End, Margin = new Thickness(0,0,0,-2) };
            var stack = new VerticalStackLayout { VerticalOptions = LayoutOptions.End, Spacing = 6 };
            stack.Children.Add(bar); stack.Children.Add(label);
            Grid.SetColumn(stack, i); grid.Children.Add(stack);
        }
        Chart.Children.Add(grid);
    }
}
