@echo off
cd /d "%~dp0"
echo Deploying code update to the TEST worker only (database is not touched)...
call npx wrangler deploy -c wrangler.test.toml
echo.
echo Now open: https://cashier-gold-sync-test.abdulrahman-gold.workers.dev/health
pause
