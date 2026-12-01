FIX18 - real fixes based on FIX17 inspection
1) MainFooter was declared as RowSpan=3 in XAML but MainWindow.xaml.cs immediately moved it back to Row 2 on load/resize/maximize. FIX18 stops that and enforces Row=0, RowSpan=3, high Z-index.
2) PosPage.xaml still contained manual BarcodeHint and QtyHint TextBlocks. FIX18 removes those two duplicates so PlaceholderService is the only source for field placeholder text.
No PlaceholderService changes were made, preserving the CS0136 fix.
