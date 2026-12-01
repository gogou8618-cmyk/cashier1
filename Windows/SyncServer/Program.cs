using Microsoft.EntityFrameworkCore;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

var builder = WebApplication.CreateBuilder(args);
var provider = builder.Configuration["Database:Provider"]?.Trim().ToLowerInvariant() ?? "sqlite";
if (provider == "sqlserver")
    builder.Services.AddDbContext<SyncDb>(o => o.UseSqlServer(builder.Configuration["Database:ConnectionStrings:Default"] ?? throw new InvalidOperationException("Database:ConnectionStrings:Default is required.")));
else
    builder.Services.AddDbContext<SyncDb>(o => o.UseSqlite(builder.Configuration["Database:ConnectionStrings:Default"] ?? "Data Source=cashiergold-sync.db"));

// Refuse known demo credentials in production. Local development remains easy to run,
// but a publicly reachable sync server must be explicitly configured first.
if (!builder.Environment.IsDevelopment())
{
    var syncKey = builder.Configuration["Security:SyncKey"] ?? "";
    var mobileHash = builder.Configuration["MobileAuth:PasswordHash"] ?? "";
    if (syncKey.Length < 32 || syncKey == "CHANGE-THIS-BEFORE-PRODUCTION")
        throw new InvalidOperationException("Production startup blocked: set Security:SyncKey to a unique secret of at least 32 characters.");
    if (string.Equals(mobileHash, Sha256("admin"), StringComparison.OrdinalIgnoreCase))
        throw new InvalidOperationException("Production startup blocked: replace the default mobile admin password hash.");
}

var app = builder.Build();
using (var scope = app.Services.CreateScope())
    scope.ServiceProvider.GetRequiredService<SyncDb>().Database.EnsureCreated();

app.MapGet("/health", (IConfiguration config) => Results.Ok(new { status = "ok", service = "Cashier Gold Sync", company = config["Company:Code"] ?? "MAIN" }));

app.MapPost("/api/sync/push", async (HttpRequest request, List<SyncEnvelope> events, SyncDb db, IConfiguration config) =>
{
    if (!Authorized(request, config)) return Results.Unauthorized();
    var company = config["Company:Code"] ?? "MAIN";
    if (!string.Equals(request.Headers["X-CashierGold-Company"].FirstOrDefault(), company, StringComparison.OrdinalIgnoreCase))
        return Results.BadRequest(new { error = "Company header does not match this server." });
    if (events.Count > 200) return Results.BadRequest(new { error = "A push batch may contain at most 200 events." });
    if (events.Any(e => e.Payload?.Length > 1_000_000)) return Results.BadRequest(new { error = "An event payload exceeds the 1 MB limit." });
    var accepted = 0;
    var acceptedEventIds = new List<string>();
    foreach (var e in events)
    {
        if (string.IsNullOrWhiteSpace(e.EventId) ||
            string.IsNullOrWhiteSpace(e.BranchCode) ||
            !string.Equals(e.CompanyCode, company, StringComparison.OrdinalIgnoreCase))
            continue;

        // أعد تأكيد الحدث إذا كان محفوظًا بالفعل؛ هذا يجعل إعادة الإرسال آمنة.
        var existing = await db.Events.AnyAsync(x => x.EventId == e.EventId && x.CompanyCode == company);
        if (!existing)
        {
            db.Events.Add(new SyncEvent
            {
                EventId=e.EventId, CompanyCode=e.CompanyCode, DeviceId=e.DeviceId,
                BranchCode=e.BranchCode, EntityType=e.EntityType, Operation=e.Operation,
                Payload=e.Payload, CreatedAt=e.CreatedAt
            });
            accepted++;
        }
        acceptedEventIds.Add(e.EventId);
    }
    await db.SaveChangesAsync();
    return Results.Ok(new { accepted, acceptedEventIds });
});

