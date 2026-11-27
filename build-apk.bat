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
  if exist "C:\Program Files\Android\Android Studio\jbr\bin\java.exe" (
    set "JAVA_HOME=C:\Program Files\Android\Android Studio\jbr"
    set "PATH=%JAVA_HOME%\bin;%PATH%"
  )
)

where java >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Java / Android Studio JBR not found.
  echo Please install Android Studio from: https://developer.android.com/studio
  pause
  exit /b 1
)

if not defined ANDROID_HOME (
  if exist "%LOCALAPPDATA%\Android\Sdk" (
    set "ANDROID_HOME=%LOCALAPPDATA%\Android\Sdk"
  )
)

if not defined ANDROID_HOME (
  echo [ERROR] Android SDK not found in %LOCALAPPDATA%\Android\Sdk.
  echo Please open Android Studio once to complete the initial SDK setup.
  pause
  exit /b 1
)

set "ANDROID_SDK_ROOT=%ANDROID_HOME%"
set "SDK_DIR_FWD=%ANDROID_HOME:\=/%"
> "android\local.properties" echo sdk.dir=%SDK_DIR_FWD%

if not exist "node_modules" (
  echo [1/3] Installing npm dependencies...
  call npm install
  if errorlevel 1 (
    echo [ERROR] npm install failed.
    pause
    exit /b 1
  )
) else (
  echo [1/3] Dependencies found.
)

echo [2/3] Building web assets and syncing Android...
call npm run android:sync
if errorlevel 1 (
  echo [ERROR] android:sync failed.
  pause
  exit /b 1
)

echo [3/3] Building app-debug.apk (first run may take 2-4 minutes)...
cd android
call gradlew.bat assembleDebug --no-daemon
if errorlevel 1 (
  echo [ERROR] Gradle APK build failed.
  echo Make sure Android SDK Platform 36 is installed in Android Studio SDK Manager.
  pause
  exit /b 1
)

cd /d "%~dp0"
set "RAW_APK=%~dp0android\app\build\outputs\apk\debug\app-debug.apk"
set "APK_PATH=%~dp0Cashier Gold.apk"
if exist "%RAW_APK%" (
  copy /y "%RAW_APK%" "%APK_PATH%" >nul
)
echo.
echo ==========================================
echo   SUCCESS! APK built at:
echo   %APK_PATH%
echo ==========================================
if exist "%APK_PATH%" (
  explorer /select,"%APK_PATH%"
)
pause
