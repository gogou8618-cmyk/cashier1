@echo off
cd /d "%~dp0"
echo This DELETES all data on the production sync server (branches, events, prices, logs).
echo The OWNER_KEY is kept. Branch keys will stop working; re-create branches afterwards.
set /p OK=Type YES to continue: 
if /I not "%OK%"=="YES" exit /b 1
npx wrangler d1 execute cashier-gold-sync --remote --file=wipe-data.sql -y
pause
