using System.Windows; using System.Windows.Controls; using CashierGold.Core; using CashierGold.Infrastructure; using Microsoft.EntityFrameworkCore;
namespace CashierGold.App;
public partial class UsersPage:Page
{
 public UsersPage(){InitializeComponent();Load();}
 void Load(){if(!Session.IsOwner){Grid.ItemsSource=null;return;}using var db=new AppDbContext();Grid.ItemsSource=db.Users.Where(x=>x.UserName!="gold").OrderBy(x=>x.UserName).AsNoTracking().ToList();}
 static bool IsSystemAdmin(AppUser u)=>u.UserName.Equals("gold",StringComparison.OrdinalIgnoreCase)||u.Role.Equals("Admin",StringComparison.OrdinalIgnoreCase);
 void Refresh_Click(object s,RoutedEventArgs e)=>Load();
 void Delete_Click(object s,RoutedEventArgs e){if(!Session.IsOwner){LanguageManager.Box(LanguageManager.T("إدارة المستخدمين لصاحب الشركة أو مدير النظام فقط."));return;}if((s as Button)?.Tag is not AppUser u)return;if(IsSystemAdmin(u)){LanguageManager.Box(LanguageManager.T("لا يمكن تعديل أو حذف مدير النظام."));return;}if(LanguageManager.Box(LanguageManager.T($"حذف المستخدم {u.UserName}؟"),"Cashier Gold",MessageBoxButton.YesNo,MessageBoxImage.Warning)!=MessageBoxResult.Yes)return;using var db=new AppDbContext();var x=db.Users.Find(u.Id);if(x!=null){x.IsActive=false;db.SaveChanges();_=CentralClient.PushOwnerUserAsync(x.UserName,x.PasswordHash,x.Role,x.DisplayName,false);}Load();}
 void Add_Click(object s,RoutedEventArgs e){if(!Session.IsOwner){LanguageManager.Box(LanguageManager.T("إدارة المستخدمين لصاحب الشركة أو مدير النظام فقط."));return;}var w=new UserEditor();if(w.ShowDialog()==true){try{using var db=new AppDbContext();db.Users.Add(w.User);db.SaveChanges();_=CentralClient.PushOwnerUserAsync(w.User.UserName,w.User.PasswordHash,w.User.Role,w.User.DisplayName,w.User.IsActive);Load();}catch(Exception ex){LanguageManager.Box(ex.Message);}}}
 void Edit_Click(object s,RoutedEventArgs e)
 {
  if(!Session.IsOwner){LanguageManager.Box(LanguageManager.T("إدارة المستخدمين لصاحب الشركة أو مدير النظام فقط."));return;}
  if((s as Button)?.Tag is not AppUser u)return;
  if(IsSystemAdmin(u)){LanguageManager.Box(LanguageManager.T("لا يمكن تعديل مدير النظام."));return;}
  var w=new UserEditor(u);
  if(w.ShowDialog()!=true)return;
  try
  {
   using var db=new AppDbContext();
   var x=db.Users.Find(u.Id);
   if(x==null)return;
   x.UserName=w.User.UserName;
   x.DisplayName=w.User.DisplayName;
   x.Role=w.User.Role;
   x.BranchId=w.User.BranchId;
   x.IsActive=w.User.IsActive;
   if(!string.IsNullOrWhiteSpace(w.NewPassword)) x.PasswordHash=PasswordSecurity.HashPassword(w.NewPassword);
   db.SaveChanges();
   _=CentralClient.PushOwnerUserAsync(x.UserName,x.PasswordHash,x.Role,x.DisplayName,x.IsActive);
   Load();
  }
  catch(Exception ex){LanguageManager.Box(ex.Message);}
 }
}
public class UserEditor:Window
{
 public AppUser User{get;private set;}=new(); public string NewPassword=>pass.Password;
 readonly TextBox name=new(){Tag=LanguageManager.T("اسم المستخدم")},display=new(){Tag=LanguageManager.T("الاسم الظاهر")}; readonly PasswordBox pass=new(){Tag=LanguageManager.T("أدخل كلمة المرور")}; readonly ComboBox role=new(),branch=new(); readonly bool isEdit;
 public UserEditor():this(null){}
 public UserEditor(AppUser? existing)
 {
  isEdit=existing!=null;
  bool ar=LanguageManager.IsArabic;
  Title=LanguageManager.T(isEdit?"تعديل مستخدم":"إضافة مستخدم");
  Width=480; MinWidth=450; SizeToContent=SizeToContent.Height;
  Owner=UiKit.ActiveWindow() is {IsVisible:true} ow?ow:null;
  WindowStartupLocation=Owner!=null?WindowStartupLocation.CenterOwner:WindowStartupLocation.CenterScreen;
  FlowDirection=LanguageManager.Direction;

  var p=new StackPanel{Margin=new Thickness(26,18,26,22),FlowDirection=LanguageManager.Direction};
  void AddLbl(string t){var l=new TextBlock{Text=t,FontSize=13,FontWeight=FontWeights.SemiBold,Margin=new Thickness(4,8,4,4)};l.SetResourceReference(TextBlock.ForegroundProperty,"MutedTextBrush");p.Children.Add(l);}

  AddLbl(LanguageManager.T("اسم المستخدم")); p.Children.Add(name);
  AddLbl(LanguageManager.T("الاسم الظاهر")); p.Children.Add(display);
  AddLbl(LanguageManager.T(isEdit?"كلمة المرور (اختياري للتعديل)":"كلمة المرور")); p.Children.Add(pass);

  AddLbl(LanguageManager.T("الصلاحية"));
  role.Margin=new Thickness(4); role.HorizontalContentAlignment=HorizontalAlignment.Stretch;
  role.ItemsSource=new[]{"Cashier","Manager","Owner"};
  p.Children.Add(role);

  AddLbl(LanguageManager.T("الفرع"));
  branch.Margin=new Thickness(4); branch.HorizontalContentAlignment=HorizontalAlignment.Stretch;
  var branchText=new FrameworkElementFactory(typeof(TextBlock));
  branchText.SetBinding(TextBlock.TextProperty,new System.Windows.Data.Binding("Name"));
  branch.ItemTemplate=new DataTemplate{VisualTree=branchText};
  branch.SelectedValuePath="Id";
  using(var db=new AppDbContext()){branch.ItemsSource=db.Branches.AsNoTracking().OrderBy(x=>x.Name).ToList();}
  p.Children.Add(branch);

  var btns=new StackPanel{Orientation=Orientation.Horizontal,HorizontalAlignment=HorizontalAlignment.Right,Margin=new Thickness(0,18,0,0),FlowDirection=LanguageManager.Direction};
  var save=UiKit.DialogButton(ar?"حفظ":"Save",true);
  save.Margin=new Thickness(0);
  save.Click+=(_,__)=>Save();
  var cancel=UiKit.DialogButton(ar?"إلغاء":"Cancel",false);
  cancel.IsCancel=true;
  cancel.Margin=ar?new Thickness(0,0,10,0):new Thickness(10,0,0,0);
  cancel.Click+=(_,__)=>{DialogResult=false;Close();};
  btns.Children.Add(save); btns.Children.Add(cancel); p.Children.Add(btns);

  if(existing!=null){name.Text=existing.UserName;display.Text=existing.DisplayName;role.SelectedItem=existing.Role;branch.SelectedValue=existing.BranchId;User=new AppUser{Id=existing.Id,UserName=existing.UserName,DisplayName=existing.DisplayName,Role=existing.Role,BranchId=existing.BranchId,PasswordHash=existing.PasswordHash,IsActive=existing.IsActive};}
  else {role.SelectedIndex=0;if(branch.Items.Count>0)branch.SelectedIndex=0;}

  UiKit.Chrome(this,Title,isEdit?"edit":"users",p,darkGlass:true);
  Loaded+=(_,__)=>name.Focus();
 }
 void Save()
 {
  if(string.IsNullOrWhiteSpace(name.Text)||(!isEdit&&string.IsNullOrWhiteSpace(pass.Password))){LanguageManager.Box(LanguageManager.T("اسم المستخدم وكلمة المرور مطلوبان."));return;}
  User.UserName=name.Text.Trim();User.DisplayName=string.IsNullOrWhiteSpace(display.Text)?name.Text.Trim():display.Text.Trim();User.Role=role.SelectedItem?.ToString()??"Cashier";User.BranchId=branch.SelectedValue is int id?id:User.BranchId??1;User.IsActive=true;
  if(!isEdit)User.PasswordHash=PasswordSecurity.HashPassword(pass.Password);
  DialogResult=true;Close();
 }
}
