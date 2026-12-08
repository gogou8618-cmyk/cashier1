using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Globalization;
using System.Windows;
using System.Windows.Controls;
using Microsoft.Data.Sqlite;
using Microsoft.Win32;
using CashierGold.Infrastructure;

namespace CashierGold.App;

public partial class BackupPage : Page
{
    private readonly string dataDir = AppDataPaths.Root;
    private readonly string backupDir;
    private string DbPath => Path.Combine(dataDir, "cashier.db");
    private string CloudUploadStampPath => Path.Combine(dataDir, "r2-last-upload.txt");
    private string ActivityLogPath => Path.Combine(dataDir, "backup-activity.log");
    private string SettingsStampPath => Path.Combine(dataDir, "backup-settings-updated.txt");

    public BackupPage()
    {
        InitializeComponent();
        backupDir = Path.Combine(dataDir, "Backups");
        Directory.CreateDirectory(backupDir);
        ApplyLanguage();
        LoadBackupSettings();
        RefreshStatus();
        LoadActivity();
        Loaded += (_, __) => ApplyResponsiveLayout();
    }

    private void BackupPage_SizeChanged(object sender, SizeChangedEventArgs e) => ApplyResponsiveLayout();

    private void ApplyResponsiveLayout()
    {
        var w = ActualWidth > 0 ? ActualWidth : SystemParameters.WorkArea.Width;
        BackupStatsGrid.Columns = w < 620 ? 1 : (w < 980 ? 2 : 4);

        bool stackPanels = w < 980;
        BackupPanelsCol0.Width = stackPanels ? new GridLength(1, GridUnitType.Star) : new GridLength(1.05, GridUnitType.Star);
        BackupPanelsCol1.Width = stackPanels ? new GridLength(0) : new GridLength(1.15, GridUnitType.Star);
        BackupPanelsCol2.Width = stackPanels ? new GridLength(0) : new GridLength(1.2, GridUnitType.Star);
        Grid.SetRow(BackupSettingsCard, 0); Grid.SetColumn(BackupSettingsCard, 0);
        Grid.SetRow(BackupCloudCard, stackPanels ? 1 : 0); Grid.SetColumn(BackupCloudCard, stackPanels ? 0 : 1);
        Grid.SetRow(BackupActionsCard, stackPanels ? 2 : 0); Grid.SetColumn(BackupActionsCard, stackPanels ? 0 : 2);

        bool stackLower = w < 860;
        BackupLowerCol0.Width = stackLower ? new GridLength(1, GridUnitType.Star) : new GridLength(1.3, GridUnitType.Star);
        BackupLowerCol1.Width = stackLower ? new GridLength(0) : new GridLength(1, GridUnitType.Star);
        Grid.SetRow(BackupActivityCard, 0); Grid.SetColumn(BackupActivityCard, 0);
        Grid.SetRow(BackupExtraCard, stackLower ? 1 : 0); Grid.SetColumn(BackupExtraCard, stackLower ? 0 : 1);
    }

    private void ApplyLanguage()
    {
        bool ar = LanguageManager.IsArabic;
        PageTitle.Text = ar ? "النسخة الاحتياطية" : "Backup & Restore";
        PageDescription.Text = ar ? "نسخ محلية آمنة ورفع مشفر إلى Cloudflare R2 عند إعداد الاتصال." : "Secure local backups and encrypted uploads to Cloudflare R2 once configured.";
        CloudTitle.Text = ar ? "حالة Cloudflare R2" : "Cloudflare R2 status";
        CloudDescription.Text = ar ? "لا تُحفظ المفاتيح داخل البرنامج. رابط Worker ومفتاح الشركة من إعدادات الفروع، ومفتاح تشفير النسخة من متغير Windows؛ وربط Bucket يتم على Worker." : "Keys are not embedded in the app. The Worker URL and company key come from Branch Settings, the archive key comes from a Windows environment variable, and the bucket is bound on the Worker.";
        MegaSetupButton.Content = Icons.Label("info", ar ? "عرض متطلبات الربط" : "View connection requirements", 20);
        UploadCloudButton.Content = Icons.Label("upload", ar ? "رفع نسخة إلى Cloudflare R2 الآن" : "Upload backup to Cloudflare R2 now", 20);
        CloudStatusText.Text = CloudBackupUploader.IsConfigured ? (ar ? "Cloudflare R2: الإعدادات موجودة؛ لم يُختبر الاتصال بعد" : "Cloudflare R2: configured; connectivity not yet tested") : (ar ? "Cloudflare R2: يحتاج إعداد الاتصال" : "Cloudflare R2: setup required");
        LocalTitle.Text = ar ? "النسخ المحلية" : "Local backups";
        LocalDescription.Text = ar ? "يتم الاحتفاظ بآخر نسختين محليًا بعد التحقق من النسخة الجديدة." : "The two latest local backups are retained after validating the new archive.";
        CreateButton.Content = Icons.Label("db", ar ? "إنشاء نسخة الآن" : "Back up now", 20);
        RestoreButton.Content = Icons.Label("refresh", ar ? "استعادة نسخة محلية" : "Restore local backup", 20);
        RestoreCloudButton.Content = Icons.Label("cloud", ar ? "استعادة أحدث نسخة سحابية" : "Restore latest cloud backup", 20);
        RestorePreviousCloudButton.Content = Icons.Label("history", ar ? "استعادة النسخة السحابية السابقة" : "Restore previous cloud backup", 20);
        OpenFolderButton.Content = Icons.Label("store", ar ? "فتح مجلد النسخ" : "Open backup folder", 20);
        SafetyTitle.Text = ar ? "ملاحظات الأمان" : "Security notes";
        SafetyText.Text = ar ? "قبل الاستعادة سيُطلب التأكيد وتُنشأ نسخة أمان من قاعدة البيانات الحالية. النسخ السحابية مشفرة قبل الرفع." : "Restore requires confirmation and creates a safety copy first. Cloud archives are encrypted before upload.";
    }

