using System.Text.Json;

namespace Acervo;

internal sealed record Entry(string At, string Summary);
internal sealed record Snapshot(int Revision, List<Dictionary<string, string>> Records, Dictionary<string, List<Entry>> History);
internal sealed record Edit(int Revision, Dictionary<string, string>? Record);

internal sealed class Inventory : IDisposable
{
    internal static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    internal static readonly Dictionary<string, string> Labels = new()
    {
        ["tombo"] = "Nº de identificação", ["titulo"] = "Nome da peça", ["categoria"] = "Categoria",
        ["autoria"] = "Marca ou fabricante", ["periodo"] = "Período", ["localizacao"] = "Localização",
        ["conservacao"] = "Conservação", ["situacao"] = "Situação", ["descricao"] = "Descrição",
        ["origem"] = "Procedência", ["ingresso"] = "Data de ingresso", ["material"] = "Material e técnica",
        ["dimensoes"] = "Dimensões", ["aquisicao"] = "Forma de aquisição", ["colecao"] = "Coleção",
        ["thesaurus"] = "Classificação (Thesaurus)", ["local_fabricacao"] = "Local de fabricação",
        ["formato"] = "Formato", ["cor"] = "Cor", ["fornecedor"] = "De quem?", ["fotos"] = "Imagens",
        ["contexto"] = "História e contexto", ["anexo"] = "Arquivo de referência"
    };

    private readonly string path;
    private readonly FileStream lease;
    private readonly SemaphoreSlim gate = new(1);
    private Snapshot state;

    public Inventory(string path)
    {
        this.path = Path.GetFullPath(path);
        Directory.CreateDirectory(Path.GetDirectoryName(this.path)!);
        lease = File.Open(this.path + ".lock", FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
        try
        {
            if (!File.Exists(this.path))
            {
                state = new(0, [], []);
                return;
            }
            using var input = File.OpenRead(this.path);
            state = JsonSerializer.Deserialize<Snapshot>(input, JsonOptions)
                ?? throw new InvalidDataException("Arquivo de acervo inválido.");
            if (state.Records is null || state.History is null)
                throw new InvalidDataException("Arquivo de acervo inválido.");
        }
        catch
        {
            lease.Dispose();
            throw;
        }
    }

    public Snapshot Read() => Volatile.Read(ref state);

    public static Snapshot Listing(Snapshot snapshot) => snapshot with
    {
        Records = snapshot.Records.Select(item => item
            .Where(field => field.Key is not ("fotos" or "anexo"))
            .ToDictionary()).ToList()
    };

    public async Task<IResult> Save(Edit edit, Dictionary<string, string> item, CancellationToken token)
    {
        await gate.WaitAsync(token);
        try
        {
            var current = Read();
            if (edit.Revision != current.Revision)
                return CatalogHost.Error("O acervo mudou em outra janela. Copie as alterações e recarregue a página antes de salvar.", 409);

            var records = current.Records.ToList();
            var id = item["id"];
            var index = records.FindIndex(previous => previous["id"] == id);
            if (records.Any(previous => previous["id"] != id &&
                string.Equals(previous["tombo"], item["tombo"], StringComparison.OrdinalIgnoreCase)))
                return CatalogHost.Error("Já existe uma ficha com esse número de identificação.", 409);

            var summary = "Ficha cadastrada";
            if (index < 0)
            {
                records.Add(item);
            }
            else
            {
                var previous = records[index];
                foreach (var key in new[] { "fotos", "anexo", "anexo_nome" })
                    if (!item.ContainsKey(key) && previous.TryGetValue(key, out var stored))
                        item[key] = stored;

                string Old(string key) => previous.GetValueOrDefault(key) ?? "";
                string New(string key) => item.GetValueOrDefault(key) ?? "";
                var changed = Labels.Where(field => Old(field.Key) != New(field.Key) ||
                    (field.Key == "anexo" && Old("anexo_nome") != New("anexo_nome")))
                    .Select(field => field.Value).Order().ToArray();
                if (changed.Length == 0)
                    return Results.Json(Listing(current));

                summary = "Campos atualizados: " + string.Join(", ", changed);
                if (Old("localizacao") != New("localizacao"))
                {
                    var oldPlace = Old("localizacao") is { Length: > 0 } place ? place : "sem localização";
                    var newPlace = New("localizacao") is { Length: > 0 } destination ? destination : "sem localização";
                    summary += $". Movimentação: {oldPlace} → {newPlace}";
                }
                if (Old("situacao") != New("situacao"))
                    summary += $". Situação: {Old("situacao")} → {New("situacao")}";
                records[index] = item;
            }

            var history = new Dictionary<string, List<Entry>>(current.History);
            history[id] = [.. history.GetValueOrDefault(id) ?? [], new(DateTimeOffset.UtcNow.ToString("O"), summary)];
            var next = new Snapshot(current.Revision + 1, records, history);
            var temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                await using (var file = File.Create(temp))
                {
                    await WriteSnapshot(file, next, token);
                    file.Flush(flushToDisk: true);
                }
                File.Move(temp, path, overwrite: true);
                Volatile.Write(ref state, next);
            }
            finally
            {
                File.Delete(temp);
            }
            return Results.Json(Listing(next));
        }
        finally
        {
            gate.Release();
        }
    }

    public static async Task WriteSnapshot(Stream stream, Snapshot snapshot, CancellationToken token)
    {
        await using var writer = new StreamWriter(stream, new System.Text.UTF8Encoding(false), 65536, leaveOpen: true);
        await writer.WriteAsync($"{{\"revision\":{snapshot.Revision},\"records\":[");
        for (var i = 0; i < snapshot.Records.Count; i++)
        {
            if (i > 0) await writer.WriteAsync(",");
            var item = snapshot.Records[i];
            if (!item.TryGetValue("anexo", out var encoded) || encoded.Length < 1024 * 1024)
            {
                await writer.WriteAsync(JsonSerializer.Serialize(item, JsonOptions).AsMemory(), token);
                continue;
            }
            var metadata = item.Where(field => field.Key != "anexo").ToDictionary();
            var json = JsonSerializer.Serialize(metadata, JsonOptions);
            await writer.WriteAsync(json.AsMemory(0, json.Length - 1), token);
            await writer.WriteAsync(",\"anexo\":\"");
            for (var offset = 0; offset < encoded.Length; offset += 65536)
            {
                var chunk = encoded.AsSpan(offset, Math.Min(65536, encoded.Length - offset));
                var escaped = JsonEncodedText.Encode(chunk, System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping).ToString();
                await writer.WriteAsync(escaped.AsMemory(), token);
            }
            await writer.WriteAsync("\"}");
        }
        await writer.WriteAsync("],\"history\":");
        await writer.WriteAsync(JsonSerializer.Serialize(snapshot.History, JsonOptions).AsMemory(), token);
        await writer.WriteAsync("}");
    }

    public void Dispose()
    {
        lease.Dispose();
        gate.Dispose();
    }
}
