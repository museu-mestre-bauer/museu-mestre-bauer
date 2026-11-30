using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;

namespace Acervo;

public static class CatalogHost
{
    private const int AttachmentLimit = 200_000_000;
    private const int RequestLimit = (AttachmentLimit + 2) / 3 * 4 + 12 * 1024 * 1024;

    public static string DefaultDataPath => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Museu Mestre Bauer", "acervo.json");

    public static WebApplication Build(string dataPath, int port, bool hosted = false, IPAddress? address = null)
    {
        var username = Environment.GetEnvironmentVariable("ACERVO_USUARIO");
        var password = Environment.GetEnvironmentVariable("ACERVO_SENHA");
        if (hosted && (string.IsNullOrEmpty(username) || string.IsNullOrEmpty(password) || username.Contains(':')))
            throw new InvalidOperationException("Defina ACERVO_USUARIO e ACERVO_SENHA para hospedar o catálogo.");

        var builder = WebApplication.CreateSlimBuilder(new WebApplicationOptions { Args = [] });
        builder.WebHost.ConfigureKestrel(options =>
        {
            options.AddServerHeader = false;
            options.Limits.MaxRequestBodySize = RequestLimit;
            options.Listen(address ?? IPAddress.Loopback, port);
        });
        builder.Services.AddSingleton(_ => new Inventory(dataPath));
        var app = builder.Build();
        var db = app.Services.GetRequiredService<Inventory>();
        var credentials = Encoding.UTF8.GetBytes($"{username}:{password}");
        app.Use(async (context, next) =>
        {
            context.Response.Headers.XContentTypeOptions = "nosniff";
            context.Response.Headers.ContentSecurityPolicy =
                "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'";
            if (hosted)
            {
                if (!Authorized(context.Request, credentials))
                {
                    context.Response.Headers.WWWAuthenticate = "Basic realm=\"Museu Mestre Bauer\", charset=\"UTF-8\"";
                    context.Response.StatusCode = 401;
                    return;
                }
            }
            else if (context.Request.Host.Host != "127.0.0.1" ||
                context.Request.Host.Port != context.Connection.LocalPort)
            {
                context.Response.StatusCode = 403;
                return;
            }
            await next(context);
        });

        app.MapGet("/", () => Asset("index.html", "text/html; charset=utf-8"));
        app.MapGet("/app.js", () => Asset("app.js", "text/javascript; charset=utf-8"));
        app.MapGet("/style.css", () => Asset("style.css", "text/css; charset=utf-8"));
        app.MapGet("/logo-do-museu", () => Logo(dataPath));
        app.MapGet("/api/acervo", (HttpRequest request) => Read(db.Read(), request));
        app.MapPut("/api/acervo", (HttpRequest request, CancellationToken token) => Update(db, request, token));
        return app;
    }

    public static string Url(WebApplication app) => app.Services.GetRequiredService<IServer>()
        .Features.Get<IServerAddressesFeature>()!.Addresses.Single();

    internal static IResult Error(string message, int status) => Results.Json(new { error = message }, statusCode: status);

    private static bool Authorized(HttpRequest request, byte[] expected)
    {
        if (!AuthenticationHeaderValue.TryParse(request.Headers.Authorization, out var auth) ||
            !auth.Scheme.Equals("Basic", StringComparison.OrdinalIgnoreCase) || auth.Parameter is null)
            return false;
        try { return CryptographicOperations.FixedTimeEquals(expected, Convert.FromBase64String(auth.Parameter)); }
        catch (FormatException) { return false; }
    }

    private static IResult Asset(string name, string type) => Results.Stream(
        typeof(CatalogHost).Assembly.GetManifestResourceStream($"Web.{name}")!, type);

