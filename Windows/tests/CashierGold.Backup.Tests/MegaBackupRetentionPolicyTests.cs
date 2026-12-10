using System;
using System.Collections.Generic;
using CashierGold.Infrastructure;
using Xunit;

namespace CashierGold.Backup.Tests;

public sealed class MegaBackupRetentionPolicyTests
{
    private sealed record RemoteBackup(string Id, string Name);

    [Fact]
    public void FileNamesRemainUniqueForUploadsInTheSameSecond()
    {
        var time = new DateTime(2026, 12, 10, 12, 30, 15, DateTimeKind.Utc);
        var first = MegaBackupRetentionPolicy.BuildFileName("MAIN_MAIN_MAIN_", time, "a1b2c3d4");
        var second = MegaBackupRetentionPolicy.BuildFileName("MAIN_MAIN_MAIN_", time, "e5f6a7b8");

        Assert.NotEqual(first, second);
        Assert.EndsWith(".cgba", first, StringComparison.Ordinal);
        Assert.EndsWith(".cgba", second, StringComparison.Ordinal);
    }

    [Fact]
    public void RetentionAlwaysPinsTheExactVerifiedUploadFirst()
    {
        var files = new List<RemoteBackup>
        {
            new("older", "MAIN_MAIN_MAIN_20261210120000.cgba"),
            new("newest-by-name", "MAIN_MAIN_MAIN_20261210130000.cgba"),
            new("uploaded", "MAIN_MAIN_MAIN_20261210110000.cgba")
        };

        var ordered = MegaBackupRetentionPolicy.OrderForRetention(files, "uploaded", x => x.Id, x => x.Name);

        Assert.Equal("uploaded", ordered[0].Id);
    }

    [Fact]
    public void RetentionDoesNothingWhenVerifiedUploadIsMissingFromListing()
    {
        var files = new[] { new RemoteBackup("old", "old.cgba") };

        var ordered = MegaBackupRetentionPolicy.OrderForRetention(files, "missing", x => x.Id, x => x.Name);

        Assert.Empty(ordered);
    }
}
