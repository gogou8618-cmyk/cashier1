using System;
using System.IO;
using System.IO.Compression;
using Microsoft.Data.Sqlite;

namespace CashierGold.Infrastructure;

/// <summary>Row counts used to tell a real backup from an empty one. "integrity_check = ok" does NOT mean the database has data.</summary>
public readonly record struct BackupCounts(long Products, long Sales, long Purchases, long Expenses, long Shifts, long Users)
{
    /// <summary>Users always has at least one row (the default admin), so it is not counted as business data.</summary>
    public bool HasBusinessData => Products > 0 || Sales > 0 || Purchases > 0 || Expenses > 0 || Shifts > 0;
    public long BusinessRowCount => Products + Sales + Purchases + Expenses + Shifts;
}

public static class BackupRotationPolicy
{
    public static bool ShouldRejectNewSnapshot(bool newHasBusinessData, bool currentHasBusinessData, bool previousHasBusinessData) =>
        !newHasBusinessData && (currentHasBusinessData || previousHasBusinessData);

    public static bool ShouldRotateCurrentToPrevious(
        bool currentArchiveIsValid, bool currentHasBusinessData, bool previousHasBusinessData,
        long currentBusinessRows, long previousBusinessRows)
    {
        if (!currentArchiveIsValid) return false;
        if (!currentHasBusinessData && previousHasBusinessData) return false;
        // Do not replace a richer Previous copy with a smaller Current copy.
        if (currentHasBusinessData && previousHasBusinessData && previousBusinessRows > currentBusinessRows) return false;
        return currentHasBusinessData || !previousHasBusinessData;
    }
}

public static class BackupContent
{
    public static BackupCounts ReadCounts(string dbPath)
    {
        using var c = new SqliteConnection(new SqliteConnectionStringBuilder
        {
            DataSource = dbPath,
            Mode = SqliteOpenMode.ReadOnly,
            Pooling = false,
            DefaultTimeout = 30
        }.ToString());
        c.Open();
        return new BackupCounts(Count(c, "Products"), Count(c, "Sales"), Count(c, "Purchases"), Count(c, "Expenses"), Count(c, "Shifts"), Count(c, "Users"));
    }

    // A missing table counts as 0, so a file that is not a Cashier Gold database is treated as empty.
    private static long Count(SqliteConnection c, string table)
    {
        try
        {
            using var cmd = c.CreateCommand();
            cmd.CommandText = "SELECT COUNT(*) FROM \"" + table + "\"";
            return Convert.ToInt64(cmd.ExecuteScalar());
        }
        catch (SqliteException) { return 0; }
    }

    public static BackupCounts CountsFromZip(string zipPath)
    {
        var tmp = Path.Combine(Path.GetTempPath(), "cg-count-" + Guid.NewGuid().ToString("N") + ".db");
        try
        {
            using (var zip = ZipFile.OpenRead(zipPath))
            {
                var entry = zip.GetEntry("cashier.db") ?? throw new InvalidDataException("cashier.db is missing from the backup.");
                using var input = entry.Open();
                using var output = File.Create(tmp);
                input.CopyTo(output);
            }
            return ReadCounts(tmp);
        }
        finally
        {
            foreach (var p in new[] { tmp, tmp + "-wal", tmp + "-shm" })
            {
                try { if (File.Exists(p)) File.Delete(p); } catch { }
            }
        }
    }
}
