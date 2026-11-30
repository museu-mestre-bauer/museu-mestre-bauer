using System.ComponentModel;
using System.IO;
using System.Text.Json;
using System.Windows;
using System.Windows.Media;
using Acervo;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

internal static class Program
{
    [STAThread]
    public static void Main(string[] args)
    {
        if (args.Length != 0 && (args.Length != 2 || args[0] != "-data"))
        {
            MessageBox.Show("Uso: MuseuMestreBauer.exe [-data arquivo.json]", "Museu Mestre Bauer");
            return;
        }
        var path = args.Length == 2 ? args[1] : CatalogHost.DefaultDataPath;
        try
        {
            var server = CatalogHost.Build(path, 0);
            try
            {
                server.StartAsync().GetAwaiter().GetResult();
                var app = new Application();
                var origin = new Uri(CatalogHost.Url(server));
                app.Run(new CatalogWindow(origin));
            }
            finally
            {
                Task.Run(async () =>
                {
                    using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
                    try { await server.StopAsync(timeout.Token); }
                    finally { await server.DisposeAsync(); }
                }).GetAwaiter().GetResult();
            }
        }
        catch (Exception error)
        {
            MessageBox.Show(
                "Não foi possível iniciar o catálogo. Verifique o arquivo de dados e feche outras instâncias do programa.\n\n" + error.Message,
                "Museu Mestre Bauer", MessageBoxButton.OK, MessageBoxImage.Error);
        }
    }
}

internal sealed class CatalogWindow : Window
{
    private readonly WebView2 view = new();
    private readonly Uri origin;
    private bool checkingClose;
    private bool allowClose;

    public CatalogWindow(Uri origin)
    {
        this.origin = origin;
        Title = "Acervo | Museu Mestre Bauer";
        Width = 1250;
        Height = 850;
        MinWidth = 640;
        MinHeight = 480;
        WindowStartupLocation = WindowStartupLocation.CenterScreen;
        Background = new SolidColorBrush(Color.FromRgb(245, 243, 239));
        Content = view;
        Loaded += Initialize;
        Closing += ConfirmClose;
        Closed += (_, _) => view.Dispose();
    }

    private async void Initialize(object sender, RoutedEventArgs args)
    {
        Loaded -= Initialize;
        try
        {
            var profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Museu Mestre Bauer", "WebView2");
            var environment = await CoreWebView2Environment.CreateAsync(userDataFolder: profile);
            await view.EnsureCoreWebView2Async(environment);
            view.CoreWebView2.Settings.AreDevToolsEnabled = false;
            view.CoreWebView2.Settings.IsStatusBarEnabled = false;
            view.CoreWebView2.NewWindowRequested += (_, request) => request.Handled = true;
            view.CoreWebView2.NavigationStarting += (_, request) =>
            {
                request.Cancel = !Uri.TryCreate(request.Uri, UriKind.Absolute, out var location)
                    || location.Scheme != origin.Scheme || location.Authority != origin.Authority;
            };
            await EnablePreferences(profile);
            view.Source = origin;
        }
        catch (WebView2RuntimeNotFoundException)
        {
            MessageBox.Show(this, "Instale o Microsoft Edge WebView2 Runtime e abra o aplicativo novamente.",
                Title, MessageBoxButton.OK, MessageBoxImage.Information);
            Close();
        }
        catch (Exception error)
        {
            if (!IsLoaded) return;
            MessageBox.Show(this, "Não foi possível abrir a interface.\n\n" + error.Message,
                Title, MessageBoxButton.OK, MessageBoxImage.Error);
            Close();
        }
    }

    private async void ConfirmClose(object? sender, CancelEventArgs args)
    {
        if (allowClose || view.CoreWebView2 is null) return;
        args.Cancel = true;
        if (checkingClose) return;
        checkingClose = true;
        try
        {
            await Task.Yield();
            var result = await view.ExecuteScriptAsync("window.bauerCloseState?.()");
            if (result == "\"saving\"")
            {
                MessageBox.Show(this, "Aguarde o término da gravação antes de fechar.",
                    Title, MessageBoxButton.OK, MessageBoxImage.Information);
                return;
            }
            if (result == "\"dirty\"" && MessageBox.Show(this, "Descartar as alterações não salvas?",
                Title, MessageBoxButton.YesNo, MessageBoxImage.Warning, MessageBoxResult.No) != MessageBoxResult.Yes)
                return;
        }
        catch (Exception error) when (error is InvalidOperationException or System.Runtime.InteropServices.COMException) { }
        finally { checkingClose = false; }
        allowClose = true;
        Close();
    }

    private static bool ValidPreference(string key, string value) => key switch
    {
        "bauer-view" => value is "gallery" or "table",
        "bauer-sidebar" => value is "collapsed" or "expanded",
        _ => false
    };

    private async Task EnablePreferences(string profile)
    {
        var path = Path.Combine(Path.GetDirectoryName(profile)!, "preferencias.json");
        Dictionary<string, string> preferences = new();
        try
        {
            if (File.Exists(path))
                preferences = JsonSerializer.Deserialize<Dictionary<string, string>>(File.ReadAllText(path)) ?? new();
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException) { }

        var values = preferences.Where(pair => ValidPreference(pair.Key, pair.Value)).ToDictionary();
        // O servidor local escolhe uma nova porta ao iniciar, e o armazenamento do navegador é separado por porta.
        await view.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(
            "if (location.origin === " + JsonSerializer.Serialize(origin.GetLeftPart(UriPartial.Authority)) +
            ") { for (const [key, value] of Object.entries(" + JsonSerializer.Serialize(values) +
            ")) { if (localStorage.getItem(key) === null) localStorage.setItem(key, value); } }");
        view.CoreWebView2.WebMessageReceived += (_, message) =>
        {
            if (!Uri.TryCreate(message.Source, UriKind.Absolute, out var source) ||
                source.GetLeftPart(UriPartial.Authority) != origin.GetLeftPart(UriPartial.Authority))
                return;
            try
            {
                var change = JsonSerializer.Deserialize<Dictionary<string, string>>(message.WebMessageAsJson);
                if (change is null || !change.TryGetValue("key", out var key) || !change.TryGetValue("value", out var value)
                    || !ValidPreference(key, value))
                    return;
                values[key] = value;
                Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                File.WriteAllText(path, JsonSerializer.Serialize(values));
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException) { }
        };
    }
}
