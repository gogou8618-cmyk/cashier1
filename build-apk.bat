@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

echo ==========================================
echo   Cashier Gold - Automatic APK Builder
echo ==========================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js is not installed.
  echo Please install Node.js LTS from: https://nodejs.org
  pause
  exit /b 1
)

if not defined JAVA_HOME (
  for /d %%D in ("%ProgramFiles%\Microsoft\jdk-21*") do (
    if exist "%%~fD\bin\java.exe" set "JAVA_HOME=%%~fD"
  )
)
if defined JAVA_HOME set "PATH=%JAVA_HOME%\bin;%PATH%"
where java >nul 2>nul
if errorlevel 1 (
  echo [ERROR] JDK 21 not found.
  echo Set JAVA_HOME to a JDK 21 installation. Android Studio JBR 25 is not supported by this build.
  pause
  exit /b 1
)
set "JAVA_VERSION="
set "JAVA_MAJOR="
for /f "tokens=3" %%V in ('java -version 2^>^&1 ^| findstr /i "version"') do set "JAVA_VERSION=%%~V"
for /f "tokens=1 delims=." %%M in ("%JAVA_VERSION%") do set "JAVA_MAJOR=%%M"
if not "%JAVA_MAJOR%"=="21" (
  echo [ERROR] JDK 21 is required. Detected: %JAVA_VERSION%
  pause
  exit /b 1
)

if not defined ANDROID_HOME if defined ANDROID_SDK_ROOT set "ANDROID_HOME=%ANDROID_SDK_ROOT%"
if not defined ANDROID_HOME if exist "C:\Android\Sdk" set "ANDROID_HOME=C:\Android\Sdk"
if not defined ANDROID_HOME if exist "%LOCALAPPDATA%\Android\Sdk" set "ANDROID_HOME=%LOCALAPPDATA%\Android\Sdk"

if not defined ANDROID_HOME (
  echo [ERROR] Android SDK not found. Checked ANDROID_SDK_ROOT, C:\Android\Sdk, and %LOCALAPPDATA%\Android\Sdk.
  echo Set ANDROID_HOME or ANDROID_SDK_ROOT to your Android SDK folder.
  pause
  exit /b 1
)

set "ANDROID_SDK_ROOT=%ANDROID_HOME%"
set "SDK_DIR_FWD=%ANDROID_HOME:\=/%"
> "android\local.properties" echo sdk.dir=%SDK_DIR_FWD%

where bun >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Bun is required to install the exact locked dependencies used by GitHub Actions.
  echo Install Bun, then run this builder again.
  pause
  exit /b 1
)
echo [1/4] Installing locked dependencies and running checks...
call bun install --frozen-lockfile
if errorlevel 1 (
  echo [ERROR] bun install failed.
  pause
  exit /b 1
)
call bun run lint
if errorlevel 1 (
  echo [ERROR] TypeScript validation failed.
  pause
  exit /b 1
)
call bun run test
if errorlevel 1 (
  echo [ERROR] Worker tests failed.
  pause
  exit /b 1
)

echo [2/4] Building web assets and syncing Android...
call bun run android:sync
if errorlevel 1 (
  echo [ERROR] android:sync failed.
  pause
  exit /b 1
)

echo [3/4] Verifying the existing Cashier Gold release signing key...
set "SIGN_DIR=%USERPROFILE%\.cashiergold-signing"
set "KEYSTORE_PATH=%SIGN_DIR%\release.keystore"
set "SIGN_ENV=%SIGN_DIR%\signing.bat"
if exist "%SIGN_ENV%" call "%SIGN_ENV%"
if not defined CASHIERGOLD_KEYSTORE_FILE set "CASHIERGOLD_KEYSTORE_FILE=%KEYSTORE_PATH%"
if not exist "%CASHIERGOLD_KEYSTORE_FILE%" (
  echo [ERROR] The original Cashier Gold release keystore was not found.
  echo Restore the exact existing keystore. A replacement key will not be generated.
  pause
  exit /b 1
)
if not defined CASHIERGOLD_KEYSTORE_PASSWORD (
  echo [ERROR] The keystore password is missing. Restore signing.bat or configure the signing environment variables.
  pause
  exit /b 1
)
if not defined CASHIERGOLD_KEY_ALIAS (
  echo [ERROR] The keystore alias is missing.
  pause
  exit /b 1
)
if not defined CASHIERGOLD_KEY_PASSWORD (
  echo [ERROR] The key password is missing.
  pause
  exit /b 1
)

echo [4/4] Building signed Release APK (first run may take 2-4 minutes)...
cd android
call gradlew.bat assembleRelease --no-daemon
if errorlevel 1 (
  echo [ERROR] Gradle APK build failed.
  echo Make sure Android SDK Platform 36 is installed in Android Studio SDK Manager.
  pause
  exit /b 1
)

cd /d "%~dp0"
set "RAW_APK=%~dp0android\app\build\outputs\apk\release\app-release.apk"
set "APK_PATH=%~dp0Cashier Gold.apk"
if not exist "%RAW_APK%" (
  echo [ERROR] Release APK was not created: %RAW_APK%
  pause
  exit /b 1
)
set "APKSIGNER=%ANDROID_HOME%\build-tools\36.0.0\apksigner.bat"
set "AAPT2=%ANDROID_HOME%\build-tools\36.0.0\aapt2.exe"
if not exist "%APKSIGNER%" (
  echo [ERROR] apksigner was not found in Android Build Tools 36.0.0.
  pause
  exit /b 1
)
call "%APKSIGNER%" verify --verbose "%RAW_APK%"
if errorlevel 1 (
  echo [ERROR] APK signature verification failed.
  pause
  exit /b 1
)
if not exist "%AAPT2%" (
  echo [ERROR] aapt2 was not found in Android Build Tools 36.0.0.
  pause
  exit /b 1
)
call "%AAPT2%" dump badging "%RAW_APK%" | findstr /i "package: application-label:"
if errorlevel 1 (
  echo [ERROR] APK package metadata verification failed.
  pause
  exit /b 1
)
copy /y "%RAW_APK%" "%APK_PATH%" >nul
if errorlevel 1 (
  echo [ERROR] Could not copy the verified APK to the output path.
  pause
  exit /b 1
)
echo.
echo ==========================================
echo   SUCCESS! Signed APK built at:
echo   %APK_PATH%
echo ==========================================
if exist "%APK_PATH%" (
  explorer /select,"%APK_PATH%"
)
pause
