using System.IO;
using System.Threading;
using System.Windows;
using System.Windows.Threading;
using Microsoft.EntityFrameworkCore;
using CashierGold.Infrastructure;
using CashierGold.Core;

namespace CashierGold.App;

public partial class App : Application
{
    // بصمة (hash) كلمة سر حساب المالك الأولي (gold). الكلمة الصريحة لا تُخزَّن في الكود.
    // يُنشأ الحساب مرة واحدة فقط إذا لم يكن موجودًا؛ لا تُفرض الكلمة بعد ذلك ولا يُعاد ضبطها عند تغييرها.
    private const string AdminPasswordHash = "PBKDF2$120000$vKWjyQFDAvHPXZsMQ7VMmw==$C4FZJBoWKQ4FtZhA2DPEQE9O/uo6NU/RlUOGtNafICg=";
    private static string LogDirectory => AppDataPaths.Root;
    private static string LogFile => Path.Combine(LogDirectory, "startup.log");

    public App()
    {
        DispatcherUnhandledException += (_, e) =>
        {
            WriteLog("DISPATCHER UNHANDLED EXCEPTION:\n" + e.Exception);
            MessageBox.Show((LanguageManager.IsArabic ? "حدث خطأ غير متوقع في Cashier Gold.\n\n" : "An unexpected error occurred in Cashier Gold.\n\n") + e.Exception.Message +
                (LanguageManager.IsArabic ? "\n\nالتفاصيل محفوظة في:\n" : "\n\nDetails saved to:\n") + LogFile, "Cashier Gold",
                MessageBoxButton.OK, MessageBoxImage.Error);
            e.Handled = true;
        };

        AppDomain.CurrentDomain.UnhandledException += (_, e) =>
            WriteLog("APPDOMAIN UNHANDLED EXCEPTION:\n" + e.ExceptionObject);

        TaskScheduler.UnobservedTaskException += (_, e) =>
        {
            WriteLog("UNOBSERVED TASK EXCEPTION:\n" + e.Exception);
            e.SetObserved();
        };
    }

    private static void WriteLog(string text)
    {
        try
        {
            Directory.CreateDirectory(LogDirectory);
            File.AppendAllText(LogFile, text + "\n\n");
        }
        catch { }
    }

