namespace CashierGold.Mobile;

public partial class LoginPage : ContentPage
{
    private readonly ApiService _api = new();
    public LoginPage() => InitializeComponent();

    async void Login_Clicked(object sender, EventArgs e)
    {
        StatusLabel.Text = "جاري الاتصال...";
        App.ServerUrl = ServerEntry.Text?.Trim() ?? "";
        App.BranchCode = BranchEntry.Text?.Trim() ?? "MAIN";
        try
        {
            var result = await _api.LoginAsync(UserEntry.Text?.Trim() ?? "", PasswordEntry.Text ?? "", App.BranchCode);
            if (!result.Ok) { StatusLabel.Text = result.Message; return; }
            await Navigation.PushAsync(new DashboardPage(result.DisplayName));
        }
        catch (Exception ex) { StatusLabel.Text = "تعذر الاتصال بالخادم. تأكد من الرابط والشبكة."; System.Diagnostics.Debug.WriteLine(ex); }
    }
}
