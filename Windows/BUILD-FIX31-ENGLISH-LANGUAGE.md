# FIX31 — Full English language coverage

Problem: after switching to English some screens/messages stayed Arabic.

## What was changed
LanguageManager.cs
- T(): new exact phrases (EnExtra), sentence patterns for dynamic text (names/dates/numbers), and "ج.م" -> "EGP".
- TData(): strict translation for DATA (grids, combo boxes, receipt). Exact phrase / pattern only,
  never word-by-word, so product names typed by the user are never altered.
- Box(): replacement for MessageBox.Show; translates message + caption in English mode.
- ApplyToTree(): now also handles Window.Title, MenuItem, Expander, DataGrid cell data and ComboBox items.

Pages
- ProductEditor (Add/Edit product dialog): title, labels, Save button and validation messages.
- All MessageBox.Show calls -> LanguageManager.Box (Pos, Purchases, Stock, Users, Branches, Transfers,
  Settings, ShopPurchase, TraderPayment).
- PosPage: shift status text, change/remaining currency, printed receipt (labels, payment method,
  customer, "#", currency) follow the app language.
- SalesPage shift report: "Open" label. ReturnsPage status messages. SettingsPage sync result.
- LoginWindow theme tooltip. UsersPage dialog placeholders.
- MainWindow.Navigate: second translation pass after the page is loaded (visual tree exists).

## Notes
- Custom receipt texts the user typed in Settings are printed as typed unless they equal a built-in default.
- Build/test on Windows with .NET 8 (this change was not compiled in the authoring environment).