    private static bool IsAuthorized() => Session.IsLoggedIn &&
        (string.Equals(Session.CurrentUser?.UserName, "gold", StringComparison.OrdinalIgnoreCase) ||
         string.Equals(Session.CurrentUser?.Role, "Owner", StringComparison.OrdinalIgnoreCase) ||
         string.Equals(Session.CurrentUser?.Role, "Admin", StringComparison.OrdinalIgnoreCase));

    private void RequireAuthorization()
    {
        if (IsAuthorized()) return;
        LanguageManager.Box(LanguageManager.T("غير مصرح لك باستخدام النسخ الاحتياطي."), "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Warning);
        throw new UnauthorizedAccessException("Backup access denied.");
    }

    private void Create_Click(object sender, RoutedEventArgs e)
    {
        string? snapshotDb = null;
        string? temp = null;
        try
        {
            RequireAuthorization();
            if (!File.Exists(DbPath)) throw new FileNotFoundException("Database file not found.");
            Directory.CreateDirectory(backupDir);
            // Use SQLite's online backup API instead of copying the live database file.
            // File.Copy fails on Windows while SQLite has the database open and can miss WAL data.
            // Use a unique temp database for every backup attempt. A fixed temp filename can
            // remain locked by another Cashier Gold instance, SQLite pooling, or antivirus scanning.
            var backupId = Guid.NewGuid().ToString("N");
            var snapshotPath = Path.Combine(backupDir, $"cashier.snapshot.{backupId}.tmp.db");
            var tempPath = Path.Combine(backupDir, $"CashierGold_Backup.{backupId}.tmp.zip");
            snapshotDb = snapshotPath;
            temp = tempPath;
            using (var source = new SqliteConnection(new SqliteConnectionStringBuilder
            {
                DataSource = DbPath,
                Mode = SqliteOpenMode.ReadWrite,
                Pooling = false,
                DefaultTimeout = 30
            }.ToString()))
            using (var destination = new SqliteConnection(new SqliteConnectionStringBuilder
            {
                DataSource = snapshotPath,
                Mode = SqliteOpenMode.ReadWriteCreate,
                Pooling = false,
                DefaultTimeout = 30
            }.ToString()))
            {
                source.Open();
                destination.Open();
                source.BackupDatabase(destination);
            }
            using (var validation = new SqliteConnection(new SqliteConnectionStringBuilder
            {
                DataSource = snapshotPath,
                Mode = SqliteOpenMode.ReadOnly,
                Pooling = false,
                DefaultTimeout = 30
            }.ToString()))
            {
                validation.Open();
                using var check = validation.CreateCommand();
                check.CommandText = "PRAGMA integrity_check;";
                var integrity = Convert.ToString(check.ExecuteScalar());
                if (!string.Equals(integrity, "ok", StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("SQLite integrity check failed for the new local backup.");
            }
            var newCounts = BackupContent.ReadCounts(snapshotPath);
            using (var archive = ZipFile.Open(tempPath, ZipArchiveMode.Create))
            {
                archive.CreateEntryFromFile(snapshotPath, "cashier.db", CompressionLevel.Optimal);
                BackupExtras.WriteRedactedSettings(archive, dataDir);
                BackupExtras.AddTo(archive);
                var manifest = archive.CreateEntry("backup-info.txt");
                using var writer = new StreamWriter(manifest.Open());
                writer.WriteLine("Cashier Gold local backup");
                writer.WriteLine($"CreatedAtUtc={DateTime.UtcNow:O}");
                writer.WriteLine($"Machine={Environment.MachineName}");
            }
            using (var check = ZipFile.OpenRead(tempPath))
            {
                var dbEntry = check.GetEntry("cashier.db");
                if (dbEntry == null || dbEntry.Length == 0) throw new InvalidDataException("Backup validation failed.");
            }
            try { File.Delete(snapshotPath); } catch { /* temporary snapshot cleanup is best-effort */ }
            var current = Path.Combine(backupDir, "CashierGold_Current.zip");
            var previous = Path.Combine(backupDir, "CashierGold_Previous.zip");
            // Never let an empty database overwrite a backup that still contains the shop's data.
            if (!newCounts.HasBusinessData && File.Exists(current) && BackupContent.CountsFromZip(current).HasBusinessData)
                throw new InvalidOperationException(LanguageManager.IsArabic
                    ? "قاعدة البيانات الحالية فاضية (مفيهاش منتجات ولا فواتير). لم يتم استبدال النسخة السابقة اللي فيها بيانات."
                    : "The current database is empty (no products or invoices). The previous backup that contains data was NOT replaced.");
            if (File.Exists(current))
            {
                var swap = Path.Combine(backupDir, $"CashierGold_Previous.{Guid.NewGuid():N}.tmp.zip");
                File.Copy(current, swap, true);
                if (File.Exists(previous)) File.Delete(previous);
                File.Move(swap, previous);
            }
            File.Move(tempPath, current, true);
            LogActivity("إنشاء نسخة محلية", "نجاح", "تم إنشاء النسخة والتحقق من سلامتها");
            RefreshStatus(); LoadActivity();
            LanguageManager.Box(LanguageManager.T("تم إنشاء النسخة الاحتياطية والتحقق منها بنجاح."), "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Information);
        }
        catch (Exception ex) { LogActivity("إنشاء نسخة محلية", "فشل", ex.Message); LoadActivity(); LanguageManager.Box((LanguageManager.IsArabic ? "تعذر إنشاء النسخة: " : "Backup failed: ") + ex.Message, "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Error); }
        finally
        {
            try { if (snapshotDb is not null && File.Exists(snapshotDb)) File.Delete(snapshotDb); } catch { }
            try { if (temp is not null && File.Exists(temp)) File.Delete(temp); } catch { }
        }
    }

    private void Restore_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            RequireAuthorization();
            var dlg = new OpenFileDialog { Title = LanguageManager.IsArabic ? "اختيار نسخة احتياطية" : "Select backup", Filter = "Cashier Gold backup (*.zip)|*.zip|All files (*.*)|*.*", InitialDirectory = Directory.Exists(backupDir) ? backupDir : dataDir };
            if (dlg.ShowDialog() != true) return;
            if (LanguageManager.Box(LanguageManager.T("سيتم استبدال بيانات البرنامج الحالية. هل تريد المتابعة؟"), "Cashier Gold", MessageBoxButton.YesNo, MessageBoxImage.Warning) != MessageBoxResult.Yes) return;
            RestoreArchive(dlg.FileName);
        }
        catch (Exception ex) { LanguageManager.Box((LanguageManager.IsArabic ? "تعذر استعادة النسخة: " : "Restore failed: ") + ex.Message, "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Error); }
    }

    private async void RestoreCloud_Click(object sender, RoutedEventArgs e)
        => await RestoreCloudBackupAsync(previous: false);

    private async void RestorePreviousCloud_Click(object sender, RoutedEventArgs e)
        => await RestoreCloudBackupAsync(previous: true);

    private async Task RestoreCloudBackupAsync(bool previous)
    {
        var operation = previous ? "استعادة النسخة السابقة من Cloudflare R2" : "استعادة أحدث نسخة من Cloudflare R2";
        try
        {
            RequireAuthorization();
            var prompt = previous
                ? (LanguageManager.IsArabic ? "سيتم تنزيل النسخة السحابية السابقة واستبدال البيانات الحالية. سيتم حفظ نسخة أمان أولاً. هل تريد المتابعة؟" : "The previous cloud backup will replace current data after a safety backup is created. Continue?")
                : (LanguageManager.IsArabic ? "سيتم تنزيل أحدث نسخة سحابية واستبدال البيانات الحالية. سيتم حفظ نسخة أمان أولاً. هل تريد المتابعة؟" : "The latest cloud backup will replace current data after a safety backup is created. Continue?");
            if (LanguageManager.Box(prompt, "Cashier Gold", MessageBoxButton.YesNo, MessageBoxImage.Warning) != MessageBoxResult.Yes) return;
            RestoreCloudButton.IsEnabled = false;
            RestorePreviousCloudButton.IsEnabled = false;
            CloudStatusText.Text = LanguageManager.IsArabic ? "جارٍ تنزيل النسخة السحابية وفك تشفيرها..." : "Downloading and decrypting cloud backup...";
            var file = previous
                ? await CloudBackupUploader.DownloadPreviousAsync()
                : await CloudBackupUploader.DownloadLatestAsync();
            if (RestoreArchive(file)) LogActivity(operation, "نجاح", "تم تنزيل النسخة والتحقق منها واستعادتها");
            else LogActivity(operation, "ملغاة", "لم يتم استبدال البيانات");
            LoadActivity();
        }
        catch (Exception ex)
        {
            LogActivity(operation, "فشل", ex.Message);
            LanguageManager.Box((LanguageManager.IsArabic ? "فشلت الاستعادة السحابية: " : "Cloud restore failed: ") + ex.Message, "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Error);
            LoadActivity();
        }
        finally { RestoreCloudButton.IsEnabled = true; RestorePreviousCloudButton.IsEnabled = true; RefreshStatus(); }
    }

    private bool RestoreArchive(string backupFile)
    {
        string? tempDb = null;
        string? safetyDb = null;
        bool safetyDbValidated = false;
        try
        {
            using var archive = ZipFile.OpenRead(backupFile);
            var entry = archive.GetEntry("cashier.db") ?? throw new InvalidDataException("The selected file is not a valid Cashier Gold backup.");
            Directory.CreateDirectory(dataDir);
            Directory.CreateDirectory(backupDir);

            // Every restore attempt gets its own temporary database. A fixed filename can
            // remain locked after a failed attempt or by a concurrent scanner/process.
            var restoreToken = Guid.NewGuid().ToString("N");
            tempDb = Path.Combine(dataDir, $"cashier.restore.{restoreToken}.tmp.db");
            using (var input = entry.Open()) using (var output = new FileStream(tempDb, FileMode.CreateNew, FileAccess.Write, FileShare.None)) input.CopyTo(output);
            if (new FileInfo(tempDb).Length == 0) throw new InvalidDataException("The database in this backup is empty.");

            // Validate extracted database before touching the live database.
            using (var validate = new SqliteConnection(new SqliteConnectionStringBuilder
            {
                DataSource = tempDb,
                Mode = SqliteOpenMode.ReadOnly,
                Pooling = false,
                DefaultTimeout = 30
            }.ToString()))
            {
                validate.Open();
                using var checkCmd = validate.CreateCommand();
                checkCmd.CommandText = "PRAGMA integrity_check;";
                var result = Convert.ToString(checkCmd.ExecuteScalar());
                if (!string.Equals(result, "ok", StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("The backup database failed SQLite integrity validation.");
            }

            // Integrity "ok" says nothing about content. Read what is really inside the backup and the current database.
            var ar = LanguageManager.IsArabic;
            var backupCounts = BackupContent.ReadCounts(tempDb);
            var currentCounts = File.Exists(DbPath) ? BackupContent.ReadCounts(DbPath) : default;
            if (!backupCounts.HasBusinessData && currentCounts.HasBusinessData)
                throw new InvalidDataException(ar
                    ? "النسخة دي فاضية (مفيهاش منتجات ولا فواتير) بينما البيانات الحالية فيها بيانات. لم يتم استبدال أي شيء."
                    : "This backup is empty (no products or invoices) while the current data is not. Nothing was replaced.");
            string created = "";
            var infoEntry = archive.GetEntry("backup-info.txt");
            if (infoEntry != null)
            {
                using var infoReader = new StreamReader(infoEntry.Open());
                string? infoLine;
                while ((infoLine = infoReader.ReadLine()) != null)
                    if (infoLine.StartsWith("CreatedAt", StringComparison.Ordinal)) { created = infoLine; break; }
            }
            string Describe(BackupCounts n) => ar
                ? $"منتجات {n.Products} | فواتير {n.Sales} | مشتريات {n.Purchases} | مصروفات {n.Expenses} | شفتات {n.Shifts} | مستخدمين {n.Users}"
                : $"Products {n.Products} | Invoices {n.Sales} | Purchases {n.Purchases} | Expenses {n.Expenses} | Shifts {n.Shifts} | Users {n.Users}";
            var confirmText = (ar ? "النسخة المختارة:\n" : "Selected backup:\n") + Path.GetFileName(backupFile) + (created == "" ? "" : "\n" + created) + "\n" + Describe(backupCounts)
                + "\n\n" + (ar ? "البيانات الحالية:\n" : "Current data:\n") + Describe(currentCounts)
                + "\n\n" + (ar ? "سيتم استبدال البيانات الحالية بالنسخة، وتُحفظ نسخة أمان أولاً. هل تتابع؟" : "Current data will be replaced by this backup (a safety copy is kept first). Continue?");
            if (LanguageManager.Box(confirmText, "Cashier Gold", MessageBoxButton.YesNo, MessageBoxImage.Warning) != MessageBoxResult.Yes) return false;

            // Preserve current data through SQLite's backup API. Pooling must be disabled:
            // Microsoft.Data.Sqlite can otherwise keep the destination DB handle alive after
            // Dispose, making CreateEntryFromFile fail with a Windows sharing violation.
            if (File.Exists(DbPath))
            {
                safetyDb = Path.Combine(backupDir, $"CashierGold_PreRestore_{DateTime.Now:yyyyMMdd_HHmmss}_{restoreToken}.db");
                using (var current = new SqliteConnection(new SqliteConnectionStringBuilder
                {
                    DataSource = DbPath,
                    Mode = SqliteOpenMode.ReadWrite,
                    Pooling = false,
                    DefaultTimeout = 30
                }.ToString()))
                using (var safety = new SqliteConnection(new SqliteConnectionStringBuilder
                {
                    DataSource = safetyDb,
                    Mode = SqliteOpenMode.ReadWriteCreate,
                    Pooling = false,
                    DefaultTimeout = 30
                }.ToString()))
                {
                    current.Open();
                    safety.Open();
                    current.BackupDatabase(safety);
                }

                // Confirm the safety database is complete and readable before archiving it.
                using (var validateSafety = new SqliteConnection(new SqliteConnectionStringBuilder
                {
                    DataSource = safetyDb,
                    Mode = SqliteOpenMode.ReadOnly,
                    Pooling = false,
                    DefaultTimeout = 30
                }.ToString()))
                {
                    validateSafety.Open();
                    using var safetyCheck = validateSafety.CreateCommand();
                    safetyCheck.CommandText = "PRAGMA integrity_check;";
                    var safetyIntegrity = Convert.ToString(safetyCheck.ExecuteScalar());
                    if (!string.Equals(safetyIntegrity, "ok", StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException("The safety copy failed SQLite integrity validation; current data was not replaced.");
                }

                // Keep the verified SQLite safety database as a standalone .db file.
                // Do not reopen/read it through ZipFile.CreateEntryFromFile here: on some
                // Windows systems another SQLite/AV handle can cause a sharing violation
                // even after our local connections have been disposed. The standalone DB
                // is already a complete, integrity-checked recovery point.
                safetyDbValidated = true;
            }

            // SQLite backup APIs handle the database consistently rather than replacing a live file.
            using (var restored = new SqliteConnection(new SqliteConnectionStringBuilder
            {
                DataSource = tempDb,
                Mode = SqliteOpenMode.ReadOnly,
                Pooling = false,
                DefaultTimeout = 30
            }.ToString()))
            using (var live = new SqliteConnection(new SqliteConnectionStringBuilder
            {
                DataSource = DbPath,
                Mode = SqliteOpenMode.ReadWriteCreate,
                Pooling = false,
                DefaultTimeout = 30
            }.ToString()))
            {
                restored.Open();
                live.Open();
                restored.BackupDatabase(live);
            }

            var settingsEntry = archive.GetEntry("settings.json");
            if (settingsEntry != null)
            {
                var settingsPath = Path.Combine(dataDir, "settings.json");
                var settingsTemp = settingsPath + ".restore." + restoreToken + ".tmp";
                using (var input = settingsEntry.Open())
                using (var output = new FileStream(settingsTemp, FileMode.CreateNew, FileAccess.Write, FileShare.None)) input.CopyTo(output);
                // النسخة الاحتياطية محلية غير مشفّرة، فمفتاح المزامنة SyncKey محذوف منها عمدًا؛
                // نحافظ على مفتاح هذا الجهاز الحالي بدل استبداله بقيمة فارغة من النسخة.
                var settingsReady = false;
                try
                {
                    string? currentKey = null;
                    if (File.Exists(settingsPath))
                        currentKey = (System.Text.Json.Nodes.JsonNode.Parse(File.ReadAllText(settingsPath)) as System.Text.Json.Nodes.JsonObject)?["SyncKey"]?.GetValue<string>();
                    var restoredSettings = System.Text.Json.Nodes.JsonNode.Parse(File.ReadAllText(settingsTemp));
                    if (restoredSettings is not System.Text.Json.Nodes.JsonObject restoredObject)
                        throw new InvalidDataException("Backup settings JSON is invalid.");
                    if (!string.IsNullOrWhiteSpace(currentKey))
                        restoredObject["SyncKey"] = currentKey;
                    File.WriteAllText(settingsTemp, restoredObject.ToJsonString());
                    settingsReady = true;
                }
                catch
                {
                    // A failed settings merge must never replace the current file with a
                    // redacted/empty key. The database safety copy remains available.
                }
                if (settingsReady) File.Move(settingsTemp, settingsPath, true);
                else { try { if (File.Exists(settingsTemp)) File.Delete(settingsTemp); } catch { } }
            }
            try { BackupExtras.RestoreFrom(archive, dataDir); } catch { /* الملفات الإضافية لا تُفشل الاستعادة */ }
            // Prove the restore worked: the live database must now hold exactly what the backup held.
            var afterCounts = BackupContent.ReadCounts(DbPath);
            if (afterCounts != backupCounts)
                throw new InvalidDataException(ar
                    ? "فشل التحقق بعد الاستعادة: أرقام قاعدة البيانات لا تطابق النسخة. نسخة الأمان محفوظة في: " + (safetyDb ?? "-")
                    : "Post-restore verification failed: the database does not match the backup. The safety copy is kept at: " + (safetyDb ?? "-"));
            LanguageManager.Box((ar ? "تم استرجاع النسخة والتحقق منها ✓\n" : "Backup restored and verified ✓\n") + Describe(afterCounts)
                + "\n\n" + (ar ? "أغلق البرنامج وافتحه مرة أخرى لإعادة تحميل البيانات." : "Close and reopen the program to reload the data."), "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Information);
            RefreshStatus();
            return true;
        }
        finally
        {
            // Only remove temporary files created by this invocation. Never delete safety ZIPs.
            try { if (tempDb is not null && File.Exists(tempDb)) File.Delete(tempDb); } catch { }
            // Retain a validated pre-restore database permanently as the recovery point.
            // Delete it only when creation/validation failed and it is not a usable backup.
            try { if (!safetyDbValidated && safetyDb is not null && File.Exists(safetyDb)) File.Delete(safetyDb); } catch { }
        }
    }

    private void MegaSetup_Click(object sender, RoutedEventArgs e)
    {
        RequireAuthorization();
        var ar = LanguageManager.IsArabic;
        var message = ar
            ? "لإعداد النسخ السحابي عبر Cloudflare R2:\n1) اضبط Server URL ومفتاح المزامنة الخاص بالشركة من إعدادات الفروع.\n2) أنشئ Bucket في Cloudflare باسم cashier-gold-backups، ثم فعّل ربط BACKUP_BUCKET في إعدادات Worker.\n3) اضبط Worker secret باسم BACKUP_KEY (32 حرفًا عشوائيًا على الأقل) لتشفير النسخ المجدولة كل 15 دقيقة.\n4) اضبط متغير Windows CASHIERGOLD_BACKUP_KEY كمفتاح AES-256 عشوائي بصيغة Base64 (32 بايت).\n5) تأكد أن النسخة المحلية تحتوي بيانات فعلية؛ النسخ الفارغة لا تُرفع ولا تستبدل النسخ السليمة.\n\nيتم تشفير ملف ZIP على الجهاز قبل إرساله، ويحتفظ الخادم بآخر نسختين لكل فرع. لا ترسل مفتاح التشفير أو مفتاح المزامنة لأي شخص."
            : "To configure Cloudflare R2 backups:\n1) Set the company Server URL and sync key in Branch Settings.\n2) Create the Cloudflare bucket named cashier-gold-backups and enable the BACKUP_BUCKET binding on the Worker.\n3) Set the Worker secret BACKUP_KEY to a random value of at least 32 characters for scheduled 15-minute snapshots.\n4) Set CASHIERGOLD_BACKUP_KEY in Windows to a random Base64 AES-256 key (32 bytes).\n5) Ensure the local archive contains real business data; empty backups are rejected and cannot replace good copies.\n\nThe ZIP is encrypted on this PC before upload. The Worker retains the latest two backups per branch. Never share the encryption key or company sync key.";
        LanguageManager.Box(message, "Cashier Gold · Cloudflare R2", MessageBoxButton.OK, MessageBoxImage.Information);
    }
    private async void UploadCloud_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            RequireAuthorization();
            var current = Path.Combine(backupDir, "CashierGold_Current.zip");
            if (!File.Exists(current))
            {
                Create_Click(sender, e);
                if (!File.Exists(current)) return;
            }
            UploadCloudButton.IsEnabled = false;
            CloudStatusText.Text = LanguageManager.IsArabic ? "جارٍ تشفير النسخة ورفعها إلى Cloudflare R2..." : "Encrypting and uploading to Cloudflare R2...";
            await CloudBackupUploader.UploadNowAsync(current);
            File.WriteAllText(CloudUploadStampPath, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss"));
            CloudStatusText.Text = LanguageManager.IsArabic ? "Cloudflare R2: تم الرفع بنجاح" : "Cloudflare R2: upload succeeded";
            LogActivity("رفع مشفر إلى Cloudflare R2", "نجاح", "تم الرفع؛ النسخة المحلية محفوظة");
            LanguageManager.Box(LanguageManager.IsArabic ? "تم رفع النسخة المشفرة إلى Cloudflare R2 بنجاح." : "Encrypted backup uploaded to Cloudflare R2 successfully.", "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Information);
            RefreshStatus(); LoadActivity();
        }
        catch (Exception ex)
        {
            CloudStatusText.Text = LanguageManager.IsArabic ? "Cloudflare R2: لم يكتمل الرفع؛ النسخة المحلية محفوظة" : "Cloudflare R2: upload incomplete; local backup retained";
            LogActivity("رفع مشفر إلى Cloudflare R2", "فشل", ex.Message);
            LanguageManager.Box((LanguageManager.IsArabic ? "فشل رفع النسخة إلى Cloudflare R2. النسخة المحلية لم تُحذف: " : "Cloudflare R2 upload failed. The local backup was retained: ") + ex.Message, "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Error);
        }
        finally { UploadCloudButton.IsEnabled = true; }
    }

    private void OpenFolder_Click(object sender, RoutedEventArgs e)
    {
        try { RequireAuthorization(); Directory.CreateDirectory(backupDir); Process.Start(new ProcessStartInfo("explorer.exe", backupDir) { UseShellExecute = true }); }
        catch (Exception ex) { LanguageManager.Box(ex.Message); }
    }

    private void LogActivity(string operation, string status, string details)
    {
        try
        {
            var user = Session.CurrentUser?.DisplayName ?? Session.CurrentUser?.UserName ?? "Unknown";
            File.AppendAllText(ActivityLogPath, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss}\t{operation}\t{status}\t{user}\t{details.Replace('\t',' ' ).Replace('\r',' ').Replace('\n',' ')}{Environment.NewLine}");
        }
        catch { }
    }

    private void LoadActivity()
    {
        try
        {
            var rows = new List<BackupActivity>();
            if (File.Exists(ActivityLogPath))
                foreach (var line in File.ReadLines(ActivityLogPath).Reverse().Take(100))
                {
                    var p = line.Split('\t');
                    if (p.Length >= 5) rows.Add(new BackupActivity { Timestamp=p[0], Operation=p[1], Status=p[2], User=p[3], Details=p[4] });
                }
            ActivityGrid.ItemsSource = rows;
        }
        catch { ActivityGrid.ItemsSource = Array.Empty<BackupActivity>(); }
    }

    private sealed class BackupActivity
    {
        public string Timestamp { get; set; } = ""; public string Operation { get; set; } = "";
        public string Status { get; set; } = ""; public string User { get; set; } = ""; public string Details { get; set; } = "";
    }

    private void LoadBackupSettings()
    {
        var preferences = BackupPreferences.Load();
        LocalAutoCheck.IsChecked = preferences.LocalAuto;
        CloudAutoCheck.IsChecked = preferences.CloudAuto;
        ScheduleCombo.SelectedIndex = Math.Clamp(preferences.ScheduleIndex, 0, Math.Max(0, ScheduleCombo.Items.Count - 1));
        UnmeteredCheck.IsChecked = preferences.UnmeteredOnly;
        UnmeteredCheck.IsEnabled = false;
        UnmeteredCheck.ToolTip = LanguageManager.IsArabic
            ? "تقييد الرفع حسب نوع الاتصال غير مدعوم في نسخة الاختبار الحالية."
            : "Metered-network detection is not implemented in this test build.";
    }

    private void SaveSettings_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            RequireAuthorization();
            var preferences = new BackupPreferences
            {
                LocalAuto = LocalAutoCheck.IsChecked == true,
                CloudAuto = CloudAutoCheck.IsChecked == true,
                ScheduleIndex = Math.Clamp(ScheduleCombo.SelectedIndex, 0, 3),
                Schedule = (ScheduleCombo.SelectedItem as ComboBoxItem)?.Content?.ToString() ?? "كل 15 دقيقة عند وجود تغييرات + عند تقفيل الشيفت",
                UnmeteredOnly = false
            };
            BackupPreferences.Save(preferences);
            File.WriteAllText(SettingsStampPath, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss"));
            LogActivity("حفظ إعدادات النسخ", "نجاح", "تم حفظ الإعدادات محليًا");
            RefreshStatus(); LoadActivity();
            LanguageManager.Box(LanguageManager.IsArabic ? "تم حفظ إعدادات النسخ الاحتياطي." : "Backup settings saved.", "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Information);
        }
        catch (Exception ex) { LanguageManager.Box(ex.Message, "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Error); }
    }

    private void SignOut_Click(object sender, RoutedEventArgs e)
    {
        RequireAuthorization();
        var ar = LanguageManager.IsArabic;
        var message = CloudBackupUploader.IsConfigured
            ? (ar ? "متغيرات إعداد Cloudflare R2 موجودة. وجودها لا يثبت نجاح الاتصال؛ استخدم رفع نسخة الآن لاختبار الاتصال الفعلي." : "Cloudflare R2 settings are present. This does not prove connectivity; use Upload now to test the live connection.")
            : (ar ? "إعداد Cloudflare R2 غير مكتمل. افتح (عرض متطلبات الربط) لمعرفة المتغيرات المطلوبة." : "Cloudflare R2 is not configured. Open View connection requirements to see the required variables.");
        LanguageManager.Box(message, "Cashier Gold · Cloudflare R2", MessageBoxButton.OK, MessageBoxImage.Information);
    }

    private void RefreshStatus()
    {
        bool ar = LanguageManager.IsArabic;
        var current = Path.Combine(backupDir, "CashierGold_Current.zip");
        var previous = Path.Combine(backupDir, "CashierGold_Previous.zip");
        var currentStamp = File.Exists(current) ? File.GetLastWriteTime(current).ToString("yyyy-MM-dd HH:mm:ss") : (ar ? "غير موجودة" : "Not created");
        var previousStamp = File.Exists(previous) ? File.GetLastWriteTime(previous).ToString("yyyy-MM-dd HH:mm:ss") : (ar ? "غير موجودة" : "Not created");
        var hasUploadStamp = File.Exists(CloudUploadStampPath);
        var uploadStamp = hasUploadStamp ? File.ReadAllText(CloudUploadStampPath).Trim() : (ar ? "لم يتم تسجيل رفع ناجح إلى Cloudflare R2 بعد" : "No successful Cloudflare R2 upload recorded yet");
        var lastUploadVerified = hasUploadStamp && DateTime.TryParseExact(
            uploadStamp, "yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture,
            DateTimeStyles.AssumeLocal, out _);
        var online = System.Net.NetworkInformation.NetworkInterface.GetIsNetworkAvailable();
        var configured = CloudBackupUploader.IsConfigured;
        var profileLabel = Environment.GetEnvironmentVariable("CASHIERGOLD_PROFILE");
        if (string.IsNullOrWhiteSpace(profileLabel)) profileLabel = "MAIN";
        var megaStatus = !configured
            ? (ar ? "الإعداد غير مكتمل" : "Configuration incomplete")
            : lastUploadVerified
                ? (ar ? $"آخر رفع تم التحقق منه بنجاح: {uploadStamp}" : $"Last upload verified successfully: {uploadStamp}")
                : (ar ? "الإعداد موجود؛ لم يُسجل رفع ناجح تم التحقق منه بعد" : "Settings present; no verified successful upload recorded yet");
        StatusText.Text = ar
            ? $"حالة الإنترنت: {(online ? "متصل بالشبكة" : "غير متصل")}\nإعداد Cloudflare R2: {megaStatus}\nملف التعريف: {profileLabel}\nالنسخة المحلية الحالية: {currentStamp}\nالنسخة المحلية السابقة: {previousStamp}\nآخر رفع ناجح مسجل: {uploadStamp}\nمجلد البيانات: {dataDir}\nمجلد النسخ: {backupDir}\nمستخدم الجلسة: {Session.CurrentUser?.DisplayName ?? Session.CurrentUser?.UserName ?? "غير معروف"}"
            : $"Internet: {(online ? "Network available" : "Offline")}\nCloudflare R2 setup: {megaStatus}\nProfile: {profileLabel}\nCurrent local backup: {currentStamp}\nPrevious local backup: {previousStamp}\nLast successful upload recorded: {uploadStamp}\nData root: {dataDir}\nBackup folder: {backupDir}\nSession user: {Session.CurrentUser?.DisplayName ?? Session.CurrentUser?.UserName ?? "Unknown"}";
        CloudStatusText.Text = configured
            ? (ar ? $"Cloudflare R2: الإعدادات موجودة | آخر رفع ناجح: {uploadStamp}" : $"Cloudflare R2: configured | Last successful upload: {uploadStamp}")
            : (ar ? "Cloudflare R2: يحتاج إعداد الاتصال" : "Cloudflare R2: setup required");
        InternetLed.Fill = new System.Windows.Media.SolidColorBrush(online ? System.Windows.Media.Color.FromRgb(34, 197, 94) : System.Windows.Media.Color.FromRgb(239, 68, 68));
        InternetStateText.Foreground = InternetLed.Fill;
        InternetStateText.Text = online ? (ar ? "متصل" : "Online") : (ar ? "غير متصل" : "Offline");
        InternetDetailText.Text = online ? (ar ? "توفر الشبكة لا يؤكد الوصول إلى خدمة النسخ" : "Network availability does not guarantee backup service reachability") : (ar ? "سيبقى النسخ المحلي متاحًا" : "Local backups remain available");
        MegaStateText.Text = configured ? (ar ? "الإعداد موجود" : "Configured") : (ar ? "غير مُعد" : "Not configured");
        MegaDetailText.Text = configured ? (ar ? "يمكن اختبار الاتصال برفع نسخة" : "Test connectivity by uploading a backup") : (ar ? "اضبط متغيرات البيئة المطلوبة" : "Set the required environment variables");
        MegaConnectionResultText.Text = !configured
            ? (ar ? "بيانات الربط غير مكتملة" : "Connection settings are incomplete")
            : lastUploadVerified
                ? (ar ? $"آخر رفع تم التحقق منه: {uploadStamp} — اضغط رفع الآن لاختبار اتصال جديد" : $"Last upload verified: {uploadStamp} — upload now to test a fresh connection")
                : (ar ? "لم يُسجل رفع ناجح تم التحقق منه بعد؛ اضغط رفع الآن لاختبار الاتصال" : "No verified successful upload recorded yet; upload now to test connectivity");
        var profile = Environment.GetEnvironmentVariable("CASHIERGOLD_PROFILE");
        if (string.IsNullOrWhiteSpace(profile)) profile = "MAIN";
        MegaAccountText.Text = ar ? $"مجلد Cloudflare R2: CashierGold-Backups | الملف: {profile}" : $"Cloudflare R2 folder: CashierGold-Backups | Profile: {profile}";
        MegaEncryptionText.Text = ar ? "التشفير: AES-256-GCM قبل الرفع" : "Encryption: AES-256-GCM before upload";
        LocalStateText.Text = File.Exists(current) ? (ar ? "نسخة محلية موجودة" : "Local backup available") : (ar ? "لا توجد نسخة" : "No backup yet");
        LocalDetailText.Text = (ar ? "الحالية: " : "Current: ") + currentStamp;
        SyncStateText.Text = lastUploadVerified ? (ar ? "آخر رفع ناجح تم التحقق منه" : "Last upload verified") : (ar ? "لم يُسجل رفع ناجح تم التحقق منه" : "No verified upload recorded");
        SyncDetailText.Text = (ar ? "آخر رفع: " : "Last upload: ") + uploadStamp;
        BackupPathText.Text = backupDir;
        var fi = new FileInfo(current);
        BackupSizeText.Text = (ar ? "حجم آخر نسخة: " : "Latest backup size: ") + (fi.Exists ? (fi.Length / 1024d / 1024d).ToString("#,##0.##") + " MB" : "—");
        var total = Directory.Exists(backupDir) ? new DirectoryInfo(backupDir).EnumerateFiles().Sum(f => f.Length) : 0L;
        StorageText.Text = (ar ? "حجم ملفات النسخ المحلية: " : "Local backup files: ") + (total / 1024d / 1024d).ToString("#,##0.##") + " MB";
        StorageProgress.Value = Math.Min(100, total / (1024d * 1024d * 1024d) * 100);
        CloudCountText.Text = ar ? "النسخ السحابية: يحتفظ Cloudflare R2 بآخر نسختين مشفرتين لكل ملف تعريف بعد نجاح التحقق" : "Cloud copies: Cloudflare R2 retains the latest two verified encrypted backups per profile";
        SettingsUpdatedText.Text = (ar ? "آخر تحديث للإعدادات: " : "Settings last updated: ") + (File.Exists(SettingsStampPath) ? File.ReadAllText(SettingsStampPath).Trim() : "—");
    }

}
