namespace CashierGold.Mobile;

public partial class App : Application
{
    public static string ServerUrl { get; set; } = "http://10.0.2.2:5080";
    public static string BranchCode { get; set; } = "MAIN";
    public static bool IsDark { get; set; } = true;

    public App()
    {
        InitializeComponent();
        MainPage = new NavigationPage(new LoginPage())
        {
            BarBackgroundColor = Color.FromArgb("#020F1F"),
            BarTextColor = Colors.White
        };
    }
}
