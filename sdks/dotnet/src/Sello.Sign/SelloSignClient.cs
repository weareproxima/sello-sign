using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Runtime.CompilerServices;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace Sello.Sign;

/// <summary>How the client is set up.</summary>
public sealed class SelloSignClientOptions
{
    /// <summary>Sello Sign's API key (<c>sign_test_…</c> or <c>sign_prod_…</c>). Defaults to <c>SELLO_SIGN_API_KEY</c>.</summary>
    public string? ApiKey { get; set; }

    /// <summary>
    /// Sello Sign's URL —your own installation's, if you run one—. Defaults to <c>SELLO_SIGN_BASE_URL</c>, or
    /// <c>https://api.sign.sello.tax</c>.
    /// </summary>
    public string? BaseUrl { get; set; }

    /// <summary>The workspace whose organizations, keys and signatures the client reads: <c>self</c>, the key's, by default.</summary>
    public string? Workspace { get; set; }

    /// <summary>How long each attempt of a request may take: 60 seconds by default.</summary>
    public TimeSpan Timeout { get; set; } = TimeSpan.FromSeconds(60);

    /// <summary>How many times a failed request is tried again: 2 by default.</summary>
    public int MaxRetries { get; set; } = 2;

    /// <summary>The <see cref="System.Net.Http.HttpClient"/> requests go through; the SDK's own by default.</summary>
    public HttpClient? HttpClient { get; set; }

    /// <summary>Headers sent with every request.</summary>
    public IDictionary<string, string> DefaultHeaders { get; } = new Dictionary<string, string>();
}

/// <summary>What one request takes besides its arguments.</summary>
public sealed class RequestOptions
{
    /// <summary>
    /// This request's Sello Sign, instead of the client's: its URL. A key is of the installation that made it, so
    /// another installation's URL goes with its own <see cref="ApiKey"/>.
    /// </summary>
    public string? BaseUrl { get; set; }

    /// <summary>This request's API key, instead of the client's.</summary>
    public string? ApiKey { get; set; }

    /// <summary>This request's workspace, instead of the client's.</summary>
    public string? Workspace { get; set; }

    /// <summary>This request's timeout.</summary>
    public TimeSpan? Timeout { get; set; }

    /// <summary>This request's retries.</summary>
    public int? MaxRetries { get; set; }

    /// <summary>Headers sent with this request.</summary>
    public IDictionary<string, string> Headers { get; } = new Dictionary<string, string>();
}

/// <summary>
/// The client of Sello Sign's API (<c>api.sign.sello.tax</c>, or your own installation's), with an API key of one
/// workspace and one environment. Its properties are Sello Sign's resources; it's safe to share.
/// </summary>
public sealed partial class SelloSignClient : IDisposable
{
    /// <summary>This SDK's version.</summary>
    public const string Version = "0.1.0";

    /// <summary>Sello Sign's cloud.</summary>
    public const string DefaultBaseUrl = "https://api.sign.sello.tax";

    /// <summary>The workspace of the key: the one the client reads unless it's given another.</summary>
    public const string Self = "self";

    private const double MaxRetryAfterSeconds = 60;
    private readonly HttpClient _http;
    private readonly bool _ownsHttp;
    private readonly string _apiKey;
    private readonly string _baseUrl;
    private readonly TimeSpan _timeout;
    private readonly int _maxRetries;
    private readonly IDictionary<string, string> _headers;

    /// <summary>A client with the key <paramref name="apiKey"/>, or <c>SELLO_SIGN_API_KEY</c>.</summary>
    public SelloSignClient(string? apiKey = null) : this(new SelloSignClientOptions { ApiKey = apiKey }) { }

