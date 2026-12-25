use futures_util::TryStreamExt;
use sello_sign::{
    problem_types, ApiKeyInput, Client, Document, Environment, Error, OrganizationInput,
    OrganizationUpdate, OrganizationsListParams, OrganizationsListRelation, Scope, SignatureStatus,
    SignaturesListParams, VerificationInput,
};
use serde_json::{json, Value};
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, Request, Respond, ResponseTemplate};

const KEY: &str = "sign_test_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG";
const OTHER_KEY: &str = "sign_prod_9876543210abcdefghijklmnopqrstuvwxyzABCDEFG";
const ORG: &str = "0193a0b1-0000-7000-8000-00000000000a";

fn signed() -> Value {
    json!({"signature": "eyJhbGciOiJSUzUxMiJ9.e30.c2ln", "document_id": "D", "document_type": "01"})
}

fn organization(id: &str) -> Value {
    json!({"id": id, "workspace_id": "0193a0b1-0000-7000-8000-000000000001", "name": "Ejemplo, S.A. de C.V.",
        "tax_id": "06140101011011", "country": "SV", "contact_email": null, "relation": "owned",
        "sello_workspace_id": null, "delegation": null, "certificates": {"test": null, "prod": null},
        "created_at": "2026-12-17T15:04:05Z"})
}

fn workspace() -> Value {
    json!({"id": "W", "name": "Ejemplo", "role": null, "plan": null, "default_country": "SV",
        "sello_workspace_id": null, "closed": false, "requests_per_minute": null, "created_at": "2026-12-17T15:04:05Z",
        "limits": {"organizations": null, "prod_signatures": null, "test_signatures": null, "members": null,
            "requests_per_minute": null, "retention_days": null, "prod_hard_cap": null, "test_hard_cap": null}})
}

