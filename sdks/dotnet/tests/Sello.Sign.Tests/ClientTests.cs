using System.Text;
using System.Text.Json.Nodes;
using Xunit;
using static Sello.Sign.Tests.FakeSign;

namespace Sello.Sign.Tests;

public class ClientTests
{
    private readonly FakeSign _sign = new();
    private readonly SelloSignClient _client;

    public ClientTests() => _client = _sign.Client();

    private static string? Header(HttpRequestMessage r, string name) =>
        r.Headers.TryGetValues(name, out var v) ? string.Join(",", v)
        : r.Content is not null && r.Content.Headers.TryGetValues(name, out var c) ? string.Join(",", c) : null;

    [Fact]
    public async Task TheKeyAndTheEnvironment()
    {
        _sign.On("GET", "/workspaces/self", new Answer(Json: new Dictionary<string, object?> { ["id"] = "W", ["role"] = null }));
        var options = new RequestOptions();
        options.Headers["X-Trace"] = "t-1";
        var w = await _client.Workspaces.RetrieveAsync(options);
        Assert.True(w.Role.IsSet);
        Assert.Null(w.Role.Value.Value);
        var r = _sign.Received[0].Request;
        Assert.Equal(Key, Header(r, "X-API-Key"));
        Assert.Null(Header(r, "Authorization"));
        Assert.StartsWith("sello-sign-sdk-dotnet/", Header(r, "User-Agent"));
        Assert.Equal("t-1", Header(r, "X-Trace"));
        Assert.Equal(SignEnvironment.Test, _client.Environment);
        Assert.Equal(SignEnvironment.Prod, SelloSignClient.EnvironmentOf("sign_prod_x"));
        Assert.Null(SelloSignClient.EnvironmentOf("x"));
        Assert.Equal("self", _client.Workspace);
    }

    [Fact]
    public async Task TheWorkspaceIsTheKeysUnlessItsGivenAnother()
    {
        foreach (var w in new[] { "self", "W2", "W3" })
            _sign.On("GET", $"/workspaces/{w}/organizations/{Org}", new Answer(Json: Organization(Org)));
        await _client.Organizations.RetrieveAsync(Org);
        await _client.Organizations.RetrieveAsync(Org, new RequestOptions { Workspace = "W2" });
        await _sign.Client("W3").Organizations.RetrieveAsync(Org);
        Assert.Equal(new[] { "self", "W2", "W3" }, _sign.Received.Select(x => x.Request.RequestUri!.AbsolutePath.Split('/')[2]));
    }

    private IEnumerable<(string Url, string Key)> Sent() =>
        _sign.Received.Select(x => (x.Request.RequestUri!.GetLeftPart(UriPartial.Authority), Header(x.Request, "X-API-Key")!));

    [Fact]
    public async Task ARequestsOwnUrlAndKeyAreOnlyForThatRequest()
    {
        const string other = "http://192.0.2.20:4441";
        _sign.On("POST", "/signatures", new Answer(Json: SignedJson));
        await _client.Signatures.SignAsync(Org, new { }, new RequestOptions { BaseUrl = other + "/", ApiKey = OtherKey });
        await _client.Signatures.SignAsync(Org, new { });
        // The same installation at another address: the client's key.
        await _client.Signatures.SignAsync(Org, new { }, new RequestOptions { BaseUrl = other });
        Assert.Equal(new[] { (other, OtherKey), ("https://sign.test", Key), (other, Key) }, Sent());
        Assert.All(_sign.Received, x => Assert.Equal("/signatures", x.Request.RequestUri!.AbsolutePath));

        // Every page of a list.
        _sign.Received.Clear();
        _sign.On("GET", "/workspaces/self/organizations",
            new Answer(Json: new { items = new[] { Organization("A") }, next_cursor = "c2" }),
            new Answer(Json: new { items = new[] { Organization("B") }, next_cursor = (string?)null }));
        var ids = new List<string>();
        await foreach (var o in _client.Organizations.ListAutoPagingAsync(null, new RequestOptions { BaseUrl = other, ApiKey = OtherKey }))
            ids.Add(o.Id);
        Assert.Equal(new[] { "A", "B" }, ids);
        Assert.Equal(new[] { (other, OtherKey), (other, OtherKey) }, Sent());
    }