    private static IResult Logo(string dataPath)
    {
        foreach (var name in new[] { "logo.png", "logo.jpg", "logo.jpeg" })
        {
            var file = new FileInfo(Path.Combine(Path.GetDirectoryName(Path.GetFullPath(dataPath))!, name));
            if (!file.Exists || file.Length > 4 * 1024 * 1024) continue;
            var bytes = File.ReadAllBytes(file.FullName);
            if (bytes.AsSpan().StartsWith(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 }))
                return Results.File(bytes, "image/png");
            if (bytes.AsSpan().StartsWith(new byte[] { 255, 216, 255 }))
                return Results.File(bytes, "image/jpeg");
        }
        return Results.NotFound();
    }

    private static IResult Read(Snapshot snapshot, HttpRequest request)
    {
        request.HttpContext.Response.Headers.CacheControl = "no-store";
        if (request.Query["backup"] == "1")
            return Results.Stream(stream => Inventory.WriteSnapshot(stream, snapshot, request.HttpContext.RequestAborted),
                "application/json", fileDownloadName: "acervo.json");

        string? photoId = request.Query["fotos"];
        string? attachmentId = request.Query["anexo"];
        string? coverId = request.Query["capa"];
        var id = photoId ?? attachmentId ?? coverId;
        if (string.IsNullOrEmpty(id)) return Results.Json(Inventory.Listing(snapshot));

        var item = snapshot.Records.Find(record => record["id"] == id);
        if (item is null) return Error("Ficha não encontrada.", 404);
        if (photoId is not null)
            return Results.Text(item.GetValueOrDefault("fotos") ?? "[]", "application/json");
        if (photoId is null && attachmentId is null)
            return Cover(item.GetValueOrDefault("fotos"));
        if (item.GetValueOrDefault("anexo") is not { Length: > 0 } encoded ||
            item.GetValueOrDefault("anexo_nome") is not { Length: > 0 } name)
            return Error("Arquivo de referência não encontrado.", 404);
        return Results.Stream(stream => Download(stream, encoded, request.HttpContext.RequestAborted),
            "application/octet-stream", fileDownloadName: name);
    }

    private static IResult Cover(string? photos)
    {
        if (string.IsNullOrEmpty(photos)) return Results.NoContent();
        try
        {
            var first = JsonSerializer.Deserialize<string[]>(photos)?.FirstOrDefault();
            var separator = first?.IndexOf(',') ?? -1;
            if (separator < 0) return Results.NoContent();
            var mime = first![..separator] switch
            {
                "data:image/png;base64" => "image/png",
                "data:image/jpeg;base64" => "image/jpeg",
                _ => null
            };
            return mime is null ? Results.NoContent() : Results.Bytes(Convert.FromBase64String(first[(separator + 1)..]), mime);
        }
        catch (JsonException) { return Results.NoContent(); }
        catch (FormatException) { return Results.NoContent(); }
    }

    private static async Task Download(Stream stream, string encoded, CancellationToken token)
    {
        var bytes = new byte[49152];
        for (var offset = 0; offset < encoded.Length; offset += 65536)
        {
            if (!Convert.TryFromBase64Chars(encoded.AsSpan(offset, Math.Min(65536, encoded.Length - offset)), bytes, out var count))
                throw new InvalidDataException("Arquivo de referência inválido.");
            await stream.WriteAsync(bytes.AsMemory(0, count), token);
        }
    }

    private static async Task<IResult> Update(Inventory db, HttpRequest request, CancellationToken token)
    {
        request.HttpContext.Response.Headers.CacheControl = "no-store";
        if (request.Headers["X-Acervo"] != "1") return Error("Requisição inválida.", 403);
        Edit? edit;
        try { edit = await JsonSerializer.DeserializeAsync<Edit>(request.Body, Inventory.JsonOptions, token); }
        catch (BadHttpRequestException ex) when (ex.StatusCode == 413)
        {
            return Error("Envio acima do limite. Use um arquivo de até 200 MB.", 413);
        }
        catch (JsonException) { return Error("Ficha inválida.", 400); }
        if (edit?.Record is not { } item || !Guid.TryParseExact(item.GetValueOrDefault("id"), "D", out _))
            return Error("Identificador inválido.", 400);

        foreach (var (key, value) in item.ToArray())
        {
            if (value is null) return Error("Campo da ficha inválido.", 400);
            if (key is "id" or "anexo" or "anexo_nome") continue;
            if (key == "fotos")
            {
                if (!ValidPhotos(value)) return Error("Use até quatro imagens JPEG ou PNG de até 2 MB cada.", 400);
            }
            else
            {
                if (!Inventory.Labels.ContainsKey(key) || Encoding.UTF8.GetByteCount(value) > 24000)
                    return Error("Campo da ficha inválido.", 400);
                item[key] = value.Trim();
            }
        }
        if (string.IsNullOrWhiteSpace(item.GetValueOrDefault("tombo")) ||
            string.IsNullOrWhiteSpace(item.GetValueOrDefault("titulo")))
            return Error("Preencha o número de identificação e o nome da peça.", 400);
        if (item.TryGetValue("anexo", out var attachment) != item.TryGetValue("anexo_nome", out var name) ||
            string.IsNullOrEmpty(attachment) != string.IsNullOrEmpty(name))
            return Error("Informe o nome e o conteúdo do arquivo de referência.", 400);
        if (attachment is { Length: > 0 } && (!ValidName(name!) || !ValidBase64(attachment, AttachmentLimit)))
            return Error("Arquivo de referência inválido. Use um nome válido e um arquivo de até 200 MB.", 400);
        try { return await db.Save(edit, item, token); }
        catch (IOException) { return Error("Falha ao salvar no disco.", 500); }
        catch (UnauthorizedAccessException) { return Error("Sem permissão para salvar o acervo.", 500); }
    }

    private static bool ValidName(string name) => Encoding.UTF8.GetByteCount(name) <= 255
        && !string.IsNullOrWhiteSpace(name) && name is not ("." or "..")
        && name.IndexOfAny(['/', '\\', ':']) < 0 && !name.Any(char.IsControl);

    private static bool ValidBase64(ReadOnlySpan<char> encoded, int limit)
    {
        if (encoded.IsEmpty || encoded.Length % 4 != 0 || encoded.Length > (limit + 2) / 3 * 4)
            return false;
        var padding = encoded[^1] != '=' ? 0 : encoded[^2] == '=' ? 2 : 1;
        return encoded.Length / 4 * 3 - padding <= limit &&
            encoded[..(encoded.Length - padding)].IndexOfAnyExcept(
                "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/") < 0;
    }

    private static bool ValidPhotos(string value)
    {
        if (value.Length > 12 * 1024 * 1024) return false;
        string[]? photos;
        try { photos = JsonSerializer.Deserialize<string[]>(value); }
        catch (JsonException) { return false; }
        if (photos is null || photos.Length > 4) return false;
        foreach (var photo in photos)
        {
            if (photo is null) return false;
            var comma = photo.IndexOf(',');
            if (comma < 0) return false;
            var prefix = photo[..comma];
            var encoded = photo.AsSpan(comma + 1);
            if (encoded.Length < 12 || !ValidBase64(encoded, 2 * 1024 * 1024)) return false;
            if (prefix == "data:image/png;base64" && encoded.StartsWith("iVBORw0KGgo")) continue;
            if (prefix == "data:image/jpeg;base64" && encoded.StartsWith("/9j/")) continue;
            return false;
        }
        return true;
    }
}

internal static class Program
{
    public static async Task<int> Main(string[] args)
    {
        var hosted = false;
        var path = CatalogHost.DefaultDataPath;
        var endpoint = new IPEndPoint(IPAddress.Loopback, 18473);
        for (var i = 0; i < args.Length; i++)
        {
            switch (args[i])
            {
                case "-serve":
                    hosted = true;
                    break;
                case "-data" when i + 1 < args.Length:
                    path = args[++i];
                    break;
                case "-listen" when i + 1 < args.Length && IPEndPoint.TryParse(args[i + 1], out var address):
                    endpoint = address;
                    i++;
                    break;
                default:
                    Console.Error.WriteLine("Uso: Acervo.Server [-serve] [-listen IP:PORTA] [-data arquivo.json]");
                    return 2;
            }
        }
        if (!hosted && !endpoint.Address.Equals(IPAddress.Loopback))
        {
            Console.Error.WriteLine("O modo local usa 127.0.0.1.");
            return 2;
        }
        await using var app = CatalogHost.Build(path, endpoint.Port, hosted, endpoint.Address);
        await app.RunAsync();
        return 0;
    }
}
