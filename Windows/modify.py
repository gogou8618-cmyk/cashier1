from pathlib import Path
p=Path('/mnt/data/build7_work/src/CashierGold.App/ProductEditor.cs')
s=p.read_text(encoding='utf-8')
s=s.replace('Add(panel, "سعر الشراء", purchase, Product.PurchasePrice.ToString("0.###"));\n        Add(panel, "سعر البيع", sale, Product.SalePrice.ToString("0.###"));', 'Add(panel, "سعر الشراء", purchase, product == null ? "" : Product.PurchasePrice.ToString("0.###"));\n        Add(panel, "سعر البيع", sale, product == null ? "" : Product.SalePrice.ToString("0.###"));')
s=s.replace('        box.Text = value;\n        box.Tag = label;', '        box.Text = value;\n        box.Tag = label;')
p.write_text(s,encoding='utf-8')

p=Path('/mnt/data/build7_work/src/CashierGold.App/StockPage.xaml')
s=p.read_text(encoding='utf-8')
s=s.replace('Content="✏️" Click="Edit_Click" Tag="{Binding}" ToolTip="تعديل المنتج" FontSize="18" Background="Transparent" BorderThickness="0" Padding="2" HorizontalAlignment="Center"', 'Content="✏️" Click="Edit_Click" Tag="{Binding}" ToolTip="تعديل المنتج" FontSize="20" FontFamily="Segoe UI Emoji" Background="Transparent" BorderThickness="0" Padding="0" HorizontalAlignment="Center"')
p.write_text(s,encoding='utf-8')

p=Path('/mnt/data/build7_work/src/CashierGold.App/UsersPage.xaml')
s=p.read_text(encoding='utf-8')
s=s.replace('Content="🗑️" Click="Delete_Click" Tag="{Binding}" ToolTip="حذف المستخدم" FontSize="18" Background="Transparent" BorderThickness="0" Padding="2" HorizontalAlignment="Center"', 'Content="🗑️" Click="Delete_Click" Tag="{Binding}" ToolTip="حذف المستخدم" FontSize="20" FontFamily="Segoe UI Emoji" Background="Transparent" BorderThickness="0" Padding="0" HorizontalAlignment="Center"')
p.write_text(s,encoding='utf-8')

# Remove global search toolbar and make the title area transparent dark; red close square.
p=Path('/mnt/data/build7_work/src/CashierGold.App/MainWindow.xaml')
s=p.read_text(encoding='utf-8')
s=s.replace('<Grid.ColumnDefinitions><ColumnDefinition Width="Auto"/><ColumnDefinition Width="*"/><ColumnDefinition Width="Auto"/><ColumnDefinition Width="Auto"/><ColumnDefinition Width="Auto"/></Grid.ColumnDefinitions>', '<Grid.ColumnDefinitions><ColumnDefinition Width="Auto"/><ColumnDefinition Width="*"/><ColumnDefinition Width="Auto"/><ColumnDefinition Width="Auto"/></Grid.ColumnDefinitions>',1)
start='       <Border Grid.Column="1" Width="560" MinWidth="360" MaxWidth="650" Height="42" HorizontalAlignment="Center" Background="{DynamicResource SearchBrush}" BorderBrush="{DynamicResource GlassEdgeBrush}" BorderThickness="1" CornerRadius="20" Padding="14,0">'
i=s.find(start)
if i!=-1:
    j=s.find('       <Button Grid.Column="2" x:Name="HeaderThemeBtn"',i)
    s=s[:i]+s[j:]
s=s.replace('       <Border Grid.Column="4" Height="42"', '       <Border Grid.Column="3" Height="42"')
s=s.replace('       <Button Grid.Column="2" x:Name="HeaderThemeBtn"', '       <Button Grid.Column="2" x:Name="HeaderThemeBtn"')
s=s.replace('      <Button x:Name="CloseButton" Content="×" Width="44" Height="38" Style="{StaticResource IconButtonStyle}" Click="Close_Click" ToolTip="Close" Foreground="#FFFFD9DE"/>', '      <Button x:Name="CloseButton" Content="×" Width="44" Height="38" Style="{StaticResource IconButtonStyle}" Click="Close_Click" ToolTip="Close" Foreground="White" Background="#D92D3F" BorderBrush="#FF66707A" BorderThickness="1" FontFamily="Segoe UI Symbol" FontWeight="Bold"/>')
p.write_text(s,encoding='utf-8')