    [Fact]
    public async Task AnEmptyUrlIsNoneAndAnEmptyKeyAnError()
    {
        _sign.On("GET", "/workspaces/self", new Answer(Json: new Dictionary<string, object?> { ["id"] = "W" }));
        await _client.Workspaces.RetrieveAsync(new RequestOptions { BaseUrl = "" });
        await Assert.ThrowsAsync<SelloSignException>(() =>
            _client.Workspaces.RetrieveAsync(new RequestOptions { BaseUrl = "http://192.0.2.20:4441", ApiKey = "" }));
        Assert.Equal(new[] { ("https://sign.test", Key) }, Sent());

        const string name = "SELLO_SIGN_BASE_URL";
        var before = System.Environment.GetEnvironmentVariable(name);
        try
        {
            System.Environment.SetEnvironmentVariable(name, "");
            await new SelloSignClient(new SelloSignClientOptions { ApiKey = Key, HttpClient = new HttpClient(_sign) }).Workspaces.RetrieveAsync();
            System.Environment.SetEnvironmentVariable(name, "https://mine.test/");
            await new SelloSignClient(new SelloSignClientOptions { ApiKey = Key, BaseUrl = "", HttpClient = new HttpClient(_sign) }).Workspaces.RetrieveAsync();
        }
        finally
        {
            System.Environment.SetEnvironmentVariable(name, before);
        }
        Assert.Equal(new[] { SelloSignClient.DefaultBaseUrl, "https://mine.test" }, Sent().Skip(1).Select(x => x.Url));
    }