    /// <summary>A client set up as <paramref name="options"/> says.</summary>
    public SelloSignClient(SelloSignClientOptions options)
    {
        var key = options.ApiKey ?? System.Environment.GetEnvironmentVariable("SELLO_SIGN_API_KEY");
        if (string.IsNullOrEmpty(key))
            throw new SelloSignException("No API key: pass one or set SELLO_SIGN_API_KEY (sign_test_… or sign_prod_…).");
        _apiKey = key;
        // An empty URL is none: SELLO_SIGN_BASE_URL= in a .env file.
        var fromEnvironment = System.Environment.GetEnvironmentVariable("SELLO_SIGN_BASE_URL");
        _baseUrl = NonEmpty(options.BaseUrl) ?? NonEmpty(fromEnvironment) ?? DefaultBaseUrl;
        Workspace = string.IsNullOrEmpty(options.Workspace) ? Self : options.Workspace;
        _timeout = options.Timeout;
        _maxRetries = options.MaxRetries;
        _headers = new Dictionary<string, string>(options.DefaultHeaders);
        _ownsHttp = options.HttpClient is null;
        _http = options.HttpClient ?? new HttpClient { Timeout = System.Threading.Timeout.InfiniteTimeSpan };
        InitResources();
    }

    /// <summary>The key's environment, by its prefix; null for a key of another form.</summary>
    public SignEnvironment? Environment => EnvironmentOf(_apiKey);

    /// <summary>The workspace the client reads.</summary>
    public string Workspace { get; }

    /// <summary>The environment of an API key, by its prefix.</summary>
    public static SignEnvironment? EnvironmentOf(string apiKey) =>
        apiKey.StartsWith("sign_test_", StringComparison.Ordinal) ? SignEnvironment.Test
        : apiKey.StartsWith("sign_prod_", StringComparison.Ordinal) ? SignEnvironment.Prod
        : default(SignEnvironment?);

    /// <inheritdoc/>
    public void Dispose()
    {
        if (_ownsHttp) _http.Dispose();
    }

    internal async Task<T> RequestAsync<T>(RequestSpec spec, RequestOptions? options, CancellationToken ct)
    {
        using var res = await SendAsync(spec, options, ct).ConfigureAwait(false);
        var stream = await res.Content.ReadAsStreamAsync(ct).ConfigureAwait(false);
        return (await JsonSerializer.DeserializeAsync<T>(stream, SelloSignJson.Options, ct).ConfigureAwait(false))!;
    }

    internal async Task RequestAsync(RequestSpec spec, RequestOptions? options, CancellationToken ct)
    {
        using var res = await SendAsync(spec, options, ct).ConfigureAwait(false);
    }

    internal Task<Page<T>> PageAsync<T>(RequestSpec spec, RequestOptions? options, CancellationToken ct) =>
        RequestAsync<Page<T>>(spec, options, ct);

    internal async IAsyncEnumerable<T> AutoPageAsync<T>(RequestSpec spec, RequestOptions? options, [EnumeratorCancellation] CancellationToken ct)
    {
        var page = await PageAsync<T>(spec, options, ct).ConfigureAwait(false);
        while (true)
        {
            foreach (var item in page.Items) yield return item;
            if (!page.HasNextPage) yield break;
            page = await PageAsync<T>(spec.WithCursor(page.NextCursor!), options, ct).ConfigureAwait(false);
        }
    }

    /// <summary>
    /// A document's payload and its <c>Content-Type</c>: a string or bytes as they are, XML if they start with
    /// <c>&lt;</c>; any other value, serialized.
    /// </summary>
    internal static (byte[] Payload, string ContentType) EncodeDocument(object document)
    {
        byte[] data;
        switch (document)
        {
            case string s:
                data = Encoding.UTF8.GetBytes(s);
                break;
            case byte[] b:
                data = b;
                break;
            default:
                return (JsonSerializer.SerializeToUtf8Bytes(document, document.GetType(), SelloSignJson.Document), "application/json");
        }
        var i = data.Length >= 3 && data[0] == 0xef && data[1] == 0xbb && data[2] == 0xbf ? 3 : 0;
        while (i < data.Length && data[i] is (byte)' ' or (byte)'\t' or (byte)'\r' or (byte)'\n') i++;
        return (data, i < data.Length && data[i] == (byte)'<' ? "application/xml" : "application/json");
    }

