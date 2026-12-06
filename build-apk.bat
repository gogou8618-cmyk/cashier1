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
  echo [1/4] Installing npm dependencies...
  call npm install
  if errorlevel 1 (
    echo [ERROR] npm install failed.
    pause
    exit /b 1
  )
) else (
  echo [1/4] Dependencies found.
)

echo [2/4] Building web assets and syncing Android...
call npm run android:sync
if errorlevel 1 (
  echo [ERROR] android:sync failed.
  pause
  exit /b 1
)

echo [3/4] Configuring persistent local APK signing key...
set "SIGN_DIR=%USERPROFILE%\.cashiergold-signing"
set "KEYSTORE_PATH=%SIGN_DIR%\release.keystore"
set "SIGN_ENV=%SIGN_DIR%\signing.bat"
if not exist "%SIGN_DIR%" mkdir "%SIGN_DIR%"

if not exist "%KEYSTORE_PATH%" goto :create_keystore
if not exist "%SIGN_ENV%" goto :create_keystore
goto :load_keystore

:create_keystore
if exist "%KEYSTORE_PATH%" del /f /q "%KEYSTORE_PATH%"
if exist "%SIGN_ENV%" del /f /q "%SIGN_ENV%"
for /f "usebackq delims=" %%P in (`powershell -NoProfile -Command "[guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N').Substring(0,8)"`) do set "GEN_PASS=%%P"
set "KEYTOOL_CMD=keytool"
if defined JAVA_HOME (
  if exist "%JAVA_HOME%\bin\keytool.exe" set "KEYTOOL_CMD=%JAVA_HOME%\bin\keytool.exe"
)
"%KEYTOOL_CMD%" -genkeypair -v -keystore "%KEYSTORE_PATH%" -storetype PKCS12 -alias cashiergold -keyalg RSA -keysize 2048 -validity 10000 -storepass "!GEN_PASS!" -keypass "!GEN_PASS!" -dname "CN=Cashier Gold, OU=Mobile, O=Cashier Gold, L=Cairo, S=Cairo, C=EG" >nul 2>nul
if not errorlevel 1 (
  > "%SIGN_ENV%" echo @echo off
  >> "%SIGN_ENV%" echo set "CASHIERGOLD_KEYSTORE_FILE=%KEYSTORE_PATH%"
  >> "%SIGN_ENV%" echo set "CASHIERGOLD_KEYSTORE_PASSWORD=!GEN_PASS!"
  >> "%SIGN_ENV%" echo set "CASHIERGOLD_KEY_ALIAS=cashiergold"
  >> "%SIGN_ENV%" echo set "CASHIERGOLD_KEY_PASSWORD=!GEN_PASS!"
)

:load_keystore
if exist "%SIGN_ENV%" call "%SIGN_ENV%"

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
if exist "%RAW_APK%" (
  copy /y "%RAW_APK%" "%APK_PATH%" >nul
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
