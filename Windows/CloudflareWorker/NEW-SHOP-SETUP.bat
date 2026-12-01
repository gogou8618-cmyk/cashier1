@echo off
REM يشغّل سكريبت الإعداد الأوتوماتيكي لمحل جديد بدون أي إعدادات إضافية.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0NEW-SHOP-SETUP.ps1"
pause
