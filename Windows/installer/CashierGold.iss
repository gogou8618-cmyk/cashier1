#define MyAppName "Cashier Gold"
#define MyAppVersion "1.1.1"
#define MyAppExeName "CashierGold.App.exe"

; ⚠ ملاحظة: هذا الملف غير مستخدم فعليًا في البناء الحالي. BUILD-FINAL-SETUP.bat يبني
; الـ Setup الفعلي عبر SetupBootstrapper\Program.cs (أداة تثبيت مخصّصة ببايثون/سي-شارب،
; وكلمة سر التسطيب الفعلية موجودة هناك كـ SetupPassword وليست هنا).
[Setup]
AppId={{A8E9B4B7-7C42-4D8E-9F21-0C1234567890}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
VersionInfoVersion={#MyAppVersion}.0
VersionInfoProductName={#MyAppName}
VersionInfoCompany=Cashier Gold
VersionInfoDescription=Cashier Gold - نظام الكاشير والمخازن
DefaultDirName={autopf}\Cashier Gold
DefaultGroupName={#MyAppName}
OutputDir=.\output
OutputBaseFilename=CashierGold-Setup-{#MyAppVersion}
; كلمة سر التسطيب: Inno Setup يشفّر محتوى حزمة الإعداد بها ويطلبها قبل بدء التثبيت.
; غيّرها هنا قبل أي بناء رسمي، وأبقِها سرًا منفصلًا عن كلمة سر حساب المالك في البرنامج.
Password=0141784783
Encryption=yes
Compression=lzma
SolidCompression=yes
WizardStyle=modern
SetupIconFile=..\src\CashierGold.App\Assets\cashier-gold.ico
UninstallDisplayIcon={app}\{#MyAppExeName}
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=admin
Uninstallable=yes

[Files]
Source: "..\publish\win-x64\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Dirs]
Name: "{commonappdata}\Cashier Gold"
Name: "{commonappdata}\Cashier Gold\Data"
Name: "{commonappdata}\Cashier Gold\Logs"

[Icons]
Name: "{autodesktop}\Cashier Gold"; Filename: "{app}\{#MyAppExeName}"
Name: "{group}\Cashier Gold"; Filename: "{app}\{#MyAppExeName}"

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "Run Cashier Gold"; Flags: nowait postinstall skipifsilent
