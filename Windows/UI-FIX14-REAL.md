FIX14 REAL UI CORRECTION

1) Footer: fixed bottom row is now 76px with MinHeight 76 and maximum Panel.ZIndex. This is structural, not just a runtime visibility refresh.
2) Password placeholder: replaced PasswordBox adorner placeholder with a real PART_Placeholder TextBlock inside the PasswordBox ControlTemplate. PlaceholderService now updates that template element directly.
3) Existing CS0136 fix remains intact: switch-expression pattern names are textBox/passwordBox.