fn problem(status: u16, r#type: &str, extra: Value) -> ResponseTemplate {
    let mut body = json!({"type": r#type, "title": "Error", "status": status});
    body.as_object_mut()
        .unwrap()
        .extend(extra.as_object().cloned().unwrap_or_default());
    ResponseTemplate::new(status)
        .insert_header("content-type", "application/problem+json")
        .set_body_json(body)
}

fn ok(body: Value) -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_json(body)
}

/// Answers with each response in turn; the last one repeats.
struct Seq(std::sync::Mutex<Vec<ResponseTemplate>>);
impl Respond for Seq {
    fn respond(&self, _: &Request) -> ResponseTemplate {
        let mut v = self.0.lock().unwrap();
        if v.len() > 1 {
            v.remove(0)
        } else {
            v[0].clone()
        }
    }
}
fn seq(v: Vec<ResponseTemplate>) -> Seq {
    Seq(std::sync::Mutex::new(v))
}

async fn on(server: &MockServer, m: &str, p: &str, r: impl Respond + 'static) {
    Mock::given(method(m))
        .and(path(p))
        .respond_with(r)
        .mount(server)
        .await;
}

async fn setup() -> (MockServer, Client) {
    let server = MockServer::start().await;
    let client = Client::builder()
        .api_key(KEY)
        .base_url(server.uri())
        .build()
        .unwrap();
    (server, client)
}

fn header(r: &Request, name: &str) -> Option<String> {
    r.headers.get(name).map(|v| v.to_str().unwrap().to_string())
}

async fn received(server: &MockServer) -> Vec<Request> {
    server.received_requests().await.unwrap()
}

#[tokio::test]
async fn the_key_and_the_environment() {
    let (server, client) = setup().await;
    on(&server, "GET", "/workspaces/self", ok(workspace())).await;
    let w = client
        .workspaces()
        .retrieve()
        .header("x-trace", "t-1")
        .await
        .unwrap();
    assert_eq!(w.role, Some(None));
    let r = &received(&server).await[0];
    assert_eq!(header(r, "x-api-key").unwrap(), KEY);
    assert!(header(r, "authorization").is_none());
    assert!(header(r, "user-agent")
        .unwrap()
        .starts_with("sello-sign-sdk-rust/"));
    assert_eq!(header(r, "x-trace").unwrap(), "t-1");
    assert_eq!(client.environment(), Some(Environment::Test));
    assert_eq!(
        sello_sign::environment_of("sign_prod_x"),
        Some(Environment::Prod)
    );
    assert_eq!(sello_sign::environment_of("x"), None);
    assert_eq!(client.workspace(), "self");
}

#[tokio::test]
async fn the_key_from_the_environment() {
    std::env::remove_var("SELLO_SIGN_API_KEY");
    assert!(matches!(Client::new(), Err(Error::Config(_))));
}

#[tokio::test]
async fn the_workspace_is_the_keys_unless_its_given_another() {
    let (server, client) = setup().await;
    for w in ["self", "W2", "W3"] {
        on(
            &server,
            "GET",
            &format!("/workspaces/{w}/organizations/{ORG}"),
            ok(organization(ORG)),
        )
        .await;
    }
    client.organizations().retrieve(ORG).await.unwrap();
    client
        .organizations()
        .retrieve(ORG)
        .workspace("W2")
        .await
        .unwrap();
    let other = Client::builder()
        .api_key(KEY)
        .base_url(server.uri())
        .workspace("W3")
        .build()
        .unwrap();
    other.organizations().retrieve(ORG).await.unwrap();
    let workspaces: Vec<String> = received(&server)
        .await
        .iter()
        .map(|r| r.url.path().split('/').nth(2).unwrap().to_string())
        .collect();
    assert_eq!(workspaces, ["self", "W2", "W3"]);
}

async fn keys(server: &MockServer) -> Vec<String> {
    let requests = received(server).await;
    requests
        .iter()
        .map(|r| header(r, "x-api-key").unwrap())
        .collect()
}

#[tokio::test]
async fn a_requests_own_url_and_key_are_only_for_that_request() {
    let (server, client) = setup().await;
    let other = MockServer::start().await;
    on(&server, "POST", "/signatures", ok(signed())).await;
    on(&other, "POST", "/signatures", ok(signed())).await;
    let signatures = client.signatures();
    signatures
        .sign(ORG, json!({}))
        .base_url(format!("{}/", other.uri()))
        .api_key(OTHER_KEY)
        .await
        .unwrap();
    assert_eq!(keys(&other).await, [OTHER_KEY]);
    assert!(keys(&server).await.is_empty());
    signatures.sign(ORG, json!({})).await.unwrap();
    assert_eq!(keys(&server).await, [KEY]);
    // The same installation at another address: the client's key.
    signatures
        .sign(ORG, json!({}))
        .base_url(other.uri())
        .await
        .unwrap();
    assert_eq!(keys(&other).await, [OTHER_KEY, KEY]);

    // Every page of a list.
    on(
        &other,
        "GET",
        "/workspaces/self/organizations",
        seq(vec![
            ok(json!({"items": [organization("A")], "next_cursor": "c2"})),
            ok(json!({"items": [organization("B")], "next_cursor": null})),
        ]),
    )
    .await;
    let organizations: Vec<_> = client
        .organizations()
        .list(Default::default())
        .base_url(other.uri())
        .api_key(OTHER_KEY)
        .into_stream()
        .try_collect()
        .await
        .unwrap();
    assert_eq!(organizations.len(), 2);
    assert_eq!(keys(&other).await[2..], [OTHER_KEY, OTHER_KEY]);
    assert_eq!(keys(&server).await, [KEY]);
}

#[tokio::test]
async fn an_empty_url_is_none_and_an_empty_key_an_error() {
    let (server, client) = setup().await;
    on(&server, "GET", "/workspaces/self", ok(workspace())).await;
    client.workspaces().retrieve().base_url("").await.unwrap();
    let e = client.workspaces().retrieve().api_key("").await;
    assert!(matches!(e, Err(Error::Config(_))));
    assert_eq!(keys(&server).await, [KEY]);
}

#[tokio::test]
async fn an_error_says_which_sign_didnt_answer() {
    let (_server, client) = setup().await;
    // Nothing listens on the port of a listener that's gone.
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    drop(listener);
    let e = client
        .signatures()
        .sign(ORG, json!({}))
        .base_url(&url)
        .await
        .unwrap_err();
    assert!(matches!(e, Error::Connection(_)));
    assert!(e.to_string().contains(&format!("{url}/signatures")), "{e}");
}

#[tokio::test]
async fn signing_a_json_document_with_its_organization() {
    let (server, client) = setup().await;
    on(&server, "POST", "/signatures", ok(signed())).await;
    #[derive(serde::Serialize)]
    struct Dte {
        identificacion: Value,
        emisor: Value,
    }
    let dte = Dte {
        identificacion: json!({"version": 1}),
        emisor: json!({"nit": "x", "nombre": "Pérez & Cía"}),
    };
    let s = client
        .signatures()
        .sign("0614-010101-101-1", Document::json(&dte).unwrap())
        .await
        .unwrap();
    assert_eq!(s.document_type, "01");
    let r = &received(&server).await[0];
    assert_eq!(header(r, "x-organization-id").unwrap(), "0614-010101-101-1");
    assert_eq!(header(r, "content-type").unwrap(), "application/json");
    assert_eq!(
        String::from_utf8(r.body.clone()).unwrap(),
        r#"{"identificacion":{"version":1},"emisor":{"nit":"x","nombre":"Pérez & Cía"}}"#
    );
}

#[tokio::test]
async fn signing_a_text_as_it_is() {
    let (server, client) = setup().await;
    on(&server, "POST", "/signatures", ok(signed())).await;
    let xml = "\n<?xml version=\"1.0\"?><FacturaElectronica/>";
    let cases: Vec<(Document, &[u8], &str)> = vec![
        (xml.into(), xml.as_bytes(), "application/xml"),
        (
            r#"{"b":1,  "a":2}"#.into(),
            br#"{"b":1,  "a":2}"#,
            "application/json",
        ),
        (
            b"\xef\xbb\xbf <x/>".to_vec().into(),
            b"\xef\xbb\xbf <x/>",
            "application/xml",
        ),
        (json!({"z": 0}).into(), br#"{"z":0}"#, "application/json"),
    ];
    for (document, _, _) in &cases {
        client
            .signatures()
            .sign(ORG, document.clone())
            .await
            .unwrap();
    }
    for (r, (_, body, content_type)) in received(&server).await.iter().zip(&cases) {
        assert_eq!(&r.body[..], *body);
        assert_eq!(header(r, "content-type").unwrap(), *content_type);
    }
}

#[tokio::test]
async fn signing_isnt_sent_again_after_a_500_but_is_after_a_429() {
    let (server, client) = setup().await;
    on(
        &server,
        "POST",
        "/signatures",
        seq(vec![
            problem(500, problem_types::INTERNAL, json!({})),
            problem(
                429,
                problem_types::RATE_LIMITED,
                json!({"applies_to": "api_key", "limit": 60}),
            )
            .insert_header("retry-after", "0"),
            ok(signed()),
        ]),
    )
    .await;
    let err = client.signatures().sign(ORG, "{}").await.unwrap_err();
    assert!(err.is_problem(problem_types::INTERNAL));
    assert_eq!(received(&server).await.len(), 1);
    client.signatures().sign(ORG, "{}").await.unwrap();
    assert_eq!(received(&server).await.len(), 3);
}

#[tokio::test]
async fn verifying_a_signature() {
    let (server, client) = setup().await;
    on(
        &server,
        "POST",
        "/verifications",
        ok(json!({"valid": true, "document": "{}", "document_id": "D", "document_type": "01"})),
    )
    .await;
    let v = client
        .verifications()
        .verify(
            ORG,
            &VerificationInput {
                signature: "jws".into(),
                environment: None,
            },
        )
        .await
        .unwrap();
    assert!(v.valid);
    assert_eq!(v.document, Some(Some("{}".into())));
    let r = &received(&server).await[0];
    assert_eq!(header(r, "x-organization-id").unwrap(), ORG);
    assert_eq!(r.body, br#"{"signature":"jws"}"#);
}

#[tokio::test]
async fn a_problem_with_its_type_and_members() {
    let (server, client) = setup().await;
    on(
        &server,
        "POST",
        "/signatures",
        problem(
            422,
            problem_types::INVALID_DOCUMENT,
            json!({"detail": "El documento no es un DTE."}),
        ),
    )
    .await;
    let err = client.signatures().sign(ORG, "{}").await.unwrap_err();
    let e = err.api().unwrap();
    assert_eq!(e.status, 422);
    assert!(e.is_problem(problem_types::INVALID_DOCUMENT));
    assert_eq!(
        e.problem.detail.as_deref(),
        Some("El documento no es un DTE.")
    );
    assert!(err.to_string().contains("invalid-document"));
}

#[tokio::test]
async fn the_months_limit_isnt_waited_for() {
    let (server, client) = setup().await;
    on(
        &server,
        "POST",
        "/signatures",
        problem(
            429,
            problem_types::MONTHLY_LIMIT_REACHED,
            json!({"environment": "test", "limit": 1000, "resets_at": "2027-01-01T00:00:00Z"}),
        )
        .insert_header("retry-after", "1209600"),
    )
    .await;
    let err = client.signatures().sign(ORG, "{}").await.unwrap_err();
    let p = &err.api().unwrap().problem;
    assert_eq!(p.resets_at.as_deref(), Some("2027-01-01T00:00:00Z"));
    assert_eq!(p.environment, Some(Environment::Test));
    assert_eq!(p.limit, Some(1000));
    assert_eq!(received(&server).await.len(), 1);
}

#[tokio::test]
async fn a_409_and_a_401_are_never_retried() {
    let (server, client) = setup().await;
    on(
        &server,
        "DELETE",
        &format!("/workspaces/self/organizations/{ORG}"),
        problem(409, problem_types::ORGANIZATION_HAS_DELEGATIONS, json!({})),
    )
    .await;
    on(
        &server,
        "GET",
        "/workspaces/self/api-keys",
        problem(401, problem_types::UNAUTHORIZED, json!({})),
    )
    .await;
    let err = client.organizations().delete(ORG).await.unwrap_err();
    assert!(err.is_problem(problem_types::ORGANIZATION_HAS_DELEGATIONS));
    let err = client
        .api_keys()
        .list(Default::default())
        .await
        .unwrap_err();
    assert_eq!(err.api().unwrap().status, 401);
    assert_eq!(received(&server).await.len(), 2);
}

#[tokio::test]
async fn a_503_is_retried_where_its_safe() {
    let (server, client) = setup().await;
    let down =
        || problem(503, problem_types::UNAVAILABLE, json!({})).insert_header("retry-after", "0");
    on(&server, "POST", "/workspaces/self/api-keys", down()).await;
    on(&server, "GET", "/workspaces/self", down()).await;
    on(
        &server,
        "POST",
        "/workspaces/self/organizations",
        seq(vec![
            down(),
            ResponseTemplate::new(201).set_body_json(organization(ORG)),
        ]),
    )
    .await;
    let key = ApiKeyInput {
        name: "ci".into(),
        environment: Environment::Test,
        scopes: vec![Scope::Sign],
        organization_id: None,
        requests_per_minute: None,
    };
    assert!(client.api_keys().create(&key).await.is_err());
    assert_eq!(received(&server).await.len(), 1);
    assert!(client.workspaces().retrieve().max_retries(1).await.is_err());
    assert_eq!(received(&server).await.len(), 3);
    // Creating an organization answers the one there is: it's retried.
    let input = OrganizationInput {
        name: "Ejemplo".into(),
        tax_id: "06140101011011".into(),
        country: "SV".into(),
        ..Default::default()
    };
    let o = client.organizations().create(&input).await.unwrap();
    assert_eq!(o.id, ORG);
}

#[tokio::test]
async fn an_answer_that_isnt_a_problem() {
    let (server, client) = setup().await;
    on(
        &server,
        "GET",
        "/workspaces/self",
        ResponseTemplate::new(502).set_body_string("<html>bad gateway</html>"),
    )
    .await;
    let err = client
        .workspaces()
        .retrieve()
        .max_retries(0)
        .await
        .unwrap_err();
    let e = err.api().unwrap();
    assert_eq!(e.status, 502);
    assert_eq!(e.problem.r#type, "about:blank");
}

#[tokio::test]
async fn every_page() {
    let (server, client) = setup().await;
    on(
        &server,
        "GET",
        "/workspaces/self/organizations",
        seq(vec![
            ok(json!({"items": [organization("A"), organization("B")], "next_cursor": "c2"})),
            ok(json!({"items": [organization("C")], "next_cursor": null})),
        ]),
    )
    .await;
    let params = OrganizationsListParams {
        relation: Some(OrganizationsListRelation::Owned),
        limit: Some(2),
        ..Default::default()
    };
    let ids: Vec<String> = client
        .organizations()
        .list(params)
        .into_stream()
        .map_ok(|o| o.id)
        .try_collect()
        .await
        .unwrap();
    assert_eq!(ids, ["A", "B", "C"]);
    let rs = received(&server).await;
    assert_eq!(rs[0].url.query(), Some("relation=owned&limit=2"));
    assert_eq!(rs[1].url.query(), Some("relation=owned&limit=2&cursor=c2"));
}

#[tokio::test]
async fn one_page() {
    let (server, client) = setup().await;
    let entry = json!({"id": "S", "organization_id": ORG, "organization_name": null, "environment": "prod",
        "status": "signed", "error": null,
        "document_id": "D", "document_type": "01", "api_key_id": null, "user_id": null,
        "signed_by_workspace_id": "W", "duration_ms": 12, "created_at": "2026-12-17T15:04:05Z"});
    let mut failed = entry.clone();
    failed["status"] = json!("failed");
    failed["error"] = json!({"type": "certificate-expired", "detail": "El certificado venció."});
    on(
        &server,
        "GET",
        "/workspaces/self/signatures",
        ok(json!({"items": [entry, failed], "next_cursor": "n"})),
    )
    .await;
    let page = client
        .signatures()
        .list(SignaturesListParams {
            environment: Some(Environment::Prod),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(page.items.len(), 2);
    assert_eq!(page.items[0].status, SignatureStatus::Signed);
    assert!(matches!(page.items[0].error, Some(None)));
    assert_eq!(page.items[1].status, SignatureStatus::Failed);
    let error = page.items[1].error.clone().flatten().unwrap();
    assert_eq!(error.r#type, "certificate-expired");
    assert!(page.has_next_page());
    assert_eq!(page.next_cursor.as_deref(), Some("n"));
    assert_eq!(page.items[0].environment, Environment::Prod);
    assert_eq!(
        received(&server).await[0].url.query(),
        Some("environment=prod")
    );
}

#[tokio::test]
async fn a_list_that_isnt_paged_and_an_escaped_path() {
    let (server, client) = setup().await;
    on(
        &server,
        "GET",
        "/workspaces/self/organizations/a%2Fb/certificates",
        ok(json!({"items": [], "next_cursor": null})),
    )
    .await;
    let list = client.certificates().list("a/b").await.unwrap();
    assert!(list.items.is_empty());
}

#[tokio::test]
async fn a_member_set_to_null_is_sent_one_left_out_is_not() {
    let (server, client) = setup().await;
    on(
        &server,
        "PATCH",
        &format!("/workspaces/self/organizations/{ORG}"),
        ok(organization(ORG)),
    )
    .await;
    let update = OrganizationUpdate {
        contact_email: Some(None),
        ..Default::default()
    };
    client.organizations().update(ORG, &update).await.unwrap();
    assert_eq!(
        received(&server).await[0].body,
        br#"{"contact_email":null}"#
    );
}

#[tokio::test]
async fn a_delete_answers_nothing() {
    let (server, client) = setup().await;
    on(
        &server,
        "DELETE",
        "/workspaces/self/api-keys/K",
        ResponseTemplate::new(204),
    )
    .await;
    client.api_keys().revoke("K").await.unwrap();
}
