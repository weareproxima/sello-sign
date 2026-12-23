using System.Net;
using System.Text;
using System.Text.Json;

namespace Sello.Sign.Tests;

/// <summary>A stand-in for Sello Sign: answers each route with its answers, in order; the last one repeats.</summary>
public sealed class FakeSign : HttpMessageHandler
{
    public const string Key = "sign_test_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG";
    public const string OtherKey = "sign_prod_9876543210abcdefghijklmnopqrstuvwxyzABCDEFG";
    public const string Org = "0193a0b1-0000-7000-8000-00000000000a";
    private readonly Dictionary<string, Queue<Answer>> _routes = new();
    public List<(HttpRequestMessage Request, byte[] Body)> Received { get; } = new();

    public sealed record Answer(int Status = 200, object? Json = null, string? Body = null, Dictionary<string, string>? Headers = null);

    public void On(string method, string path, params Answer[] answers) => _routes[$"{method} {path}"] = new Queue<Answer>(answers);

    public SelloSignClient Client(string? workspace = null) =>
        new(new SelloSignClientOptions { ApiKey = Key, BaseUrl = "https://sign.test", Workspace = workspace, HttpClient = new HttpClient(this) });

    public JsonElement Body(int i) => JsonDocument.Parse(Received[i < 0 ? Received.Count + i : i].Body).RootElement;

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
    {
        var body = request.Content is null ? Array.Empty<byte>() : await request.Content.ReadAsByteArrayAsync(ct);
        Received.Add((request, body));
        var key = $"{request.Method} {request.RequestUri!.AbsolutePath}";
        Answer a;
        if (!_routes.TryGetValue(key, out var answers) || answers.Count == 0)
            a = new Answer(404, Problem(404, "not-found"));
        else
            a = answers.Count > 1 ? answers.Dequeue() : answers.Peek();
        var res = new HttpResponseMessage((HttpStatusCode)a.Status);
        if (a.Json is not null)
            res.Content = new StringContent(JsonSerializer.Serialize(a.Json), Encoding.UTF8, a.Status >= 400 ? "application/problem+json" : "application/json");
        else if (a.Body is not null)
            res.Content = new StringContent(a.Body);
        foreach (var (k, v) in a.Headers ?? new())
            if (!res.Headers.TryAddWithoutValidation(k, v)) { res.Content ??= new StringContent(""); res.Content.Headers.Remove(k); res.Content.Headers.TryAddWithoutValidation(k, v); }
        return res;
    }

    public static object SignedJson => new Dictionary<string, object>
    {
        ["signature"] = "eyJhbGciOiJSUzUxMiJ9.e30.c2ln", ["document_id"] = "D", ["document_type"] = "01",
    };

    public static object Organization(string id) => new Dictionary<string, object?>
    {
        ["id"] = id, ["workspace_id"] = "0193a0b1-0000-7000-8000-000000000001", ["name"] = "Ejemplo, S.A. de C.V.",
        ["tax_id"] = "06140101011011", ["country"] = "SV", ["contact_email"] = null, ["relation"] = "owned",
        ["sello_workspace_id"] = null, ["delegation"] = null, ["certificates"] = new Dictionary<string, object?> { ["test"] = null, ["prod"] = null },
        ["created_at"] = "2026-12-17T15:04:05Z",
    };

    public static object Problem(int status, string type, object? extra = null)
    {
        var p = new Dictionary<string, object> { ["type"] = type, ["title"] = "Error", ["status"] = status };
        if (extra is not null) foreach (var prop in extra.GetType().GetProperties()) p[prop.Name] = prop.GetValue(extra)!;
        return p;
    }
}