    private Mutex? _singleInstanceMutex;

    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        var profile = Environment.GetEnvironmentVariable("CASHIERGOLD_PROFILE")?.Trim();
        var mutexName = "Local\\CashierGold_" + (string.IsNullOrWhiteSpace(profile) ? "Default" : profile);
        _singleInstanceMutex = new Mutex(true, mutexName, out var createdNew);
        if (!createdNew)
        {
            MessageBox.Show(
                LanguageManager.IsArabic ? "Cashier Gold يعمل بالفعل على هذا الجهاز." : "Cashier Gold is already running on this device.",
                "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Warning);
            Shutdown();
            return;
        }
        ShutdownMode = ShutdownMode.OnExplicitShutdown;
        this.Exit += (_, _) => DbAtRest.LockOnExit();
        LanguageManager.Load();
        Directory.CreateDirectory(LogDirectory);
        WriteLog("OnStartup entered");
        try
        {
            WriteLog("Unlocking database...");
            try { DbAtRest.UnlockAtStartup(); }
            catch (InvalidOperationException ex)
            {
                MessageBox.Show(ex.Message, "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Error);
                Shutdown();
                return;
            }
            WriteLog("Creating database...");
            using (var db = new AppDbContext())
            {
                db.Database.EnsureCreated();
                EnsureSchemaUpdates(db);
                EnsureDefaultData(db);
            }
            WriteLog("Database ready");

            var login = new LoginWindow();
            WriteLog("Login window created");
            if (login.ShowDialog() != true)
            {
                WriteLog("Login cancelled");
                Shutdown();
                return;
            }

            WriteLog("Login succeeded; creating MainWindow");
            var window = new MainWindow();
            MainWindow = window;
            ShutdownMode = ShutdownMode.OnMainWindowClose;
            window.Show();
            WriteLog("MainWindow shown");
        }
        catch (Exception ex)
        {
            WriteLog("STARTUP ERROR:\n" + ex);
            MessageBox.Show(
                (LanguageManager.IsArabic ? "Cashier Gold لم يستطع بدء التشغيل.\n\n" : "Cashier Gold could not start.\n\n") + ex.Message +
                (LanguageManager.IsArabic ? "\n\nتم حفظ التفاصيل في:\n" : "\n\nDetails saved to:\n") + LogFile,
                "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Error);
            Shutdown(1);
        }
    }



    private static void EnsureSchemaUpdates(AppDbContext db)
    {
        // EnsureCreated does not alter an existing SQLite database. These idempotent
        // statements keep upgraded installations compatible with the new shift/trader features.
        db.Database.ExecuteSqlRaw(@"CREATE TABLE IF NOT EXISTS Shifts (
            Id INTEGER NOT NULL CONSTRAINT PK_Shifts PRIMARY KEY AUTOINCREMENT,
            BranchId INTEGER NOT NULL, UserId INTEGER NOT NULL,
            StartedAt TEXT NOT NULL, ClosedAt TEXT NULL,
            Status TEXT NOT NULL, CashSales TEXT NOT NULL, CardSales TEXT NOT NULL,
            TraderPayments TEXT NOT NULL, ShopPurchases TEXT NOT NULL,
            GeneralExpenses TEXT NOT NULL DEFAULT '0'
        );");
        try { db.Database.ExecuteSqlRaw("ALTER TABLE Shifts ADD COLUMN CashSales TEXT NOT NULL DEFAULT '0';"); } catch { }
        try { db.Database.ExecuteSqlRaw("ALTER TABLE Shifts ADD COLUMN CardSales TEXT NOT NULL DEFAULT '0';"); } catch { }
        try { db.Database.ExecuteSqlRaw("ALTER TABLE Shifts ADD COLUMN TraderPayments TEXT NOT NULL DEFAULT '0';"); } catch { }
        try { db.Database.ExecuteSqlRaw("ALTER TABLE Shifts ADD COLUMN ShopPurchases TEXT NOT NULL DEFAULT '0';"); } catch { }
        try { db.Database.ExecuteSqlRaw("ALTER TABLE Shifts ADD COLUMN GeneralExpenses TEXT NOT NULL DEFAULT '0';"); } catch { }
        try { db.Database.ExecuteSqlRaw("ALTER TABLE Suppliers ADD COLUMN CompanyName TEXT NOT NULL DEFAULT '';"); } catch { }
        try { db.Database.ExecuteSqlRaw("ALTER TABLE Branches ADD COLUMN CompanyId INTEGER NOT NULL DEFAULT 1;"); } catch { }
        try { db.Database.ExecuteSqlRaw("CREATE TABLE IF NOT EXISTS Companies (Id INTEGER NOT NULL CONSTRAINT PK_Companies PRIMARY KEY AUTOINCREMENT, Code TEXT NOT NULL, Name TEXT NOT NULL, Address TEXT NOT NULL DEFAULT '', Phone TEXT NOT NULL DEFAULT '', IsActive INTEGER NOT NULL DEFAULT 1);"); } catch { }
        try { db.Database.ExecuteSqlRaw("CREATE UNIQUE INDEX IF NOT EXISTS IX_Companies_Code ON Companies(Code);"); } catch { }
        try { db.Database.ExecuteSqlRaw("CREATE TABLE IF NOT EXISTS Devices (Id INTEGER NOT NULL CONSTRAINT PK_Devices PRIMARY KEY AUTOINCREMENT, DeviceId TEXT NOT NULL, DeviceName TEXT NOT NULL, BranchId INTEGER NOT NULL, RegisteredAt TEXT NOT NULL, IsActive INTEGER NOT NULL DEFAULT 1);"); } catch { }
        try { db.Database.ExecuteSqlRaw("CREATE UNIQUE INDEX IF NOT EXISTS IX_Devices_DeviceId ON Devices(DeviceId);"); } catch { }
        // Compatibility for databases created by older Cashier Gold builds.
        try { db.Database.ExecuteSqlRaw("ALTER TABLE Products ADD COLUMN Barcode TEXT NOT NULL DEFAULT '';"); } catch { }
        try { db.Database.ExecuteSqlRaw("ALTER TABLE Products ADD COLUMN Sku TEXT NOT NULL DEFAULT '';"); } catch { }
        try { db.Database.ExecuteSqlRaw("ALTER TABLE Products ADD COLUMN Name TEXT NOT NULL DEFAULT '';"); } catch { }
        try { db.Database.ExecuteSqlRaw("ALTER TABLE Products ADD COLUMN CategoryId INTEGER NOT NULL DEFAULT 1;"); } catch { }
        try { db.Database.ExecuteSqlRaw("ALTER TABLE Products ADD COLUMN UnitId INTEGER NOT NULL DEFAULT 1;"); } catch { }
        try { db.Database.ExecuteSqlRaw("ALTER TABLE Products ADD COLUMN PurchasePrice TEXT NOT NULL DEFAULT '0';"); } catch { }
        try { db.Database.ExecuteSqlRaw("ALTER TABLE Products ADD COLUMN SalePrice TEXT NOT NULL DEFAULT '0';"); } catch { }
        try { db.Database.ExecuteSqlRaw("ALTER TABLE Products ADD COLUMN MinStock TEXT NOT NULL DEFAULT '0';"); } catch { }
        try { db.Database.ExecuteSqlRaw("ALTER TABLE Products ADD COLUMN IsActive INTEGER NOT NULL DEFAULT 1;"); } catch { }
        try { db.Database.ExecuteSqlRaw("ALTER TABLE Products ADD COLUMN IsWeighed INTEGER NOT NULL DEFAULT 0;"); } catch { }
        try { db.Database.ExecuteSqlRaw("ALTER TABLE Sales ADD COLUMN OriginalSaleId INTEGER NULL;"); } catch { }
        try { db.Database.ExecuteSqlRaw("ALTER TABLE SaleItems ADD COLUMN ReturnedQuantity TEXT NOT NULL DEFAULT '0';"); } catch { }
        try { db.Database.ExecuteSqlRaw("ALTER TABLE StockMovements ADD COLUMN FromLabel TEXT NULL;"); } catch { }
        try { db.Database.ExecuteSqlRaw("ALTER TABLE StockMovements ADD COLUMN ToLabel TEXT NULL;"); } catch { }
    }
    private static void EnsureDefaultData(AppDbContext db)
    {
        var profile = Environment.GetEnvironmentVariable("CASHIERGOLD_PROFILE")?.Trim();
        var isBranch002 = string.Equals(profile, "BR002", StringComparison.OrdinalIgnoreCase);
        Branch? branch = isBranch002
            ? db.Branches.FirstOrDefault(b => b.Code == "BR-002")
            : db.Branches.FirstOrDefault();

        if (isBranch002 && branch == null)
        {
            // FIX42 databases may already contain only the old EF-seeded MAIN row.
            // Re-label it only when the profile database is demonstrably pristine.
            var oldDefault = db.Branches.ToList();
            if (oldDefault.Count == 1 && string.Equals(oldDefault[0].Code, "MAIN", StringComparison.OrdinalIgnoreCase))
            {
                bool hasBusinessData = db.Products.Any() || db.Sales.Any() || db.Purchases.Any() ||
                    db.Customers.Any() || db.Suppliers.Any() || db.Expenses.Any() ||
                    db.StockMovements.Any() || db.StockTransfers.Any() || db.SyncQueue.Any() ||
                    db.Shifts.Any() || db.StockBalances.Any();
                if (hasBusinessData)
                    throw new InvalidOperationException("قاعدة بيانات ملف BR002 تحتوي على بيانات تشغيلية بينما الفرع المسجل MAIN. تم إيقاف التشغيل لحماية البيانات. لا تحذف القاعدة؛ اطلب مراجعة قبل المتابعة.");

                branch = oldDefault[0];
                branch.Code = "BR-002";
                branch.Name = "الفرع التجريبي";
                db.SaveChanges();
            }
            else if (oldDefault.Count > 0)
            {
                throw new InvalidOperationException("إعداد BR002 لا يطابق الفرع الموجود في قاعدة البيانات. تم إيقاف التشغيل بدل ربط النسخة بالفرع الخطأ.");
            }
        }

        if (branch == null)
        {
            bool hasUnassignedBusinessData = db.Products.Any() || db.Sales.Any() || db.Purchases.Any()
                || db.Customers.Any() || db.Suppliers.Any() || db.Expenses.Any()
                || db.StockMovements.Any() || db.StockTransfers.Any() || db.SyncQueue.Any()
                || db.Shifts.Any() || db.StockBalances.Any() || db.Warehouses.Any() || db.Devices.Any();
            if (hasUnassignedBusinessData)
                throw new InvalidOperationException("توجد بيانات تشغيلية في قاعدة البيانات لكن لا يوجد فرع مرتبط بها. تم إيقاف التشغيل لحماية البيانات؛ لا تنشئ فرعًا جديدًا قبل مراجعة ربط البيانات الحالية.");
        }

        // A fresh shop installation starts without a branch. The gold System Admin
        // creates its first real branch through the protected Branches page.
        // Existing databases keep their current branch and warehouse unchanged.
        if (branch != null)
        {
            if (!db.Warehouses.Any(w => w.BranchId == branch.Id))
            {
                db.Warehouses.Add(new Warehouse { BranchId = branch.Id, Name = "مخزن " + branch.Name, IsActive = true });
                db.SaveChanges();
            }
            else
            {
                foreach (var warehouse in db.Warehouses.Where(w => w.BranchId == branch.Id && w.Name == "مخزن الفرع الرئيسي"))
                    warehouse.Name = "مخزن " + branch.Name;
                db.SaveChanges();
            }
        }

        if (!db.Categories.Any()) { db.Categories.Add(new Category { Name = "عام", IsActive = true }); db.SaveChanges(); }
        if (!db.Units.Any()) { db.Units.Add(new Unit { Name = "قطعة", Symbol = "قطعة", IsActive = true }); db.SaveChanges(); }

        var company = db.Companies.FirstOrDefault();
        if (company == null)
        {
            company = new Company { Id = 1, Code = "MAIN", Name = "Cashier Gold", IsActive = true };
            db.Companies.Add(company);
            db.SaveChanges();
        }
        foreach (var b in db.Branches.ToList())
            if (b.CompanyId == 0) b.CompanyId = company.Id;
        db.SaveChanges();

        var settings = AppSettingsStore.Load();
        if (string.IsNullOrWhiteSpace(settings.CompanyCode)) settings.CompanyCode = company.Code;
        // Keep existing branch bindings intact. A brand-new installation has no
        // branch code until the gold administrator creates and registers its first branch.
        if (branch != null) settings.BranchCode = branch.Code;
        if (string.IsNullOrWhiteSpace(settings.DeviceId)) settings.DeviceId = Environment.MachineName + "-" + Guid.NewGuid().ToString("N")[..8];
        AppSettingsStore.Save(settings);

        if (branch != null)
        {
            var device = db.Devices.FirstOrDefault(d => d.DeviceId == settings.DeviceId);
            if (device == null)
            {
                db.Devices.Add(new DeviceInfo { DeviceId = settings.DeviceId, DeviceName = Environment.MachineName, BranchId = branch.Id, RegisteredAt = DateTime.Now, IsActive = true });
                db.SaveChanges();
            }
            else if (device.BranchId != branch.Id)
            {
                // Do not silently reassign a device registered to a different branch.
                throw new InvalidOperationException("معرّف الجهاز مسجل لفرع آخر. تم إيقاف التشغيل لحماية هوية الفرع.");
            }
        }

        // حساب المالك "gold" يُنشأ مرة واحدة فقط إذا لم يكن موجودًا بالمرة. بعد ذلك لا تُفرض كلمة سره
        // ولا تُستبدل أبدًا؛ يملك صاحب الصلاحية حرية تغييرها من داخل البرنامج ولا تعود كما كانت.
        var admin = db.Users.FirstOrDefault(u => u.UserName == "gold");
        if (admin == null)
        {
            var legacyAdmin = db.Users.FirstOrDefault(u => u.UserName == "admin");
            if (legacyAdmin != null)
            {
                legacyAdmin.UserName = "gold";
                admin = legacyAdmin;
                db.SaveChanges();
            }
        }
        if (admin == null)
        {
            db.Users.Add(new AppUser
            {
                UserName = "gold", PasswordHash = AdminPasswordHash,
                DisplayName = "مدير النظام", Role = "Admin", BranchId = branch?.Id, IsActive = true
            });
            db.SaveChanges();
        }
        else
        {
            var changed = false;
            if (!string.Equals(admin.Role, "Admin", StringComparison.OrdinalIgnoreCase)) { admin.Role = "Admin"; changed = true; }
            if (branch != null && admin.BranchId != branch.Id) { admin.BranchId = branch.Id; changed = true; }
            // ترقية لمرة واحدة فقط: لو الحساب لا يزال على كلمة السر الافتراضية القديمة للمصنع،
            // يُستبدل بالبصمة الجديدة تلقائيًا. أي حساب غُيِّرت كلمة سره يدويًا لا يُلمَس أبدًا.
            if (PasswordSecurity.Verify("0141784783", admin.PasswordHash)) { admin.PasswordHash = AdminPasswordHash; changed = true; }
            if (changed) db.SaveChanges();
        }
    }
}
