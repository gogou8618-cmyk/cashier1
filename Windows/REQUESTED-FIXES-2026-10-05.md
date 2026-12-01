# Cashier Gold FIX27 - Product Entry / Row Actions Fixes

- Removed the minimum-stock field from the product-entry dialog used by Stock and Purchases.
- Stock "إضافة منتج جديد" and Purchases "إضافة منتج جديد" now use the same `StockProductEditor` dialog.
- New products are assigned to the existing/default category and unit and get a zero stock balance for the current branch warehouse so they appear in Stock immediately.
- Added compatibility ALTER statements for older SQLite databases where Product columns may be missing because EnsureCreated does not migrate an existing database.
- Stock edit action is now emoji-only `✏️` with transparent/no border styling.
- User delete action is now emoji-only `🗑️` with transparent/no border styling.
- Product-save failures now surface the inner SQLite/EF message instead of only the generic "An error occurred while saving the entity changes" message.
