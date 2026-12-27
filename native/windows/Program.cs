using System.Net.Http;
using System.Net.WebSockets;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;

namespace Krikbuzz;

static class Program
{
    [STAThread]
    static void Main(string[] args)
    {
        var url = args.FirstOrDefault() ?? Environment.GetEnvironmentVariable("KRIKBUZZ_URL") ?? "https://krikbuzz-live-9pm2.onrender.com";
        if (!Uri.TryCreate(url, UriKind.Absolute, out var server) || server.Scheme is not ("http" or "https"))
        {
            MessageBox.Show("Set KRIKBUZZ_URL to the match server URL.");
            return;
        }
        var query = server.Query.TrimStart('?').Split('&');
        var selected = query.FirstOrDefault(item => item.StartsWith("match="))?[6..];
        var match = selected == "demo" || server.AbsolutePath == "/demo" ? "demo" :
            System.Text.RegularExpressions.Regex.IsMatch(selected ?? "", @"^espn-[0-9]+-[0-9]+$") ? selected! : "featured";
        var origin = new UriBuilder(server) { Path = "/", Query = "", Fragment = "" }.Uri;
        new Application().Run(new ScoreWindow(origin, match));
    }
}

sealed class ScoreWindow : Window
{
    readonly CancellationTokenSource lifetime = new();
    readonly HttpClient http = new();
    readonly Uri server;
    readonly string match;
    readonly Border background = new() { BorderThickness = new Thickness(1), BorderBrush = new SolidColorBrush(Color.FromRgb(99, 121, 88)), CornerRadius = new CornerRadius(12), Padding = new Thickness(11) };
    readonly Button title = new() { Content = "Connecting…", FontFamily = new FontFamily("Consolas"), FontSize = 15, Padding = new Thickness(5), Background = Brushes.Transparent, Foreground = new SolidColorBrush(Color.FromRgb(202, 250, 114)), BorderThickness = new Thickness(0) };
    readonly TextBlock details = new() { Foreground = Brushes.White, TextWrapping = TextWrapping.Wrap };
    readonly StackPanel expanded = new() { Visibility = Visibility.Collapsed };
    readonly Slider opacity = new() { Minimum = 55, Maximum = 100, Value = 94, ToolTip = "Background opacity" };
    readonly ComboBox theme = new() { ItemsSource = new[] { "Solid", "Glass", "High contrast" }, SelectedIndex = 0 };
    int seq;
    JsonElement score;
    string recent = "";
    bool live;

    public ScoreWindow(Uri server, string match)
    {
        this.server = server;
        this.match = match;
        Title = "Krikbuzz Score";
        Width = 250;
        SizeToContent = SizeToContent.Height;
        Top = SystemParameters.WorkArea.Top + 14;
        Left = SystemParameters.WorkArea.Right - Width - 14;
        WindowStyle = WindowStyle.None;
        AllowsTransparency = true;
        Background = Brushes.Transparent;
        ResizeMode = ResizeMode.NoResize;
        Topmost = true;
        ShowActivated = false;
        var layout = new StackPanel();
        var heading = new DockPanel();
        var drag = new TextBlock { Text = "⋮ ", Foreground = Brushes.LightGreen, VerticalAlignment = VerticalAlignment.Center, Cursor = Cursors.SizeAll };
        drag.MouseLeftButtonDown += (_, _) => DragMove();
        heading.Children.Add(drag);
        heading.Children.Add(title);
        layout.Children.Add(heading);
        expanded.Children.Add(details);
        expanded.Children.Add(new TextBlock { Text = "Appearance", Foreground = Brushes.White, Margin = new Thickness(0, 4, 0, 2) });
        expanded.Children.Add(theme);
        expanded.Children.Add(new TextBlock { Text = "Background opacity", Foreground = Brushes.White });
        expanded.Children.Add(opacity);
        var close = new Button { Content = "Unpin", Margin = new Thickness(0, 6, 0, 0) };
        close.Click += (_, _) => Close();
        expanded.Children.Add(close);
        layout.Children.Add(expanded);
        background.Child = layout;
        Content = background;
        UpdateAppearance();
        title.Click += (_, _) =>
        {
            var opening = expanded.Visibility == Visibility.Collapsed;
            expanded.Visibility = opening ? Visibility.Visible : Visibility.Collapsed;
            var bounds = SystemParameters.WorkArea;
            var previousRight = Left + Width;
            var nearRight = Left + Width / 2 > bounds.Left + bounds.Width / 2;
            Width = opening ? 342 : 250;
            if (nearRight) Left = previousRight - Width;
        };
        opacity.ValueChanged += (_, _) => UpdateAppearance();
        theme.SelectionChanged += (_, _) => UpdateAppearance();
        Loaded += async (_, _) => await Follow();
        Closed += (_, _) => lifetime.Cancel();
    }

    void UpdateAppearance()
    {
        byte alpha = (byte)(opacity.Value * 255 / 100);
        background.Background = new SolidColorBrush(theme.SelectedIndex switch
        {
            1 => Color.FromArgb(alpha, 57, 74, 59),
            2 => Color.FromArgb(alpha, 0, 0, 0),
            _ => Color.FromArgb(alpha, 24, 34, 23)
        });
    }

