using CashierGold.Core;
using System.IO;
using Microsoft.EntityFrameworkCore;

namespace CashierGold.Infrastructure;
public class AppDbContext:DbContext
{
 public DbSet<Company> Companies=>Set<Company>(); public DbSet<DeviceInfo> Devices=>Set<DeviceInfo>(); public DbSet<Branch> Branches=>Set<Branch>(); public DbSet<Warehouse> Warehouses=>Set<Warehouse>(); public DbSet<Category> Categories=>Set<Category>(); public DbSet<Unit> Units=>Set<Unit>(); public DbSet<Product> Products=>Set<Product>(); public DbSet<StockBalance> StockBalances=>Set<StockBalance>(); public DbSet<StockMovement> StockMovements=>Set<StockMovement>(); public DbSet<AppUser> Users=>Set<AppUser>(); public DbSet<Customer> Customers=>Set<Customer>(); public DbSet<Supplier> Suppliers=>Set<Supplier>(); public DbSet<Sale> Sales=>Set<Sale>(); public DbSet<SaleItem> SaleItems=>Set<SaleItem>(); public DbSet<Purchase> Purchases=>Set<Purchase>(); public DbSet<PurchaseItem> PurchaseItems=>Set<PurchaseItem>(); public DbSet<Expense> Expenses=>Set<Expense>(); public DbSet<StockTransfer> StockTransfers=>Set<StockTransfer>(); public DbSet<StockTransferItem> StockTransferItems=>Set<StockTransferItem>(); public DbSet<SyncQueue> SyncQueue=>Set<SyncQueue>(); public DbSet<Shift> Shifts=>Set<Shift>();
 protected override void OnConfiguring(DbContextOptionsBuilder o){var d=AppDataPaths.Root;Directory.CreateDirectory(d);o.UseSqlite($"Data Source={Path.Combine(d,"cashier.db")}");}
 public override int SaveChanges()
 {
  var changed = ChangeTracker.HasChanges();
  var result = base.SaveChanges();
  if (changed) AutomaticLocalBackup.RequestAfterWrite();
  return result;
 }
 public override int SaveChanges(bool acceptAllChangesOnSuccess)
 {
  var changed = ChangeTracker.HasChanges();
  var result = base.SaveChanges(acceptAllChangesOnSuccess);
  if (changed) AutomaticLocalBackup.RequestAfterWrite();
  return result;
 }
 public override async Task<int> SaveChangesAsync(CancellationToken cancellationToken = default)
 {
  var changed = ChangeTracker.HasChanges();
  var result = await base.SaveChangesAsync(cancellationToken);
  if (changed) AutomaticLocalBackup.RequestAfterWrite();
  return result;
 }
 public override async Task<int> SaveChangesAsync(bool acceptAllChangesOnSuccess, CancellationToken cancellationToken = default)
 {
  var changed = ChangeTracker.HasChanges();
  var result = await base.SaveChangesAsync(acceptAllChangesOnSuccess, cancellationToken);
  if (changed) AutomaticLocalBackup.RequestAfterWrite();
  return result;
 }
 protected override void OnModelCreating(ModelBuilder m){
  m.Entity<Company>().HasIndex(x=>x.Code).IsUnique(); m.Entity<DeviceInfo>().HasIndex(x=>x.DeviceId).IsUnique(); m.Entity<Branch>().HasIndex(x=>x.Code).IsUnique(); m.Entity<Product>().HasIndex(x=>x.Barcode); m.Entity<AppUser>().HasIndex(x=>x.UserName).IsUnique(); m.Entity<StockBalance>().HasIndex(x=>new{x.WarehouseId,x.ProductId}).IsUnique();
  // Default records are created by App.EnsureDefaultData so each profile gets its own branch identity.
 }
}
public static class Security{public static string Hash(string s)=>Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(s)));}
