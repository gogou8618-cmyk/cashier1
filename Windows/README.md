# Cashier Gold — Windows Desktop App

This folder is the **production source** of the Cashier Gold Windows POS application (WPF, .NET 8), together with its Cloudflare Worker + D1 sync backend (`CloudflareWorker/`). It is not a "backup test candidate" or a disposable archive — this is the real app.

## Solution layout
- `src/CashierGold.App` — the WPF desktop application (UI, POS screens, backup/restore tools).
- `src/CashierGold.Core` — domain/data layer (EF Core + SQLite).
- `src/CashierGold.Infrastructure` — sync, auth, and MEGA cloud-backup services.
- `SyncServer/` — legacy local sync server, superseded by `CloudflareWorker/` for production deployments.
- `CloudflareWorker/` — the production Cloudflare Worker (raw Workers runtime) + D1 database that all Windows, Android and iOS clients talk to. See `CloudflareWorker/test/run.mjs` for its automated test suite.

## Build (Windows)
Requires Windows with the **.NET 8 SDK** installed (Visual Studio is not required; `dotnet build`/`dotnet publish` from a terminal is sufficient).

```
dotnet build CashierGold.sln -c Release
dotnet publish src\CashierGold.App\CashierGold.App.csproj -c Release
```

## Backup functionality
- Rolling local current/previous backups using SQLite's online backup API, with integrity validation.
- MEGA cloud backup via the .NET `MegaApiClient` library, AES-256-GCM encrypted before upload, with SHA-256 verification against the uploaded object.
- Per-profile remote naming and retention of the latest two verified encrypted backups.
- Automatic retry for failed cloud uploads, plus an upload attempt on shift close.
- Backup/restore tools are restricted to the signed-in `gold` master account and Owner/Admin roles.
- See `README_MEGA_BACKUP_TEST.md` for the manual MEGA round-trip test procedure (no automated end-to-end MEGA test exists yet — unit tests cover retention/scope logic only).

## History
Historical per-fix notes and release logs from earlier development iterations (`BUILD-FIX*`, `FIX*`, `RELEASE-*`, `UI-FIX*`, etc.) are kept in this folder for reference but are not authoritative — this README and the current `main` branch are the source of truth for the app's actual state.
