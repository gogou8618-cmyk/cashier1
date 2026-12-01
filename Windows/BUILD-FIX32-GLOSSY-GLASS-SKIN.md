# FIX32 — Glossy glass skin (appearance only)

No layout, controls, logic or data were changed. Only colours, gradients and button/popup visuals.

Files changed
- ThemeManager.cs: new glass palette (dark + light). Every existing resource key is kept (the "Gold*" keys now hold the accent colour).
  One-line accent change: ACCENT / ACCENT_LIGHT at the top of the file.
- App.xaml: glossy buttons (gloss band + rim), popups/calendars use opaque PopupBrush so they stay readable on glass,
  grid rows transparent over the glass card, static default colours no longer gold.
- PosPage.xaml: cash-button text colour dark -> white (button is now blue).

Not changed: KPI card colours on the dashboard (same hues, now with a gloss band), card-payment red button, all pages' layout.
Real background blur is not available in plain WPF; glass is simulated with translucency + gradients.
Not compiled here: build on Windows with .NET 8 and send a screenshot if anything looks off.
Previous versions: ThemeManager.cs / App.xaml from FIX31 can be restored to go back to the old look.