    private static string? NonEmpty(string? value) => string.IsNullOrEmpty(value) ? null : value;

    private async Task<HttpResponseMessage> SendAsync(RequestSpec spec, RequestOptions? options, CancellationToken ct)
    {
        options ??= new RequestOptions();
        var apiKey = options.ApiKey ?? _apiKey;
        if (apiKey.Length == 0) throw new SelloSignException("No API key: the request's ApiKey is empty.");
        byte[]? payload = null;
        var contentType = "application/json";
        if (spec.Document is not null)
            (payload, contentType) = EncodeDocument(spec.Document);
        else if (spec.Body is not null)
            payload = JsonSerializer.SerializeToUtf8Bytes(spec.Body, spec.Body.GetType(), SelloSignJson.Options);
        var workspace = string.IsNullOrEmpty(options.Workspace) ? Workspace : options.Workspace;
        var path = spec.Path.Replace("{workspace_id}", Uri.EscapeDataString(workspace), StringComparison.Ordinal);
        var url = new Uri((NonEmpty(options.BaseUrl) ?? _baseUrl).TrimEnd('/') + path + spec.QueryString());
        // Which Sello Sign didn't answer: a request may name its own.
        var target = spec.Method + " " + url.GetComponents(UriComponents.SchemeAndServer | UriComponents.Path, UriFormat.UriEscaped);
        var retries = options.MaxRetries ?? _maxRetries;
        var timeout = options.Timeout ?? _timeout;

        for (var attempt = 0; ; attempt++)
        {
            using var req = new HttpRequestMessage(new HttpMethod(spec.Method), url);
            req.Headers.TryAddWithoutValidation("X-API-Key", apiKey);
            req.Headers.TryAddWithoutValidation("Accept", "application/json");
            req.Headers.TryAddWithoutValidation("User-Agent", "sello-sign-sdk-dotnet/" + Version);
            foreach (var (k, v) in spec.Headers.Concat(_headers).Concat(options.Headers)) { req.Headers.Remove(k); req.Headers.TryAddWithoutValidation(k, v); }
            if (payload is not null)
                req.Content = new ByteArrayContent(payload) { Headers = { ContentType = new MediaTypeHeaderValue(contentType) } };

            using var attemptCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            attemptCts.CancelAfter(timeout);
            HttpResponseMessage res;
            try
            {
                res = await _http.SendAsync(req, HttpCompletionOption.ResponseContentRead, attemptCts.Token).ConfigureAwait(false);
            }
            catch (Exception e) when (!ct.IsCancellationRequested && (e is HttpRequestException || e is OperationCanceledException))
            {
                if (spec.RetrySafe && attempt < retries)
                {
                    await Task.Delay(Backoff(attempt), ct).ConfigureAwait(false);
                    continue;
                }
                if (e is OperationCanceledException) throw new SelloSignTimeoutException($"{target} timed out", e);
                throw new SelloSignConnectionException($"{target}: {e.Message}", e);
            }
            if (res.IsSuccessStatusCode) return res;

            var error = await ErrorAsync(res, ct).ConfigureAwait(false);
            if (attempt < retries && Retryable((int)res.StatusCode, spec.RetrySafe))
            {
                var after = RetryAfter(res) ?? Backoff(attempt);
                if (after.TotalSeconds <= MaxRetryAfterSeconds)
                {
                    res.Dispose();
                    await Task.Delay(after, ct).ConfigureAwait(false);
                    continue;
                }
            }
            res.Dispose();
            throw error;
        }
    }

    private static async Task<SelloSignApiException> ErrorAsync(HttpResponseMessage res, CancellationToken ct)
    {
        var text = await res.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
        ApiProblem? problem = null;
        try
        {
            problem = JsonSerializer.Deserialize<ApiProblem>(text, SelloSignJson.Options);
        }
        catch (JsonException)
        {
        }
        var status = (int)res.StatusCode;
        if (problem is null || string.IsNullOrEmpty(problem.Title) && string.IsNullOrEmpty(problem.Type))
            problem = new ApiProblem { Title = res.ReasonPhrase ?? "HTTP " + status, Status = status, Detail = text.Length == 0 ? null : text[..Math.Min(text.Length, 500)] };
        if (string.IsNullOrEmpty(problem.Type)) problem.Type = "about:blank";
        if (problem.Status == 0) problem.Status = status;
        return new SelloSignApiException(status, problem, res.Headers);
    }

