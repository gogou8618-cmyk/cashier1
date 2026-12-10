using CashierGold.Infrastructure;
using Xunit;

namespace CashierGold.Backup.Tests;

public sealed class BackupRotationPolicyTests
{
    [Theory]
    [InlineData(false, true, false, true)]
    [InlineData(false, false, true, true)]
    [InlineData(false, true, true, true)]
    [InlineData(false, false, false, false)]
    [InlineData(true, true, true, false)]
    public void EmptySnapshotIsRejectedWhenEitherRollingCopyContainsBusinessData(
        bool newHasData, bool currentHasData, bool previousHasData, bool expected)
    {
        Assert.Equal(expected, BackupRotationPolicy.ShouldRejectNewSnapshot(newHasData, currentHasData, previousHasData));
    }

    [Theory]
    [InlineData(true, true, true, true, 10, 8)]
    [InlineData(true, true, false, true, 10, 0)]
    [InlineData(true, false, true, false, 0, 10)]
    [InlineData(true, false, false, true, 0, 0)]
    [InlineData(false, true, false, false, 10, 0)]
    [InlineData(false, false, true, false, 0, 10)]
    [InlineData(true, true, true, false, 8, 10)]
    public void RotationPreservesTheRicherPreviousCopy(
        bool currentValid, bool currentHasData, bool previousHasData, bool expected,
        long currentRows, long previousRows)
    {
        Assert.Equal(expected, BackupRotationPolicy.ShouldRotateCurrentToPrevious(currentValid, currentHasData, previousHasData, currentRows, previousRows));
    }
}
