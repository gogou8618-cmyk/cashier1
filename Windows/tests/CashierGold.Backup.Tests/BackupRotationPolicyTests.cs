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
    [InlineData(true, true, true, true)]
    [InlineData(true, true, false, true)]
    [InlineData(true, false, true, false)]
    [InlineData(true, false, false, true)]
    [InlineData(false, true, false, false)]
    [InlineData(false, false, true, false)]
    public void RotationNeverOverwritesTheOnlyDataBearingPreviousCopy(
        bool currentValid, bool currentHasData, bool previousHasData, bool expected)
    {
        Assert.Equal(expected, BackupRotationPolicy.ShouldRotateCurrentToPrevious(currentValid, currentHasData, previousHasData));
    }
}
