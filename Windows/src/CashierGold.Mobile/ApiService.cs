using System.Net.Http.Json;

namespace CashierGold.Mobile;

public sealed class ApiService
{
    private readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(10) };

    private string Url(string path) => App.ServerUrl.TrimEnd('/') + path;

    public async Task<MobileLoginResponse> LoginAsync(string user, string password, string branch)
    {
        var response = await _http.PostAsJsonAsync(Url("/api/mobile/login"), new { userName = user, password, branchCode = branch });
        if (!response.IsSuccessStatusCode) return new MobileLoginResponse { Ok = false, Message = $"تعذر الاتصال بالخادم ({(int)response.StatusCode})" };
        return await response.Content.ReadFromJsonAsync<MobileLoginResponse>() ?? new MobileLoginResponse { Message = "استجابة غير صحيحة من الخادم." };
    }

    public async Task<DashboardSummary?> GetDashboardAsync(string branch)
    {
        return await _http.GetFromJsonAsync<DashboardSummary>(Url($"/api/mobile/summary?branchCode={Uri.EscapeDataString(branch)}"));
    }

    public async Task<bool> HealthAsync()
    {
        try { return (await _http.GetAsync(Url("/health"))).IsSuccessStatusCode; }
        catch { return false; }
    }
}