# POS page: shift dropdown, shortcuts, remove search above (global search is handled in MainWindow), weighted barcode behavior.
p=Path('/mnt/data/build7_work/src/CashierGold.App/PosPage.xaml')
s=p.read_text(encoding='utf-8')
s=s.replace('<Page x:Class="CashierGold.App.PosPage" xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml" FlowDirection="RightToLeft" Background="{DynamicResource AppBackground}">', '<Page x:Class="CashierGold.App.PosPage" xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml" FlowDirection="RightToLeft" Background="{DynamicResource AppBackground}" Focusable="True" PreviewKeyDown="Page_PreviewKeyDown">')
old='<StackPanel Orientation="Horizontal" Margin="0,8,0,0"><Button x:Name="StartShiftButton" Content="بدء شفت جديد" Click="StartShift_Click" Style="{StaticResource GoldButtonStyle}" Margin="0,0,6,0"/><Button x:Name="CloseShiftButton" Content="تقفيل الشفت" Click="CloseShift_Click" Style="{StaticResource ActionButtonStyle}"/></StackPanel>'
new='''<Menu Margin="0,8,0,0" Background="Transparent" BorderThickness="0" HorizontalAlignment="Right">\n<MenuItem Header="🕒  الشفت" FontFamily="Segoe UI Emoji" FontWeight="SemiBold" Background="Transparent" Foreground="{DynamicResource TextBrush}" Padding="12,7">\n<MenuItem Header="بدء شفت جديد" Click="StartShift_Click"/>\n<MenuItem Header="تقفيل الشفت" Click="CloseShift_Click"/>\n</MenuItem>\n</Menu>'''
s=s.replace(old,new)
p.write_text(s,encoding='utf-8')

p=Path('/mnt/data/build7_work/src/CashierGold.App/PosPage.xaml.cs')
s=p.read_text(encoding='utf-8')
# replace Add weighted logic block
old='''        var p = db.Products.AsNoTracking().FirstOrDefault(x => x.IsActive && (x.Barcode == text || x.Name == text || x.Sku == text));\n        decimal barcodeQty = 0;\n        // Weighted products: the last 3 digits represent grams. Example 1000000250 = product 1000000 + 250g.\n        if (p == null && text.All(char.IsDigit) && text.Length > 3 && int.TryParse(text[^3..], out var grams) && grams > 0 && grams <= 999)\n        {\n            var baseCode = text[..^3];\n            p = db.Products.AsNoTracking().FirstOrDefault(x => x.IsActive && (x.Barcode == baseCode || x.Sku == baseCode));\n            if (p != null) barcodeQty = grams / 1000m;\n        }'''
new='''        var p = db.Products.AsNoTracking().FirstOrDefault(x => x.IsActive && (x.Barcode == text || x.Name == text || x.Sku == text));\n        decimal barcodeQty = 0;\n        // المنتجات المباعة بالوزن: آخر 3 أرقام من الباركود هي الجرامات.\n        // مثال: المنتج المسجل بكود أساس ينتهي بـ000، والكود الممسوح 5000000000250 يعني 250 جرام = 0.250 كجم.\n        if (p == null && text.All(char.IsDigit) && text.Length > 3 && int.TryParse(text[^3..], out var grams) && grams > 0 && grams <= 999)\n        {\n            var baseCode = text[..^3];\n            p = db.Products.AsNoTracking().FirstOrDefault(x => x.IsActive &&\n                (x.Barcode == baseCode || x.Sku == baseCode ||\n                 (x.Barcode.StartsWith(baseCode) && x.Barcode.EndsWith("000")) ||\n                 (x.Sku.StartsWith(baseCode) && x.Sku.EndsWith("000"))));\n            if (p != null) barcodeQty = grams / 1000m;\n        }'''
if old not in s: print('weighted old block not found')
s=s.replace(old,new)
# RefreshShiftStatus 12h
s=s.replace('ShiftStatus.Text=$"الشفت مفتوح منذ {sh.StartedAt:dd/MM/yyyy HH:mm}";', 'ShiftStatus.Text=$"الشفت مفتوح منذ {sh.StartedAt:dd/MM/yyyy hh:mm tt}";')
# confirmation start/close
s=s.replace('void StartShift_Click(object s,RoutedEventArgs e){using var db=new AppDbContext();ShiftService.Start(db,Session.CurrentUser?.BranchId??1,Session.CurrentUser?.Id??1);RefreshShiftStatus();MessageBox.Show("تم بدء الشفت الجديد.");}', '''void StartShift_Click(object s,RoutedEventArgs e)\n    {\n        if (MessageBox.Show("هل أنت متأكد من بدء شفت جديد؟", "Cashier Gold", MessageBoxButton.YesNo, MessageBoxImage.Question) != MessageBoxResult.Yes) return;\n        using var db=new AppDbContext();\n        ShiftService.Start(db,Session.CurrentUser?.BranchId??1,Session.CurrentUser?.Id??1);\n        RefreshShiftStatus();\n        MessageBox.Show("تم بدء الشفت الجديد.", "Cashier Gold", MessageBoxButton.OK, MessageBoxImage.Information);\n    }''')
s=s.replace('''        ShiftService.Close(db,sh);\n        MessageBox.Show("تم تقفيل الشفت بنجاح.","Cashier Gold",MessageBoxButton.OK,MessageBoxImage.Information);''', '''        if (MessageBox.Show("هل أنت متأكد من تقفيل الشفت؟", "Cashier Gold", MessageBoxButton.YesNo, MessageBoxImage.Question) != MessageBoxResult.Yes) return;\n        ShiftService.Close(db,sh);\n        MessageBox.Show("تم تقفيل الشفت بنجاح.","Cashier Gold",MessageBoxButton.OK,MessageBoxImage.Information);''')
# add keyboard handler before Cash_Click
needle='    void Cash_Click(object s, RoutedEventArgs e) => Pay("Cash");'
insert='''    void Page_PreviewKeyDown(object sender, KeyEventArgs e)\n    {\n        if (e.Key == Key.F5) { e.Handled = true; Pay("Cash"); }\n        else if (e.Key == Key.F8) { e.Handled = true; Pay("Card"); }\n    }\n\n'''
s=s.replace(needle,insert+needle)
p.write_text(s,encoding='utf-8')

