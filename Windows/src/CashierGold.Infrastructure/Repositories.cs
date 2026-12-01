using CashierGold.Core;
using Microsoft.EntityFrameworkCore;
using System.Text.Json;
namespace CashierGold.Infrastructure;
public class ProductRepository
{
 public List<Product> Search(string text){using var db=new AppDbContext();return db.Products.Where(p=>p.IsActive&&(text==""||p.Name.Contains(text)||p.Barcode.Contains(text)||p.Sku.Contains(text))).OrderBy(p=>p.Name).ToList();}
 public void Add(Product p){using var db=new AppDbContext();db.Products.Add(p);db.SaveChanges();db.SyncQueue.Add(new SyncQueue{EntityType="Product",EntityId=p.Id,Operation="Upsert",Payload=JsonSerializer.Serialize(p)});db.SaveChanges();}
}
public class DashboardRepository
{
    public (decimal sales,int products,int branches) Get()
    {
        using var db=new AppDbContext();
        var today=DateTime.Today;
        var sales=db.Sales.Where(x=>x.CreatedAt>=today&&!x.IsReturn).Select(x=>x.Total).ToList().Sum();
        var products=db.Products.Count(x=>x.IsActive);
        var branches=db.Branches.Count(x=>x.IsActive);
        return (sales,products,branches);
    }
}
