namespace CashierGold.Mobile;

public sealed class MobileLoginResponse
{
    public bool Ok { get; set; }
    public string Message { get; set; } = "";
    public string UserName { get; set; } = "";
    public string DisplayName { get; set; } = "";
}

public sealed class DashboardSummary
{
    public decimal TodaySales { get; set; }
    public int TodayInvoices { get; set; }
    public int Products { get; set; }
    public int Customers { get; set; }
    public decimal StockValue { get; set; }
    public decimal NetSales { get; set; }
    public List<DaySales> SevenDays { get; set; } = new();
    public List<RecentSale> RecentSales { get; set; } = new();
    public List<TopProduct> TopProducts { get; set; } = new();
}
public sealed class DaySales { public string Day { get; set; } = ""; public decimal Total { get; set; } }
public sealed class RecentSale { public string Invoice { get; set; } = ""; public decimal Total { get; set; } public string Time { get; set; } = ""; }
public sealed class TopProduct { public string Name { get; set; } = ""; public string Barcode { get; set; } = ""; public decimal Quantity { get; set; } }
