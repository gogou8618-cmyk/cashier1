using CashierGold.Infrastructure;
using Xunit;

namespace CashierGold.Backup.Tests;

public sealed class RestoreIdentityPolicyTests
{
    [Theory]
    [InlineData("owner", "company-owner", true)]
    [InlineData("OWNER", "another-owner", true)]
    [InlineData("admin", "gold", true)]
    [InlineData("ADMIN", "GOLD", true)]
    [InlineData("admin", "ordinary-admin", false)]
    [InlineData("admin", "gold2", false)]
    [InlineData("branch", "gold", false)]
    [InlineData("manager", "gold", false)]
    [InlineData("", "gold", false)]
    [InlineData("owner", "", true)]
    public void CompanyWideRestoreIdentityIsRestrictedToOwnerOrSystemGoldAdmin(
        string role, string username, bool expected)
    {
        Assert.Equal(expected, RestoreSyncService.IsCompanyWideRestoreIdentity(role, username));
    }
}