    private sealed class Refuses : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct) =>
            throw new HttpRequestException("refused");
    }

    [Fact]
    public async Task AnErrorSaysWhichSignDidntAnswer()
    {
        var client = new SelloSignClient(new SelloSignClientOptions { ApiKey = Key, HttpClient = new HttpClient(new Refuses()) });
        var e = await Assert.ThrowsAsync<SelloSignConnectionException>(() =>
            client.Signatures.SignAsync(Org, new { }, new RequestOptions { BaseUrl = "http://192.0.2.20:4441" }));
        Assert.Equal("POST http://192.0.2.20:4441/signatures: refused", e.Message);
    }

    [Fact]
    public async Task SigningAJsonDocumentWithItsOrganization()
    {
        _sign.On("POST", "/signatures", new Answer(Json: SignedJson));
        var dte = JsonNode.Parse("""{"identificacion":{"version":1},"emisor":{"nit":"x","nombre":"Pérez & Cía"}}""")!;
        var signed = await _client.Signatures.SignAsync("0614-010101-101-1", dte);
        Assert.Equal("01", signed.DocumentType);
        var (r, body) = _sign.Received[0];
        Assert.Equal("0614-010101-101-1", Header(r, "X-Organization-Id"));
        Assert.Equal("application/json", r.Content!.Headers.ContentType!.MediaType);
        Assert.Equal("""{"identificacion":{"version":1},"emisor":{"nit":"x","nombre":"Pérez & Cía"}}""", Encoding.UTF8.GetString(body));
    }

    [Fact]
    public async Task SigningATextAsItIs()
    {
        _sign.On("POST", "/signatures", new Answer(Json: SignedJson));
        var xml = "\n<?xml version=\"1.0\"?><FacturaElectronica/>";
        var cases = new (object Document, byte[] Body, string ContentType)[]
        {
            (xml, Encoding.UTF8.GetBytes(xml), "application/xml"),
            ("{\"b\":1,  \"a\":2}", Encoding.UTF8.GetBytes("{\"b\":1,  \"a\":2}"), "application/json"),
            (new byte[] { 0xef, 0xbb, 0xbf, 0x20, 0x3c, 0x78, 0x2f, 0x3e }, new byte[] { 0xef, 0xbb, 0xbf, 0x20, 0x3c, 0x78, 0x2f, 0x3e }, "application/xml"),
        };
        foreach (var c in cases) await _client.Signatures.SignAsync(Org, c.Document);
        for (var i = 0; i < cases.Length; i++)
        {
            Assert.Equal(cases[i].Body, _sign.Received[i].Body);
            Assert.Equal(cases[i].ContentType, _sign.Received[i].Request.Content!.Headers.ContentType!.MediaType);
        }
    }

    [Fact]
    public async Task SigningIsntSentAgainAfterA500ButIsAfterA429()
    {
        _sign.On("POST", "/signatures", new Answer(500, Problem(500, ProblemTypes.Internal)));
        await Assert.ThrowsAsync<SelloSignApiException>(() => _client.Signatures.SignAsync(Org, new { }));
        Assert.Single(_sign.Received);
        _sign.On("POST", "/signatures",
            new Answer(429, Problem(429, ProblemTypes.RateLimited, new { applies_to = "api_key", limit = 60 }), Headers: new() { ["Retry-After"] = "0" }),
            new Answer(Json: SignedJson));
        Assert.Equal("01", (await _client.Signatures.SignAsync(Org, new { })).DocumentType);
        Assert.Equal(3, _sign.Received.Count);
    }

    [Fact]
    public async Task VerifyingASignature()
    {
        _sign.On("POST", "/verifications", new Answer(Json: new { valid = true, document = "{}", document_id = "D", document_type = "01" }));
        var v = await _client.Verifications.VerifyAsync(Org, new VerificationInput { Signature = "jws" });
        Assert.True(v.Valid);
        Assert.Equal("{}", v.Document.Value);
        Assert.Equal(Org, Header(_sign.Received[0].Request, "X-Organization-Id"));
        Assert.Equal("{\"signature\":\"jws\"}", Encoding.UTF8.GetString(_sign.Received[0].Body));
    }

    [Fact]
    public async Task AProblemWithItsTypeAndMembers()
    {
        _sign.On("POST", "/signatures", new Answer(422, Problem(422, ProblemTypes.InvalidDocument, new { detail = "El documento no es un DTE." })));
        var e = await Assert.ThrowsAsync<SelloSignApiException>(() => _client.Signatures.SignAsync(Org, new { }));
        Assert.Equal(422, e.StatusCode);
        Assert.True(e.IsProblem(ProblemTypes.InvalidDocument));
        Assert.Equal("invalid-document", e.Type);
        Assert.Equal("El documento no es un DTE.", e.Problem.Detail);
    }

    [Fact]
    public async Task TheMonthsLimitIsntWaitedFor()
    {
        _sign.On("POST", "/signatures", new Answer(429,
            Problem(429, ProblemTypes.MonthlyLimitReached, new { environment = "test", limit = 1000, resets_at = "2027-01-01T00:00:00Z" }),
            Headers: new() { ["Retry-After"] = "1209600" }));
        var e = await Assert.ThrowsAsync<SelloSignApiException>(() => _client.Signatures.SignAsync(Org, new { }));
        Assert.Equal(2027, e.Problem.ResetsAt!.Value.Year);
        Assert.Equal(SignEnvironment.Test, e.Problem.Environment);
        Assert.Equal(1000, e.Problem.Limit);
        Assert.Single(_sign.Received);
    }

    [Fact]
    public async Task A409AndA401AreNeverRetried()
    {
        _sign.On("DELETE", $"/workspaces/self/organizations/{Org}", new Answer(409, Problem(409, ProblemTypes.OrganizationHasDelegations)));
        var conflict = await Assert.ThrowsAsync<SelloSignApiException>(() => _client.Organizations.DeleteAsync(Org));
        Assert.Equal(409, conflict.StatusCode);
        _sign.On("GET", "/workspaces/self/api-keys", new Answer(401, Problem(401, ProblemTypes.Unauthorized)));
        var unauthorized = await Assert.ThrowsAsync<SelloSignApiException>(() => _client.ApiKeys.ListAsync());
        Assert.True(unauthorized.IsProblem(ProblemTypes.Unauthorized));
        Assert.Equal(2, _sign.Received.Count);
    }

    [Fact]
    public async Task A503IsRetriedWhereItsSafe()
    {
        var down = new Answer(503, Problem(503, ProblemTypes.Unavailable), Headers: new() { ["Retry-After"] = "0" });
        _sign.On("POST", "/workspaces/self/api-keys", down);
        await Assert.ThrowsAsync<SelloSignApiException>(() => _client.ApiKeys.CreateAsync(new ApiKeyInput { Name = "ci", Environment = SignEnvironment.Test, Scopes = new() { Scope.Sign } }));
        Assert.Single(_sign.Received);
        _sign.On("GET", "/workspaces/self", down);
        await Assert.ThrowsAsync<SelloSignApiException>(() => _client.Workspaces.RetrieveAsync(new RequestOptions { MaxRetries = 1 }));
        Assert.Equal(3, _sign.Received.Count);
        // Creating an organization answers the one there is: it's retried.
        _sign.On("POST", "/workspaces/self/organizations", down, new Answer(201, Organization(Org)));
        var o = await _client.Organizations.CreateAsync(new OrganizationInput { Name = "Ejemplo", TaxId = "06140101011011", Country = "SV" });
        Assert.Equal(Org, o.Id);
    }

    [Fact]
    public async Task AnAnswerThatIsntAProblem()
    {
        _sign.On("GET", "/workspaces/self", new Answer(502, Body: "<html>bad gateway</html>"));
        var e = await Assert.ThrowsAsync<SelloSignApiException>(() => _client.Workspaces.RetrieveAsync(new RequestOptions { MaxRetries = 0 }));
        Assert.Equal(502, e.StatusCode);
        Assert.Equal("about:blank", e.Type);
    }

    [Fact]
    public async Task EveryPage()
    {
        _sign.On("GET", "/workspaces/self/organizations",
            new Answer(Json: new { items = new[] { Organization("A"), Organization("B") }, next_cursor = "c2" }),
            new Answer(Json: new { items = new[] { Organization("C") }, next_cursor = (string?)null }));
        var ids = new List<string>();
        await foreach (var o in _client.Organizations.ListAutoPagingAsync(new OrganizationsListParams { Relation = OrganizationsListRelation.Owned, Limit = 2 }))
            ids.Add(o.Id);
        Assert.Equal(new[] { "A", "B", "C" }, ids);
        Assert.Equal("?relation=owned&limit=2", _sign.Received[0].Request.RequestUri!.Query);
        Assert.Equal("?relation=owned&limit=2&cursor=c2", _sign.Received[1].Request.RequestUri!.Query);
    }

    [Fact]
    public async Task OnePage()
    {
        _sign.On("GET", "/workspaces/self/signatures", new Answer(Json: new { items = new[] { new { id = "S", environment = "prod" } }, next_cursor = "n" }));
        var page = await _client.Signatures.ListAsync(new SignaturesListParams { Environment = SignEnvironment.Prod });
        Assert.Single(page.Items);
        Assert.True(page.HasNextPage);
        Assert.Equal("n", page.NextCursor);
        Assert.Equal(SignEnvironment.Prod, page.Items[0].Environment);
        Assert.Equal("?environment=prod", _sign.Received[0].Request.RequestUri!.Query);
    }

    [Fact]
    public async Task AListThatIsntPagedAndAnEscapedPath()
    {
        _sign.On("GET", "/workspaces/self/organizations/a%2Fb/certificates", new Answer(Json: new { items = Array.Empty<object>(), next_cursor = (string?)null }));
        var list = await _client.Certificates.ListAsync("a/b");
        Assert.Empty(list.Items);
    }

    [Fact]
    public async Task AMemberSetToNullIsSentOneLeftOutIsNot()
    {
        _sign.On("PATCH", $"/workspaces/self/organizations/{Org}", new Answer(Json: Organization(Org)));
        await _client.Organizations.UpdateAsync(Org, new OrganizationUpdate { ContactEmail = Optional<string>.Null });
        Assert.Equal("{\"contact_email\":null}", Encoding.UTF8.GetString(_sign.Received[0].Body));
    }

    [Fact]
    public async Task ADeleteAnswersNothing()
    {
        _sign.On("DELETE", "/workspaces/self/api-keys/K", new Answer(204));
        await _client.ApiKeys.RevokeAsync("K");
        Assert.Single(_sign.Received);
    }
}