# Sales page professional report and 12-hour time
p=Path('/mnt/data/build7_work/src/CashierGold.App/SalesPage.xaml')
s=p.read_text(encoding='utf-8')
s=s.replace('Binding="{Binding StartedAt,StringFormat=HH:mm}"', 'Binding="{Binding StartedAt,StringFormat=dd/MM/yyyy hh:mm tt}"')
s=s.replace('Binding="{Binding ClosedAt,StringFormat=HH:mm}"', 'Binding="{Binding ClosedAt,StringFormat=dd/MM/yyyy hh:mm tt}"')
p.write_text(s,encoding='utf-8')

p=Path('/mnt/data/build7_work/src/CashierGold.App/SalesPage.xaml.cs')
s=p.read_text(encoding='utf-8')
start=s.index(' void Open_Click')
end=s.index(' public class ShiftRow', start)
newmethod=''' void Open_Click(object s,RoutedEventArgs e)\n {\n  if((s as Button)?.Tag is not ShiftRow r)return;\n  using var db=new AppDbContext();\n  var currentSales=r.CashSales+r.CardSales;\n  var day=r.StartedAt.Date;\n  var previousSales=db.Sales.AsNoTracking().Where(x=>x.UserId==r.UserId&&x.BranchId==Session.CurrentUser!.BranchId&&!x.IsReturn&&x.CreatedAt.Date<day).OrderByDescending(x=>x.CreatedAt).ToList().GroupBy(x=>x.CreatedAt.Date).FirstOrDefault()?.Sum(x=>x.Total)??0m;\n  var change=previousSales==0m ? (currentSales>0m?100m:0m) : ((currentSales-previousSales)/previousSales)*100m;\n  var win=new Window{Title="تقرير الشفت",Width=720,Height=620,WindowStartupLocation=WindowStartupLocation.CenterOwner,Owner=Window.GetWindow(this),FlowDirection=LanguageManager.Direction,Background=(System.Windows.Media.Brush)Application.Current.FindResource("AppBackground")};\n  var scroll=new ScrollViewer{VerticalScrollBarVisibility=ScrollBarVisibility.Auto};\n  var panel=new StackPanel{Margin=new Thickness(24)};\n  panel.Children.Add(new TextBlock{Text=$"تقرير شفت {r.UserName}",FontSize=26,FontWeight=FontWeights.Bold,Foreground=(System.Windows.Media.Brush)Application.Current.FindResource("TextBrush")});\n  panel.Children.Add(new TextBlock{Text=$"{r.StartedAt:dd/MM/yyyy}  •  {r.StartedAt:hh:mm tt} - {(r.ClosedAt.HasValue?r.ClosedAt.Value.ToString("hh:mm tt"):"مفتوح")}",Foreground=(System.Windows.Media.Brush)Application.Current.FindResource("MutedTextBrush"),Margin=new Thickness(0,5,0,18)});\n  AddMetric(panel,"إجمالي البيع النقدي",r.CashSales);\n  AddMetric(panel,"إجمالي البيع بالبطاقة",r.CardSales);\n  AddMetric(panel,"دفع فاتورة لتاجر",r.TraderPayments);\n  AddMetric(panel,"شراء منتج للمحل",r.ShopPurchases);\n  panel.Children.Add(new Border{Height=1,Background=(System.Windows.Media.Brush)Application.Current.FindResource("BorderBrush"),Margin=new Thickness(0,16)});\n  panel.Children.Add(new TextBlock{Text="مقارنة المبيعات مع آخر يوم بيع لنفس المستخدم",FontSize=18,FontWeight=FontWeights.Bold,Foreground=(System.Windows.Media.Brush)Application.Current.FindResource("TextBrush")});\n  panel.Children.Add(new TextBlock{Text=$"اليوم: {currentSales:N2} ج.م     |     السابق: {previousSales:N2} ج.م",FontSize=16,Margin=new Thickness(0,8),Foreground=(System.Windows.Media.Brush)Application.Current.FindResource("TextBrush")});\n  var pctColor=change>=0 ? "#35D48A" : "#FF4F68";\n  var pct=new TextBlock{Text=$"{(change>=0?"▲":"▼")} {Math.Abs(change):N1}%",FontSize=30,FontWeight=FontWeights.Bold,Foreground=new System.Windows.Media.SolidColorBrush((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString(pctColor)),HorizontalAlignment=HorizontalAlignment.Center,Margin=new Thickness(0,6)};\n  panel.Children.Add(pct);\n  var bar=new ProgressBar{Minimum=0,Maximum=Math.Max(previousSales,currentSales,1),Value=currentSales,Height=14,Margin=new Thickness(0,8,0,18)};\n  panel.Children.Add(bar);\n  var close=new Button{Content="إغلاق",Style=(Style)Application.Current.FindResource("GoldButtonStyle"),Width=140,HorizontalAlignment=HorizontalAlignment.Center,Margin=new Thickness(0,10,0,0)};\n  close.Click+=(_,__)=>win.Close(); panel.Children.Add(close);\n  scroll.Content=panel; win.Content=scroll; win.ShowDialog();\n }\n\n static void AddMetric(StackPanel panel,string label,decimal value)\n {\n  var border=new Border{Background=(System.Windows.Media.Brush)Application.Current.FindResource("CardBrush"),BorderBrush=(System.Windows.Media.Brush)Application.Current.FindResource("BorderBrush"),BorderThickness=new Thickness(1),CornerRadius=new CornerRadius(10),Padding=new Thickness(14),Margin=new Thickness(0,5)};\n  var grid=new Grid(); grid.ColumnDefinitions.Add(new ColumnDefinition()); grid.ColumnDefinitions.Add(new ColumnDefinition{Width=GridLength.Auto});\n  grid.Children.Add(new TextBlock{Text=label,FontSize=15,Foreground=(System.Windows.Media.Brush)Application.Current.FindResource("MutedTextBrush")});\n  var v=new TextBlock{Text=$"{value:N2} ج.م",FontSize=18,FontWeight=FontWeights.Bold,Foreground=(System.Windows.Media.Brush)Application.Current.FindResource("TextBrush")}; Grid.SetColumn(v,1); grid.Children.Add(v); border.Child=grid; panel.Children.Add(border);\n }\n\n'''
s=s[:start]+newmethod+s[end:]
p.write_text(s,encoding='utf-8')

# Record requested changes
Path('/mnt/data/build7_work/BUILD-FIX27-REQUESTED-2026-10-06.txt').write_text('''Cashier Gold FIX27 BUILD7 requested changes:\n- Purchase/sale price fields in ProductEditor are blank for new products and show placeholders, not zero values.\n- Main toolbar global search removed.\n- Close button is a colored red square with X.\n- Shift actions are a hover submenu on Cashier page, with Yes/No confirmation for start and close.\n- F5 = cash payment, F8 = card payment.\n- Weighted barcode sales: last 3 digits are grams; quantity is grams/1000 kg, including base codes ending in 000.\n- Shift timestamps display 12-hour AM/PM.\n- Sales shift report is a professional dialog with organized totals and percentage comparison against the latest prior sales day for the same user.\n- Edit/delete actions use standalone colored emoji glyphs (no button box).\n''',encoding='utf-8')
