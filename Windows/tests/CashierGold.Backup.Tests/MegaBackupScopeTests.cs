using CashierGold.Infrastructure;
using Xunit;

namespace CashierGold.Backup.Tests;

public sealed class MegaBackupScopeTests
{
    [Fact]
    public void DistinctCodesThatNormalizeToSameSlugRemainDistinct()
    {
        var values = new[] { "BR-002", "BR_002", "BR 002", "BR/002", "فرع-٢" };
        var normalized = values.Select(MegaBackupScope.Normalize).ToArray();

        Assert.Equal(values.Length, normalized.Distinct(StringComparer.Ordinal).Count());
        Assert.Equal(MegaBackupScope.Normalize("BR-002"), MegaBackupScope.Normalize("BR-002"));
        Assert.Equal(MegaBackupScope.Normalize("br-002"), MegaBackupScope.Normalize("BR-002"));
    }

    [Fact]
    public void LongAndUnicodeCodesRemainDeterministicAndFilenameSafe()
    {
        var a = MegaBackupScope.Normalize("فرع رئيسي / مخزن شمالي / إصدار طويل جدًا");
        var b = MegaBackupScope.Normalize("فرع رئيسي / مخزن شمالي / إصدار طويل جدًا");

        Assert.Equal(a, b);
        Assert.True(a.Length <= 36);
        Assert.DoesNotContain("/", a);
        Assert.DoesNotContain("\\", a);
    }
    [Fact]
    public void LegacyLookupIsAllowedOnlyForUnambiguousAsciiCodes()
    {
        Assert.True(MegaBackupScope.CanUseLegacy("MAIN"));
        Assert.True(MegaBackupScope.CanUseLegacy("BR002"));
        Assert.False(MegaBackupScope.CanUseLegacy("BR-002"));
        Assert.False(MegaBackupScope.CanUseLegacy("BR_002"));
        Assert.False(MegaBackupScope.CanUseLegacy("فرع002"));
        Assert.False(MegaBackupScope.CanUseLegacy("BRANCH-CODE-THAT-IS-LONGER-THAN-32-CHARS"));
    }

}
