Cashier Gold FIX27 – BUILD15

Applied from BUILD14:
- Reworked the top title bar into a dark glass-style header with subtle diagonal reflections.
- Made the outer application frame square/sharp (no rounded outer corners).
- Moved theme and menu controls into the top header beside minimize, maximize, and red close controls.
- Moved the navigation rail to the left to match the selected reference layout, while preserving navigation handlers and role logic.
- Added vector-drawn banknote and payment-card graphics inside the existing cash (F5) and card (F8) payment buttons.
- Preserved existing payment handlers, receipt flow, shift flyout, footer, and data operations.

Validation: MainWindow.xaml, PosPage.xaml, and App.xaml parse as well-formed XML; ZIP integrity checked. A full WPF build was not run in this environment because the .NET SDK is unavailable.
