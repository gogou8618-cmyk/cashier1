# Cashier Gold FIX27 — BUILD19

## UI change
- Payment controls moved below the page header into a dedicated toolbar row.
- Three buttons are aligned side-by-side on the left side of the cashier work area: Cash, Card, Clear.
- Cash button keeps the gold style and F5 shortcut.
- Card button keeps the red style and F8 shortcut.
- Clear button keeps the standard action-button style.
- Added graphical payment emojis inside the buttons, positioned on the left of each button's text: 💵 and 💳.
- Kept the existing payment click handlers and clear behavior unchanged.
- Reduced the page header vertical padding slightly to keep the top area compact.

## Validation
- PosPage.xaml parsed successfully as XML.
- Exactly one named control exists for each payment button.
- No .NET SDK is available in this execution environment, so a real dotnet build was not run here.