app.MapGet("/api/sync/pull", async (HttpRequest request, int afterId, string branchCode, SyncDb db, IConfiguration config) =>
{
    if (!Authorized(request, config)) return Results.Unauthorized();
    var company = config["Company:Code"] ?? "MAIN";
    if (!string.Equals(request.Headers["X-CashierGold-Company"].FirstOrDefault(), company, StringComparison.OrdinalIgnoreCase))
        return Results.BadRequest(new { error = "Company header does not match this server." });
    if (afterId < 0 || string.IsNullOrWhiteSpace(branchCode) || branchCode.Length > 64)
        return Results.BadRequest(new { error = "Invalid cursor or branch code." });
    var rows = await db.Events.Where(x => x.Id > afterId && x.CompanyCode == company && x.BranchCode != branchCode).OrderBy(x => x.Id).Take(200).ToListAsync();
    return Results.Ok(new { events = rows.Select(x => new { serverId=x.Id, branchCode=x.BranchCode, @event=new SyncEnvelope { EventId=x.EventId, CompanyCode=x.CompanyCode, DeviceId=x.DeviceId, BranchCode=x.BranchCode, EntityType=x.EntityType, Operation=x.Operation, Payload=x.Payload, CreatedAt=x.CreatedAt } }) });
});

app.MapGet("/api/company/info", (HttpRequest request, IConfiguration config) =>
{
    if (!Authorized(request, config)) return Results.Unauthorized();
    if (!string.Equals(request.Headers["X-CashierGold-Company"].FirstOrDefault(), config["Company:Code"] ?? "MAIN", StringComparison.OrdinalIgnoreCase))
        return Results.BadRequest(new { error = "Company header does not match this server." });
    return Results.Ok(new { code=config["Company:Code"] ?? "MAIN", name=config["Company:Name"] ?? "Cashier Gold" });
});

// Mobile authentication is kept for the existing mobile client.
app.MapPost("/api/mobile/login", (MobileLoginRequest request, IConfiguration config) =>
{
    var expectedUser = config["MobileAuth:Username"] ?? "admin";
    var expectedHash = config["MobileAuth:PasswordHash"] ?? Sha256("admin");
    var ok = string.Equals(request.UserName, expectedUser, StringComparison.OrdinalIgnoreCase)
             && string.Equals(Sha256(request.Password ?? ""), expectedHash, StringComparison.OrdinalIgnoreCase);
    return ok ? Results.Ok(new MobileLoginResponse(true, "تم تسجيل الدخول بنجاح.", expectedUser, "مدير النظام"))
              : Results.Ok(new MobileLoginResponse(false, "اسم المستخدم أو كلمة المرور غير صحيحة.", "", ""));
});

app.MapGet("/api/mobile/summary", async (string branchCode, SyncDb db) =>
{
    var events = await db.Events.Where(x => x.BranchCode == branchCode).OrderBy(x => x.CreatedAt).ToListAsync();
    var sales = new List<SaleProjection>();
    var products = new Dictionary<string, ProductProjection>(StringComparer.OrdinalIgnoreCase);
    foreach (var e in events)
    {
        if (e.EntityType == "Product" && e.Operation == "Upsert") TryReadProduct(e.Payload, products);
        else if (e.EntityType == "Sale" && e.Operation == "Create") { var sale = TryReadSale(e.Payload); if (sale != null) sales.Add(sale); }
    }
    var today = DateTime.Today;
    var todaySales = sales.Where(x => x.CreatedAt.Date == today && !x.IsReturn).ToList();
    var activeSales = sales.Where(x => !x.IsReturn).ToList();
    var recent = activeSales.OrderByDescending(x => x.CreatedAt).Take(5).Select(x => new RecentSaleDto("#" + x.InvoiceNo, x.Total, x.CreatedAt.ToString("HH:mm"))).ToList();
    var top = activeSales.SelectMany(x => x.Items).GroupBy(x => x.Barcode, StringComparer.OrdinalIgnoreCase).Select(g => new TopProductDto(g.First().Name, g.Key, g.Sum(x => x.Quantity))).OrderByDescending(x => x.Quantity).Take(5).ToList();
    var days = Enumerable.Range(0, 7).Select(i => today.AddDays(-6 + i)).Select(d => new DaySalesDto(d.ToString("ddd"), activeSales.Where(x => x.CreatedAt.Date == d.Date).Sum(x => x.Total))).ToList();
    return Results.Ok(new DashboardSummaryDto(todaySales.Sum(x => x.Total), todaySales.Count, products.Count, 0, 0, activeSales.Sum(x => x.Total), days, recent, top));
});