    // 429 always —nothing was done—, the rest only for what's safe to send again.
    private static bool Retryable(int status, bool safe) => status == 429 || safe && (status == 408 || status >= 500);

    // 0.5 s, 1 s, 2 s… up to 8 s, with jitter.
    private static TimeSpan Backoff(int attempt) =>
        TimeSpan.FromSeconds(Math.Min(0.5 * Math.Pow(2, attempt), 8) * (0.75 + Random.Shared.NextDouble() * 0.25));

    private static TimeSpan? RetryAfter(HttpResponseMessage res)
    {
        var ra = res.Headers.RetryAfter;
        if (ra?.Delta is { } delta) return delta;
        if (ra?.Date is { } date) return date - DateTimeOffset.UtcNow < TimeSpan.Zero ? TimeSpan.Zero : date - DateTimeOffset.UtcNow;
        return null;
    }
}

/// <summary>A request as the generated resources describe it.</summary>
internal sealed record RequestSpec(string Method, string Path)
{
    public Dictionary<string, string> Headers { get; init; } = new();
    public List<KeyValuePair<string, string>> Query { get; init; } = new();
    public object? Body { get; init; }
    public object? Document { get; init; }
    public bool RetrySafe { get; init; }

    public string QueryString() =>
        Query.Count == 0 ? "" : "?" + string.Join("&", Query.Select(kv => Uri.EscapeDataString(kv.Key) + "=" + Uri.EscapeDataString(kv.Value)));

    public RequestSpec WithCursor(string cursor) =>
        this with { Query = Query.Where(kv => kv.Key != "cursor").Append(new("cursor", cursor)).ToList() };
}

/// <summary>Builds a query from the members that are set.</summary>
internal static class Query
{
    public static void Add(List<KeyValuePair<string, string>> q, string name, string? v)
    {
        if (!string.IsNullOrEmpty(v)) q.Add(new(name, v));
    }

    public static void Add<T>(List<KeyValuePair<string, string>> q, string name, T? v) where T : struct, IStringEnum<T>
    {
        if (v is { } e) q.Add(new(name, e.Value));
    }

    public static void Add(List<KeyValuePair<string, string>> q, string name, int? v)
    {
        if (v is { } i) q.Add(new(name, i.ToString(CultureInfo.InvariantCulture)));
    }

    public static void Add(List<KeyValuePair<string, string>> q, string name, bool? v)
    {
        if (v is { } b) q.Add(new(name, b ? "true" : "false"));
    }

    public static void Add(List<KeyValuePair<string, string>> q, string name, DateTimeOffset? v)
    {
        if (v is { } t) q.Add(new(name, t.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture)));
    }

    public static void Add<T>(List<KeyValuePair<string, string>> q, string name, IEnumerable<T>? vs, bool comma) where T : struct, IStringEnum<T>
    {
        if (vs is null) return;
        var values = vs.Select(v => v.Value).ToList();
        if (values.Count == 0) return;
        if (comma) q.Add(new(name, string.Join(",", values)));
        else values.ForEach(v => q.Add(new(name, v)));
    }
}

/// <summary>One page of a list: its items and where the next one starts.</summary>
public sealed class Page<T>
{
    /// <summary>Its items.</summary>
    [System.Text.Json.Serialization.JsonPropertyName("items")]
    public List<T> Items { get; set; } = new();

    /// <summary>The next page's cursor; null on the last page.</summary>
    [System.Text.Json.Serialization.JsonPropertyName("next_cursor")]
    public string? NextCursor { get; set; }

    /// <summary>Whether there's a page after this one.</summary>
    public bool HasNextPage => !string.IsNullOrEmpty(NextCursor);
}
