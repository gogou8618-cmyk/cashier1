using System.Diagnostics;
using System.Collections.Generic;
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
    private string CloudUploadStampPath => Path.Combine(dataDir, "mega-last-upload.txt");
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
        PageDescription.Text = ar ? "نسخ محلية آمنة ورفع مشفر إلى MEGA عند إعداد الحساب." : "Secure local backups and encrypted uploads to MEGA once the account is configured.";
        CloudTitle.Text = ar ? "حالة MEGA" : "MEGA status";
        CloudDescription.Text = ar ? "لا تُحفظ الأسرار داخل البرنامج. بيانات حساب MEGA ومفتاح التشفير تُقرأ من متغيرات بيئة Windows فقط." : "Secrets are not embedded in the app. The MEGA account and the archive encryption key come from Windows environment variables only.";
        MegaSetupButton.Content = Icons.Label("info", ar ? "عرض متطلبات الربط" : "View connection requirements", 20);
        UploadCloudButton.Content = Icons.Label("upload", ar ? "رفع نسخة إلى MEGA الآن" : "Upload backup to MEGA now", 20);
        CloudStatusText.Text = MegaBackupUploader.IsConfigured ? (ar ? "MEGA: الإعدادات موجودة؛ لم يُختبر الاتصال بعد" : "MEGA: configured; connectivity not yet tested") : (ar ? "MEGA: يحتاج إعداد الحساب" : "MEGA: account setup required");
        LocalTitle.Text = ar ? "النسخ المحلية" : "Local backups";
        LocalDescription.Text = ar ? "يتم الاحتفاظ بآخر نسختين محليًا بعد التحقق من النسخة الجديدة." : "The two latest local backups are retained after validating the new archive.";
        CreateButton.Content = Icons.Label("db", ar ? "إنشاء نسخة الآن" : "Back up now", 20);
        RestoreButton.Content = Icons.Label("refresh", ar ? "استعادة نسخة محلية" : "Restore local backup", 20);
        RestoreCloudButton.Content = Icons.Label("cloud", ar ? "استعادة أحدث نسخة سحابية" : "Restore latest cloud backup", 20);
        OpenFolderButton.Content = Icons.Label("store", ar ? "فتح مجلد النسخ" : "Open backup folder", 20);
        SafetyTitle.Text = ar ? "ملاحظات الأمان" : "Security notes";
        SafetyText.Text = ar ? "قبل الاستعادة سيُطلب التأكيد وتُنشأ نسخة أمان من قاعدة البيانات الحالية. النسخ السحابية مشفرة قبل الرفع." : "Restore requires confirmation and creates a safety copy first. Cloud archives are encrypted before upload.";
    }

    private static bool IsAuthorized() => Session.IsLoggedIn && Session.IsGoldAdmin;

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
            // D1 (third external review): this manual path used to rotate Current -> Previous
            // unconditionally, with no call to BackupRotationPolicy.ShouldRotateCurrentToPrevious
            // the way AutomaticLocalBackup.cs already does. The guard above only protects against a
            // genuinely EMPTY new snapshot; it never checked whether Current.zip ITSELF was still
            // valid/richer-or-equal to Previous.zip before using it to overwrite Previous. Mirror
            // AutomaticLocalBackup's exact policy check here too, so a corrupt/stale/thinner Current
            // can never silently displace a still-good Previous (see README_MEGA_BACKUP_TEST.md).
            // بند 11 (مراجعة خارجية رابعة): "صالح" هنا لازم يشمل IsValidSchema كمان، مش بس إن
            // الملف اتفتح كـzip بنجاح - وإلا ملف فاسد الجداول ممكن "يفوز" في مقارنة BusinessRowCount.
            bool currentIsValid; BackupCounts currentCounts = default;
            try { currentIsValid = File.Exists(current); currentCounts = currentIsValid ? BackupContent.CountsFromZip(current) : default; currentIsValid = currentIsValid && currentCounts.IsValidSchema; }
            catch { currentIsValid = false; }
            bool previousIsValid; BackupCounts previousCounts = default;
            try { previousIsValid = File.Exists(previous); previousCounts = previousIsValid ? BackupContent.CountsFromZip(previous) : default; previousIsValid = previousIsValid && previousCounts.IsValidSchema; }
            catch { previousIsValid = false; }
            var currentHasData = currentIsValid && currentCounts.HasBusinessData;
            var previousHasData = previousIsValid && previousCounts.HasBusinessData;
            if (File.Exists(current) && BackupRotationPolicy.ShouldRotateCurrentToPrevious(
                currentIsValid, currentHasData, previousHasData,
                currentCounts.BusinessRowCount, previousCounts.BusinessRowCount))
            {
                var swap = Path.Combine(backupDir, $"CashierGold_Previous.{Guid.NewGuid():N}.tmp.zip");
                File.Copy(current, swap, true);
                if (File.Exists(previous)) File.Delete(previous);
                File.Move(swap, previous);
            }
            File.Move(tempPath, current, true);
            // Keep the managed-extras manifest in sync with manual backups too, the same way
            // AutomaticLocalBackup does after every snapshot — otherwise a manual backup's
            // "extra files" never get tracked for later stale-file cleanup on restore.
            try { BackupExtras.RecordManagedFilesFromArchive(current, dataDir); }
            catch (Exception manifestError) { LogActivity("تحديث سجل ملفات النسخة اليدوية", "تحذير", manifestError.Message); }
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

    private async void Restore_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            RequireAuthorization();
            var dlg = new OpenFileDialog { Title = LanguageManager.IsArabic ? "اختيار نسخة احتياطية" : "Select backup", Filter = "Cashier Gold backup (*.zip)|*.zip|All files (*.*)|*.*", InitialDirectory = Directory.Exists(backupDir) ? backupDir : dataDir };
            if (dlg.ShowDialog() != true) return;
            if (LanguageManager.Box(LanguageManager.T("سيتم استبدال بيانات البرنامج الحالية. هل تريد المتابعة؟"), "Cashier Gold", MessageBoxButton.YesNo, MessageBoxImage.Warning) != MessageBoxResult.Yes) return;
            if (RestoreArchive(dlg.FileName)) await RepublishRestoredDataAsync("استعادة نسخة محلية");
        }
        catch (Exception ex) { LanguageManager.Box((LanguageManager.IsArabic ? "تعذر استعادة النسخة: " : "Restore failed: ") + ex.Message, "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Error); }
    }

    private async void RestoreCloud_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            RequireAuthorization();
            if (LanguageManager.Box(LanguageManager.IsArabic ? "سيتم تنزيل أحدث نسخة سحابية واستبدال البيانات الحالية. سيتم حفظ نسخة أمان أولاً. هل تريد المتابعة؟" : "The latest cloud backup will replace current data after a safety backup is created. Continue?", "Cashier Gold", MessageBoxButton.YesNo, MessageBoxImage.Warning) != MessageBoxResult.Yes) return;
            RestoreCloudButton.IsEnabled = false;
            CloudStatusText.Text = LanguageManager.IsArabic ? "جارٍ تنزيل النسخة السحابية من MEGA وفك تشفيرها..." : "Downloading and decrypting the MEGA backup...";
            var file = await MegaBackupUploader.DownloadLatestAsync();
            if (RestoreArchive(file))
            {
                LogActivity("استعادة من MEGA", "نجاح", "تم تنزيل النسخة والتحقق منها واستعادتها محليًا");
                await RepublishRestoredDataAsync("استعادة من MEGA");
            }
            else LogActivity("استعادة من MEGA", "ملغاة", "لم يتم استبدال البيانات");
            LoadActivity();
        }
        catch (Exception ex)
        {
            LogActivity("استعادة من MEGA", "فشل", ex.Message);
            LanguageManager.Box((LanguageManager.IsArabic ? "فشلت الاستعادة السحابية: " : "Cloud restore failed: ") + ex.Message, "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Error);
            LoadActivity();
        }
        finally { RestoreCloudButton.IsEnabled = true; RefreshStatus(); }
    }

    private async Task RepublishRestoredDataAsync(string source)
    {
        try
        {
            CloudStatusText.Text = LanguageManager.IsArabic
                ? "تمت الاستعادة محليًا. جارٍ إعادة إرسال البيانات إلى الخادم لتظهر على الموبايل..."
                : "Local restore completed. Re-publishing restored data to the server for mobile...";
            var result = await new RestoreSyncService().RepublishAfterRestoreAsync();
            LogActivity("إعادة مزامنة بعد " + source, result.ok ? "نجاح" : "تحذير", result.message);
            LanguageManager.Box(result.message, "Cashier Gold", MessageBoxButton.OK,
                result.ok ? MessageBoxImage.Information : MessageBoxImage.Warning);
        }
        catch (Exception ex)
        {
            var message = "تمت الاستعادة محليًا، لكن تعذرت إعادة المزامنة تلقائيًا: " + ex.Message
                + "\nيمكن إعادة المحاولة من زر المزامنة بعد التأكد من اتصال الخادم.";
            LogActivity("إعادة مزامنة بعد " + source, "فشل", ex.Message);
            LanguageManager.Box(message, "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Warning);
        }
        finally { RefreshStatus(); LoadActivity(); }
    }

    private bool RestoreArchive(string backupFile)
    {
        string? tempDb = null;
        string? safetyDb = null;
        string? settingsTemp = null;
        string? settingsPath = null;
        string? settingsSafety = null;
        bool settingsExistedBeforeRestore = false;
        bool databaseExistedBeforeRestore = File.Exists(DbPath);
        bool databaseReplaced = false;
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
            // بند 11 (مراجعة خارجية رابعة، موحَّدة): integrity_check = ok بيأكد إن ملف SQLite سليم
            // فنيًا، لكن مش إنه فعلًا قاعدة بيانات Cashier Gold. ملف SQLite عشوائي تاني ممكن يعدي
            // integrity_check بسهولة. نرفضه هنا صراحة قبل أي استبدال.
            if (!backupCounts.IsValidSchema)
                throw new InvalidDataException(ar
                    ? "هذا الملف ليس نسخة احتياطية من Cashier Gold (الجداول الأساسية غير موجودة). لم يتم استبدال أي شيء."
                    : "This file is not a Cashier Gold backup (core tables are missing). Nothing was replaced.");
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
            // بند 11: أضيفت أرقام العملاء/الموردين/أرصدة المخزون هنا فقط كنص توضيحي إضافي (بدون أي
            // تغيير في تصميم أو تخطيط الشاشة) عشان صاحب الشركة يقدر يتأكد بعينه إن النسخة فعلًا
            // شاملة، مش بس منتجات وفواتير.
            string Describe(BackupCounts n) => ar
                ? $"منتجات {n.Products} | فواتير {n.Sales} | مشتريات {n.Purchases} | مصروفات {n.Expenses} | شفتات {n.Shifts} | مستخدمين {n.Users} | عملاء {n.Customers} | موردين {n.Suppliers} | أرصدة مخزون {n.StockBalances}"
                : $"Products {n.Products} | Invoices {n.Sales} | Purchases {n.Purchases} | Expenses {n.Expenses} | Shifts {n.Shifts} | Users {n.Users} | Customers {n.Customers} | Suppliers {n.Suppliers} | Stock balances {n.StockBalances}";
            var confirmText = (ar ? "النسخة المختارة:\n" : "Selected backup:\n") + Path.GetFileName(backupFile) + (created == "" ? "" : "\n" + created) + "\n" + Describe(backupCounts)
                + "\n\n" + (ar ? "البيانات الحالية:\n" : "Current data:\n") + Describe(currentCounts)
                + "\n\n" + (ar ? "سيتم استبدال البيانات الحالية بالنسخة، وتُحفظ نسخة أمان أولاً. هل تتابع؟" : "Current data will be replaced by this backup (a safety copy is kept first). Continue?");
            if (LanguageManager.Box(confirmText, "Cashier Gold", MessageBoxButton.YesNo, MessageBoxImage.Warning) != MessageBoxResult.Yes) return false;

            // Prepare settings restore before replacing the live database. The backup deliberately
            // redacts SyncKey, so merge the current device key into the parsed backup settings.
            var settingsEntry = archive.GetEntry("settings.json");
            if (settingsEntry != null)
            {
                settingsPath = Path.Combine(dataDir, "settings.json");
                settingsTemp = settingsPath + ".restore." + restoreToken + ".tmp";
                using (var input = settingsEntry.Open())
                using (var output = new FileStream(settingsTemp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                    input.CopyTo(output);

                try
                {
                    var backupSettings = System.Text.Json.Nodes.JsonNode.Parse(File.ReadAllText(settingsTemp)) as System.Text.Json.Nodes.JsonObject
                        ?? throw new InvalidDataException("Backup settings file is not a valid JSON object.");
                    System.Text.Json.Nodes.JsonNode? currentSyncKey = null;
                    if (File.Exists(settingsPath))
                    {
                        var currentSettings = System.Text.Json.Nodes.JsonNode.Parse(File.ReadAllText(settingsPath)) as System.Text.Json.Nodes.JsonObject
                            ?? throw new InvalidDataException("Current settings file is unreadable; restore stopped before changing the database.");
                        currentSyncKey = currentSettings["SyncKey"]?.DeepClone();
                    }
                    backupSettings["SyncKey"] = currentSyncKey ?? System.Text.Json.Nodes.JsonValue.Create("");
                    File.WriteAllText(settingsTemp, backupSettings.ToJsonString());
                }
                catch
                {
                    try { if (settingsTemp != null && File.Exists(settingsTemp)) File.Delete(settingsTemp); } catch { }
                    settingsTemp = null;
                    throw;
                }
            }

            // Preserve the current settings file as a second recovery point before changing either resource.
            if (settingsPath is not null)
            {
                settingsExistedBeforeRestore = File.Exists(settingsPath);
                if (settingsExistedBeforeRestore)
                {
                    settingsSafety = settingsPath + ".pre-restore." + restoreToken + ".bak";
                    File.Copy(settingsPath, settingsSafety, false);
                }
            }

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
            // If the backup API itself fails part-way through, restore the pre-restore safety copy.
            try
            {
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
                databaseReplaced = true;
            }
            catch (Exception replaceError)
            {
                try
                {
                    if (databaseExistedBeforeRestore && safetyDbValidated && safetyDb is not null)
                    {
                        using var safetySource = new SqliteConnection(new SqliteConnectionStringBuilder
                        {
                            DataSource = safetyDb, Mode = SqliteOpenMode.ReadOnly, Pooling = false, DefaultTimeout = 30
                        }.ToString());
                        using var liveRollback = new SqliteConnection(new SqliteConnectionStringBuilder
                        {
                            DataSource = DbPath, Mode = SqliteOpenMode.ReadWriteCreate, Pooling = false, DefaultTimeout = 30
                        }.ToString());
                        safetySource.Open();
                        liveRollback.Open();
                        safetySource.BackupDatabase(liveRollback);
                    }
                    else if (!databaseExistedBeforeRestore)
                    {
                        foreach (var path in new[] { DbPath, DbPath + "-wal", DbPath + "-shm" })
                            try { if (File.Exists(path)) File.Delete(path); } catch { }
                    }
                }
                catch (Exception rollbackError)
                {
                    throw new AggregateException("Database restore failed and rollback also failed. The pre-restore safety database was retained.",
                        replaceError, rollbackError);
                }
                throw new InvalidOperationException("Database restore failed; the original database was restored from the safety copy.", replaceError);
            }

            // Verify the live database before applying settings or optional files.
            var afterCounts = BackupContent.ReadCounts(DbPath);
            if (afterCounts != backupCounts)
            {
                if (safetyDbValidated && safetyDb is not null)
                {
                    using var safetySource = new SqliteConnection(new SqliteConnectionStringBuilder
                    {
                        DataSource = safetyDb, Mode = SqliteOpenMode.ReadOnly, Pooling = false, DefaultTimeout = 30
                    }.ToString());
                    using var liveRollback = new SqliteConnection(new SqliteConnectionStringBuilder
                    {
                        DataSource = DbPath, Mode = SqliteOpenMode.ReadWrite, Pooling = false, DefaultTimeout = 30
                    }.ToString());
                    safetySource.Open();
                    liveRollback.Open();
                    safetySource.BackupDatabase(liveRollback);
                }
                throw new InvalidDataException(ar
                    ? "فشل التحقق بعد الاستعادة؛ تمت إعادة قاعدة البيانات الحالية من نسخة الأمان: " + (safetyDb ?? "-")
                    : "Post-restore verification failed; the current database was rolled back from the safety copy: " + (safetyDb ?? "-"));
            }

            if (settingsTemp is not null && settingsPath is not null)
            {
                try
                {
                    File.Move(settingsTemp, settingsPath, true);
                    settingsTemp = null;
                }
                catch (Exception settingsError)
                {
                    // The database was already replaced. Roll both resources back together
                    // so a settings-file failure cannot leave mismatched company/device state.
                    Exception? databaseRollbackError = null;
                    Exception? settingsRollbackError = null;
                    try
                    {
                        if (databaseReplaced && safetyDbValidated && safetyDb is not null)
                        {
                            using var safetySource = new SqliteConnection(new SqliteConnectionStringBuilder
                            {
                                DataSource = safetyDb, Mode = SqliteOpenMode.ReadOnly, Pooling = false, DefaultTimeout = 30
                            }.ToString());
                            using var liveRollback = new SqliteConnection(new SqliteConnectionStringBuilder
                            {
                                DataSource = DbPath, Mode = SqliteOpenMode.ReadWrite, Pooling = false, DefaultTimeout = 30
                            }.ToString());
                            safetySource.Open();
                            liveRollback.Open();
                            safetySource.BackupDatabase(liveRollback);
                        }
                    }
                    catch (Exception ex) { databaseRollbackError = ex; }
                    try
                    {
                        if (settingsExistedBeforeRestore && settingsSafety is not null && File.Exists(settingsSafety))
                            File.Copy(settingsSafety, settingsPath, true);
                        else if (!settingsExistedBeforeRestore && File.Exists(settingsPath))
                            File.Delete(settingsPath);
                    }
                    catch (Exception ex) { settingsRollbackError = ex; }

                    if (databaseRollbackError is not null || settingsRollbackError is not null)
                    {
                        var rollbackErrors = new List<Exception> { settingsError };
                        if (databaseRollbackError is not null) rollbackErrors.Add(databaseRollbackError);
                        if (settingsRollbackError is not null) rollbackErrors.Add(settingsRollbackError);
                        throw new AggregateException("Restore settings failed and one or more rollback operations also failed. Recovery files were retained.", rollbackErrors);
                    }
                    throw new InvalidOperationException("Restore settings failed. The original database and settings were rolled back.", settingsError);
                }
            }
            int restoredExtraFiles;
            try
            {
                restoredExtraFiles = BackupExtras.RestoreFrom(archive, dataDir);
            }
            catch (Exception extrasError)
            {
                // Extra files, database, and settings form one restore operation.
                // If any extra file cannot be restored, roll the database and settings back too.
                Exception? databaseRollbackError = null;
                Exception? settingsRollbackError = null;
                try
                {
                    if (databaseReplaced && databaseExistedBeforeRestore && safetyDbValidated && safetyDb is not null)
                    {
                        using var safetySource = new SqliteConnection(new SqliteConnectionStringBuilder
                        {
                            DataSource = safetyDb, Mode = SqliteOpenMode.ReadOnly, Pooling = false, DefaultTimeout = 30
                        }.ToString());
                        using var liveRollback = new SqliteConnection(new SqliteConnectionStringBuilder
                        {
                            DataSource = DbPath, Mode = SqliteOpenMode.ReadWrite, Pooling = false, DefaultTimeout = 30
                        }.ToString());
                        safetySource.Open();
                        liveRollback.Open();
                        safetySource.BackupDatabase(liveRollback);
                    }
                    else if (!databaseExistedBeforeRestore)
                    {
                        foreach (var path in new[] { DbPath, DbPath + "-wal", DbPath + "-shm" })
                            try { if (File.Exists(path)) File.Delete(path); } catch { }
                    }
                }
                catch (Exception ex) { databaseRollbackError = ex; }

                try
                {
                    if (settingsPath is not null)
                    {
                        if (settingsExistedBeforeRestore && settingsSafety is not null && File.Exists(settingsSafety))
                            File.Copy(settingsSafety, settingsPath, true);
                        else if (!settingsExistedBeforeRestore && File.Exists(settingsPath))
                            File.Delete(settingsPath);
                    }
                }
                catch (Exception ex) { settingsRollbackError = ex; }

                if (databaseRollbackError is not null || settingsRollbackError is not null)
                {
                    var rollbackErrors = new List<Exception> { extrasError };
                    if (databaseRollbackError is not null) rollbackErrors.Add(databaseRollbackError);
                    if (settingsRollbackError is not null) rollbackErrors.Add(settingsRollbackError);
                    throw new AggregateException("Extra-file restore failed and one or more database/settings rollback operations also failed. Recovery files were retained.", rollbackErrors);
                }
                throw new InvalidOperationException("Extra-file restore failed. The original database and settings were rolled back.", extrasError);
            }

            RestoreSyncService.MarkPending();
            LanguageManager.Box((ar ? "تم استرجاع النسخة والتحقق منها ✓\n" : "Backup restored and verified ✓\n") + Describe(afterCounts)
                + (ar ? $"\nالملفات الإضافية المستعادة: {restoredExtraFiles}" : $"\nAdditional files restored: {restoredExtraFiles}")
                + "\n\n" + (ar ? "أغلق البرنامج وافتحه مرة أخرى لإعادة تحميل البيانات." : "Close and reopen the program to reload the data."), "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Information);
            RefreshStatus();
            return true;
        }
        finally
        {
            // Only remove temporary files created by this invocation. Never delete safety ZIPs.
            try { if (tempDb is not null && File.Exists(tempDb)) File.Delete(tempDb); } catch { }
            try { if (settingsTemp is not null && File.Exists(settingsTemp)) File.Delete(settingsTemp); } catch { }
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
            ? "لإعداد النسخ السحابي، اضبط متغيرات بيئة Windows التالية (من إعدادات النظام، وليس داخل الكود أو ملف EXE):\nCASHIERGOLD_MEGA_EMAIL (بريد حساب MEGA)\nCASHIERGOLD_MEGA_PASSWORD (كلمة مرور حساب MEGA)\nCASHIERGOLD_BACKUP_KEY (مفتاح AES-256 بصيغة Base64، يجب أن يكون 32 بايت)\n\nيستخدم البرنامج مجلد النسخ الاحتياطي الموجود مسبقًا في حساب MEGA، ولا ينشئ مجلدًا بديلًا. إذا تعذر العثور على المجلد، يتوقف الرفع وتظل النسخة المحلية محفوظة. التشفير يتم على هذا الجهاز قبل الإرسال، ولا يصل إلى MEGA سوى الملف المشفر. لا تشارك كلمة المرور أو مفتاح التشفير مع أي شخص."
            : "To configure cloud backups, set the following Windows environment variables (from System Settings, never inside the source code or the EXE):\nCASHIERGOLD_MEGA_EMAIL (MEGA account email)\nCASHIERGOLD_MEGA_PASSWORD (MEGA account password)\nCASHIERGOLD_BACKUP_KEY (Base64 AES-256 key, exactly 32 bytes)\n\nThe uploader reuses the existing MEGA backup folder and never creates a replacement folder. If the folder cannot be found, the upload stops and the local backup remains safe. Encryption happens on this PC before upload; only the encrypted file reaches MEGA. Never share the password or encryption key.";
        LanguageManager.Box(message, "Cashier Gold · MEGA", MessageBoxButton.OK, MessageBoxImage.Information);
    }

    private async void UploadCloud_Click(object sender, RoutedEventArgs e)
    {
        // Disable immediately and update the visible status before any database or archive work.
        // Snapshot creation used to run synchronously on the WPF UI thread, making the page
        // appear frozen and leaving the user with no visible indication that upload had started.
        UploadCloudButton.IsEnabled = false;
        CloudStatusText.Text = LanguageManager.IsArabic ? "جارٍ تجهيز نسخة حديثة للرفع..." : "Preparing a fresh backup for upload...";
        StatusText.Text = CloudStatusText.Text;
        try
        {
            RequireAuthorization();

            // Create the snapshot off the UI thread so progress and error messages remain visible.
            var freshArchive = await System.Threading.Tasks.Task.Run(
                () => AutomaticLocalBackup.TryCreateForManualUpload());

            if (string.IsNullOrWhiteSpace(freshArchive) || !File.Exists(freshArchive))
                throw new InvalidOperationException(LanguageManager.IsArabic ? "تعذر إنشاء نسخة حديثة للرفع. راجع سجل نشاط النسخ الاحتياطي لمعرفة السبب." : "Could not create a fresh backup for upload. Check the backup activity log for details.");

            CloudStatusText.Text = LanguageManager.IsArabic ? "تم تجهيز النسخة. جارٍ الاتصال بحساب MEGA..." : "Backup prepared. Connecting to MEGA...";
            StatusText.Text = CloudStatusText.Text;
            await System.Threading.Tasks.Task.Yield();

            await MegaBackupUploader.UploadNowAsync(freshArchive);
            File.WriteAllText(CloudUploadStampPath, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss"));
            CloudStatusText.Text = LanguageManager.IsArabic ? "MEGA: تم الرفع والتحقق من سلامة الملف بنجاح" : "MEGA: upload and remote verification succeeded";
            StatusText.Text = CloudStatusText.Text;
            LogActivity("رفع مشفر إلى MEGA", "نجاح", "تم الرفع والتحقق من الملف؛ النسخة المحلية محفوظة");
            LanguageManager.Box(LanguageManager.IsArabic ? "تم رفع النسخة المشفرة إلى MEGA والتحقق من سلامتها بنجاح." : "Encrypted backup uploaded to MEGA and verified successfully.", "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Information);
            RefreshStatus(); LoadActivity();
        }
        catch (Exception ex)
        {
            CloudStatusText.Text = LanguageManager.IsArabic ? "MEGA: فشل الرفع؛ النسخة المحلية محفوظة" : "MEGA: upload failed; local backup retained";
            StatusText.Text = CloudStatusText.Text;
            LogActivity("رفع مشفر إلى MEGA", "فشل", ex.ToString());
            LanguageManager.Box((LanguageManager.IsArabic ? "لم يكتمل رفع النسخة إلى MEGA. النسخة المحلية محفوظة.\n\nالسبب: " : "MEGA upload did not complete. The local backup was retained.\n\nReason: ") + ex.Message, "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Error);
            LoadActivity();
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
                Schedule = (ScheduleCombo.SelectedItem as ComboBoxItem)?.Content?.ToString() ?? "كل 15 دقيقة عند وجود تغييرات + عند فتح وتقفيل الشيفت",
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
        var message = MegaBackupUploader.IsConfigured
            ? (ar ? "متغيرات إعداد MEGA موجودة. وجودها لا يثبت نجاح الاتصال؛ استخدم رفع نسخة الآن لاختبار الاتصال الفعلي." : "MEGA settings are present. This does not prove connectivity; use Upload now to test the live connection.")
            : (ar ? "إعداد MEGA غير مكتمل. افتح (عرض متطلبات الربط) لمعرفة المتغيرات المطلوبة." : "MEGA is not configured. Open View connection requirements to see the required variables.");
        LanguageManager.Box(message, "Cashier Gold · MEGA", MessageBoxButton.OK, MessageBoxImage.Information);
    }

    private void RefreshStatus()
    {
        bool ar = LanguageManager.IsArabic;
        var current = Path.Combine(backupDir, "CashierGold_Current.zip");
        var previous = Path.Combine(backupDir, "CashierGold_Previous.zip");
        var currentStamp = File.Exists(current) ? File.GetLastWriteTime(current).ToString("yyyy-MM-dd HH:mm:ss") : (ar ? "غير موجودة" : "Not created");
        var previousStamp = File.Exists(previous) ? File.GetLastWriteTime(previous).ToString("yyyy-MM-dd HH:mm:ss") : (ar ? "غير موجودة" : "Not created");
        var hasUploadStamp = File.Exists(CloudUploadStampPath);
        var uploadStamp = hasUploadStamp ? File.ReadAllText(CloudUploadStampPath).Trim() : (ar ? "لم يتم تسجيل رفع ناجح إلى MEGA بعد" : "No successful MEGA upload recorded yet");
        var lastUploadVerified = hasUploadStamp && DateTime.TryParseExact(
            uploadStamp, "yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture,
            DateTimeStyles.AssumeLocal, out _);
        var online = System.Net.NetworkInformation.NetworkInterface.GetIsNetworkAvailable();
        var configured = MegaBackupUploader.IsConfigured;
        var profileLabel = Environment.GetEnvironmentVariable("CASHIERGOLD_PROFILE");
        if (string.IsNullOrWhiteSpace(profileLabel)) profileLabel = "MAIN";
        var megaStatus = !configured
            ? (ar ? "الإعداد غير مكتمل" : "Configuration incomplete")
            : lastUploadVerified
                ? (ar ? $"آخر رفع تم التحقق منه بنجاح: {uploadStamp}" : $"Last upload verified successfully: {uploadStamp}")
                : (ar ? "الإعداد موجود؛ لم يُسجل رفع ناجح تم التحقق منه بعد" : "Settings present; no verified successful upload recorded yet");
        var preferencesCorrupt = File.Exists(Path.Combine(dataDir, "backup-settings-corrupt.marker"));
        var preferencesWarning = preferencesCorrupt
            ? (ar ? "تحذير: تعذر قراءة إعدادات النسخ سابقًا، وتم إيقاف النسخ التلقائي حتى تحفظ إعدادات سليمة." : "Warning: backup settings were unreadable; automatic backups are disabled until valid settings are saved.")
            : "";
        StatusText.Text = (ar
            ? $"حالة الإنترنت: {(online ? "متصل بالشبكة" : "غير متصل")}\nإعداد MEGA: {megaStatus}\nملف التعريف: {profileLabel}\nالنسخة المحلية الحالية: {currentStamp}\nالنسخة المحلية السابقة: {previousStamp}\nآخر رفع ناجح مسجل: {uploadStamp}\nمجلد البيانات: {dataDir}\nمجلد النسخ: {backupDir}\nمستخدم الجلسة: {Session.CurrentUser?.DisplayName ?? Session.CurrentUser?.UserName ?? "غير معروف"}"
            : $"Internet: {(online ? "Network available" : "Offline")}\nMEGA setup: {megaStatus}\nProfile: {profileLabel}\nCurrent local backup: {currentStamp}\nPrevious local backup: {previousStamp}\nLast successful upload recorded: {uploadStamp}\nData root: {dataDir}\nBackup folder: {backupDir}\nSession user: {Session.CurrentUser?.DisplayName ?? Session.CurrentUser?.UserName ?? "Unknown"}")
            + (preferencesWarning.Length == 0 ? "" : "\n" + preferencesWarning);
        CloudStatusText.Text = configured
            ? (ar ? $"MEGA: الإعدادات موجودة | آخر رفع ناجح: {uploadStamp}" : $"MEGA: configured | Last successful upload: {uploadStamp}")
            : (ar ? "MEGA: يحتاج إعداد الحساب" : "MEGA: account setup required");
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
        var syncSettings = AppSettingsStore.Load();
        var companyCode = string.IsNullOrWhiteSpace(syncSettings.CompanyCode) ? "MAIN" : syncSettings.CompanyCode;
        var branchCode = string.IsNullOrWhiteSpace(syncSettings.BranchCode) ? "MAIN" : syncSettings.BranchCode;
        MegaAccountText.Text = ar
            ? $"مجلد MEGA: CashierGold-Backups | الشركة: {companyCode} | الفرع: {branchCode}"
            : $"MEGA folder: CashierGold-Backups | Company: {companyCode} | Branch: {branchCode}";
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
        CloudCountText.Text = ar ? "النسخ السحابية: يحتفظ MEGA بآخر نسختين مشفرتين لكل فرع بعد نجاح التحقق" : "Cloud copies: MEGA retains the latest two verified encrypted backups per branch";
        SettingsUpdatedText.Text = (ar ? "آخر تحديث للإعدادات: " : "Settings last updated: ") + (File.Exists(SettingsStampPath) ? File.ReadAllText(SettingsStampPath).Trim() : "—");
    }

}