    void Draw()
    {
        if (score.ValueKind == JsonValueKind.Undefined) return;
        string Team() => score.GetProperty("team").GetString() ?? "";
        title.Content = $"{Team()} {score.GetProperty("runs")}/{score.GetProperty("wickets")} · {score.GetProperty("overs")} ov {(live ? "•" : "◌")}";
        var needed = score.GetProperty("needed");
        var rate = score.GetProperty("runRate");
        details.Text = $"RR {(rate.ValueKind == JsonValueKind.Null ? "–" : rate.ToString())}" +
            (needed.ValueKind == JsonValueKind.Null ? "" : $" · Need {needed} from {score.GetProperty("ballsLeft")}") +
            $"\n{string.Join(" · ", score.GetProperty("active").EnumerateArray().Select(name => name.GetString()))}\n{recent}";
    }

    async Task Follow()
    {
        while (!lifetime.IsCancellationRequested)
        {
            try
            {
                if (match == "demo") await Connect(lifetime.Token);
                else await FollowReal(lifetime.Token);
            }
            catch (Exception error) when (error is HttpRequestException or WebSocketException or IOException or JsonException or OperationCanceledException)
            {
                if (lifetime.IsCancellationRequested) break;
                live = false;
                if (match == "demo") Draw();
                else if (title.Content is string value && !value.EndsWith("◌")) title.Content = value.TrimEnd(' ', '•') + " ◌";
                try { await Task.Delay(1500, lifetime.Token); }
                catch (OperationCanceledException) { break; }
            }
        }
    }

    async Task FollowReal(CancellationToken ct)
    {
        using var json = JsonDocument.Parse(await http.GetStringAsync(new Uri(server, $"api/cricket/{match}"), ct));
        var root = json.RootElement;
        var fixture = root.GetProperty("match");
        var teams = fixture.GetProperty("teams").EnumerateArray().ToArray();
        if (teams.Length == 0) throw new IOException("No teams in cricket feed");
        var batting = fixture.GetProperty("battingTeamId").GetString();
        string Score(JsonElement team) => team.GetProperty("score").GetString() ?? "";
        var lead = teams.FirstOrDefault(team => team.GetProperty("id").GetString() == batting && Score(team).Length > 0);
        if (lead.ValueKind == JsonValueKind.Undefined) lead = teams.FirstOrDefault(team => Score(team).Length > 0);
        if (lead.ValueKind == JsonValueKind.Undefined) lead = teams[0];
        var indicator = root.GetProperty("stale").GetBoolean() ? " ◌" : fixture.GetProperty("state").GetString() == "live" ? " •" : "";
        title.Content = $"{lead.GetProperty("code")} {Score(lead).Split(" (")[0]}{indicator}";
        details.Text = string.Join("\n", teams.Select(team => $"{team.GetProperty("name")} {Score(team)}")) +
            "\n" + fixture.GetProperty("detail").GetString();
        await Task.Delay(3000, ct);
    }

    async Task Connect(CancellationToken ct)
    {
        if (seq == 0)
        {
            using var snapshot = JsonDocument.Parse(await http.GetStringAsync(new Uri(server, "api/matches/demo/snapshot"), ct));
            seq = snapshot.RootElement.GetProperty("seq").GetInt32();
            score = snapshot.RootElement.GetProperty("score").Clone();
            Draw();
        }
        var path = new UriBuilder(new Uri(server, $"ws?matchId=demo&since={seq}")) { Scheme = server.Scheme == "https" ? "wss" : "ws" };
        using var ws = new ClientWebSocket();
        await ws.ConnectAsync(path.Uri, ct);
        var buffer = new byte[8192];
        while (!ct.IsCancellationRequested)
        {
            using var message = new MemoryStream();
            WebSocketReceiveResult part;
            do
            {
                part = await ws.ReceiveAsync(new ArraySegment<byte>(buffer), ct);
                if (part.MessageType == WebSocketMessageType.Close) throw new IOException("Score stream closed");
                await message.WriteAsync(buffer.AsMemory(0, part.Count), ct);
                if (message.Length > 262144) throw new IOException("Score update too large");
            } while (!part.EndOfMessage);
            message.Position = 0;
            using var json = await JsonDocument.ParseAsync(message, cancellationToken: ct);
            var update = json.RootElement;
            var type = update.GetProperty("type").GetString();
            if (type == "ready")
            {
                if (update.GetProperty("seq").GetInt32() < seq) { seq = 0; throw new IOException("Match restarted"); }
                live = true;
            }
            if (type == "ball")
            {
                int latest = update.GetProperty("seq").GetInt32();
                if (latest <= seq) continue;
                if (latest != seq + 1) throw new IOException("Delivery sequence has a gap");
                seq = latest;
                score = update.GetProperty("nextScore").Clone();
                recent = $"{update.GetProperty("event")} · {update.GetProperty("batter")}";
            }
            Draw();
        }
    }
}
