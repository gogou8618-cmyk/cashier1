# Cashier Gold 1.2.0 — Release checklist

- [x] Arabic RTL UI
- [x] Offline SQLite
- [x] Owner / Manager / Employee navigation permissions
- [x] Products
- [x] POS cash/card
- [x] Stock balances and movements
- [x] Purchases receipt
- [x] Transfers
- [x] Sales history
- [x] Basic reports
- [x] Branches and default warehouse creation
- [x] Sync queue and SyncServer foundation
- [x] PBKDF2 password hashing / legacy migration
- [x] Standalone Setup bootstrapper source

## Windows validation still required

Because this build environment has no Windows/.NET SDK, the final `CashierGold.App.exe` and installer have not been executed here. On a Windows machine run the supplied build script and test login, POS, stock, purchases, transfers, reports, offline behavior and sync before customer deployment.