app.Run();

static bool Authorized(HttpRequest request, IConfiguration config)
{
    var expected = config["Security:SyncKey"] ?? "";
    var supplied = request.Headers["X-CashierGold-Key"].FirstOrDefault() ?? "";
    if (string.IsNullOrWhiteSpace(expected)) return false;
    return CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(expected), Encoding.UTF8.GetBytes(supplied));
}
static string Sha256(string value) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value)));
static void TryReadProduct(string payload, Dictionary<string, ProductProjection> products)
{
    try { using var doc = JsonDocument.Parse(payload); var root=doc.RootElement; var barcode=root.TryGetProperty("Barcode",out var b)?b.GetString()??"":""; var name=root.TryGetProperty("Name",out var n)?n.GetString()??"صنف":"صنف"; if(!string.IsNullOrWhiteSpace(barcode)) products[barcode]=new ProductProjection(name,barcode); } catch { }
}
static SaleProjection? TryReadSale(string payload)
{
    try { using var doc=JsonDocument.Parse(payload); var root=doc.RootElement; var sale=root.GetProperty("Sale"); var items=new List<SaleItemProjection>(); if(root.TryGetProperty("Items",out var arr)) foreach(var item in arr.EnumerateArray()){var barcode=item.TryGetProperty("Barcode",out var b)?b.GetString()??"":"";var qty=item.TryGetProperty("Quantity",out var q)?q.GetDecimal():0;items.Add(new SaleItemProjection(barcode,qty,barcode));} var invoice=sale.GetProperty("InvoiceNo").GetString()??"";var total=sale.GetProperty("Total").GetDecimal();var created=sale.GetProperty("CreatedAt").GetDateTime();var isReturn=sale.TryGetProperty("IsReturn",out var r)&&r.GetBoolean();return new SaleProjection(invoice,total,created,isReturn,items); } catch { return null; }
}

record MobileLoginRequest(string UserName,string Password,string BranchCode);
record MobileLoginResponse(bool Ok,string Message,string UserName,string DisplayName);
record DashboardSummaryDto(decimal TodaySales,int TodayInvoices,int Products,int Customers,decimal StockValue,decimal NetSales,List<DaySalesDto> SevenDays,List<RecentSaleDto> RecentSales,List<TopProductDto> TopProducts);
record DaySalesDto(string Day,decimal Total); record RecentSaleDto(string Invoice,decimal Total,string Time); record TopProductDto(string Name,string Barcode,decimal Quantity); record ProductProjection(string Name,string Barcode); record SaleItemProjection(string Barcode,decimal Quantity,string Name); record SaleProjection(string InvoiceNo,decimal Total,DateTime CreatedAt,bool IsReturn,List<SaleItemProjection> Items);

public class SyncDb : DbContext
{
    public SyncDb(DbContextOptions<SyncDb> o):base(o) { }
    public DbSet<SyncEvent> Events => Set<SyncEvent>();
}
public class SyncEvent
{
    public int Id { get; set; }
    public string EventId { get; set; } = "";
    public string CompanyCode { get; set; } = "MAIN";
    public string DeviceId { get; set; } = "";
    public string BranchCode { get; set; } = "";
    public string EntityType { get; set; } = "";
    public string Operation { get; set; } = "";
    public string Payload { get; set; } = "";
    public DateTime CreatedAt { get; set; }
}
public class SyncEnvelope
{
    public string EventId { get; set; } = "";
    public string CompanyCode { get; set; } = "MAIN";
    public string DeviceId { get; set; } = "";
    public string BranchCode { get; set; } = "";
    public string EntityType { get; set; } = "";
    public string Operation { get; set; } = "";
    public string Payload { get; set; } = "";
    public DateTime CreatedAt { get; set; }
}
