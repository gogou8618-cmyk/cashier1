using System.Text.Json;
using System.Text.Json.Nodes;
using CashierGold.Core;
using CashierGold.Infrastructure;

namespace CashierGold.App;

static class SyncPayload
{
    /// <summary>Product payload + flag telling the server the edit was made by an Owner-role user (price applies immediately).</summary>
    public static string Product(Product p)
    {
        var obj = JsonSerializer.SerializeToNode(p) as JsonObject ?? new JsonObject();
        obj["OwnerEdit"] = Session.IsOwner;
        return obj.ToJsonString();
    }
}
