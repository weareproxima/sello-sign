use std::future::{Future, IntoFuture};
use std::marker::PhantomData;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use futures_util::stream::{self, Stream};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::{Method, StatusCode};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::error::{ApiError, Error, Result};
use crate::types::{Environment, ProblemDetails};

/// Sello Sign's cloud.
pub const DEFAULT_BASE_URL: &str = "https://api.sign.sello.tax";
/// The workspace of the key: the one a client reads unless it's given another.
pub const SELF: &str = "self";
/// This SDK's version.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
const MAX_RETRY_AFTER: Duration = Duration::from_secs(60);

/// The client of Sello Sign's API (`api.sign.sello.tax`, or your own
/// installation's), with an API key of one workspace and one environment.
/// Cheap to clone.
///
/// ```no_run
/// # async fn run() -> sello_sign::Result<()> {
/// let client = sello_sign::Client::new()?; // SELLO_SIGN_API_KEY
/// let dte = serde_json::json!({ "identificacion": {} });
/// let signed = client.signatures().sign("06140101011011", dte).await?;
/// # Ok(()) }
/// ```
#[derive(Clone)]
pub struct Client {
    inner: Arc<Inner>,
}

struct Inner {
    http: reqwest::Client,
    api_key: String,
    base_url: String,
    workspace: String,
    timeout: Duration,
    max_retries: u32,
    headers: HeaderMap,
}

/// Sets up a [`Client`].
#[derive(Default)]
pub struct ClientBuilder {
    api_key: Option<String>,
    base_url: Option<String>,
    workspace: Option<String>,
    timeout: Option<Duration>,
    max_retries: Option<u32>,
    http: Option<reqwest::Client>,
    headers: HeaderMap,
}

impl ClientBuilder {
    /// Sello Sign's API key (`sign_test_…` or `sign_prod_…`); `SELLO_SIGN_API_KEY` by default.
    pub fn api_key(mut self, key: impl Into<String>) -> Self {
        self.api_key = Some(key.into());
        self
    }
    /// Sello Sign's URL —your own installation's, if you run one—:
    /// `SELLO_SIGN_BASE_URL`, or [`DEFAULT_BASE_URL`], by default.
    pub fn base_url(mut self, url: impl Into<String>) -> Self {
        self.base_url = Some(url.into());
        self
    }
    /// The workspace whose organizations, keys and signatures the client
    /// reads: [`SELF`], the key's, by default.
    pub fn workspace(mut self, id: impl Into<String>) -> Self {
        self.workspace = Some(id.into());
        self
    }
    /// How long each attempt of a request may take: 60 seconds by default.
    pub fn timeout(mut self, d: Duration) -> Self {
        self.timeout = Some(d);
        self
    }
    /// How many times a failed request is tried again: 2 by default.
    pub fn max_retries(mut self, n: u32) -> Self {
        self.max_retries = Some(n);
        self
    }
    /// The `reqwest::Client` requests go through.
    pub fn http_client(mut self, c: reqwest::Client) -> Self {
        self.http = Some(c);
        self
    }
    /// A header sent with every request.
    pub fn header(mut self, name: &str, value: &str) -> Self {
        if let (Ok(n), Ok(v)) = (HeaderName::try_from(name), HeaderValue::try_from(value)) {
            self.headers.insert(n, v);
        }
        self
    }

    pub fn build(self) -> Result<Client> {
        let api_key = self
            .api_key
            .or_else(|| std::env::var("SELLO_SIGN_API_KEY").ok())
            .filter(|k| !k.is_empty())
            .ok_or_else(|| {
                Error::Config(
                    "no API key: pass one or set SELLO_SIGN_API_KEY (sign_test_… or sign_prod_…)"
                        .into(),
                )
            })?;
        // An empty URL is none: `SELLO_SIGN_BASE_URL=` in a .env file.
        let base_url = self
            .base_url
            .filter(|u| !u.is_empty())
            .or_else(|| std::env::var("SELLO_SIGN_BASE_URL").ok())
            .filter(|u| !u.is_empty())
            .unwrap_or_else(|| DEFAULT_BASE_URL.into());
        Ok(Client {
            inner: Arc::new(Inner {
                http: self.http.unwrap_or_default(),
                api_key,
                base_url,
                workspace: self
                    .workspace
                    .filter(|w| !w.is_empty())
                    .unwrap_or_else(|| SELF.into()),
                timeout: self.timeout.unwrap_or(Duration::from_secs(60)),
                max_retries: self.max_retries.unwrap_or(2),
                headers: self.headers,
            }),
        })
    }
}

impl Client {
    /// A client with `SELLO_SIGN_API_KEY` and the defaults.
    pub fn new() -> Result<Self> {
        Self::builder().build()
    }

    pub fn builder() -> ClientBuilder {
        ClientBuilder::default()
    }

    /// The key's environment, by its prefix.
    pub fn environment(&self) -> Option<Environment> {
        environment_of(&self.inner.api_key)
    }

    /// The workspace the client reads.
    pub fn workspace(&self) -> &str {
        &self.inner.workspace
    }

    pub(crate) fn request<O: Output>(&self, spec: Spec) -> Request<'_, O> {
        Request {
            client: self,
            spec,
            opts: Opts::default(),
            _o: PhantomData,
        }
    }

    async fn send(&self, spec: Spec, opts: &Opts) -> Result<reqwest::Response> {
        let inner = &self.inner;
        let api_key = opts.api_key.as_deref().unwrap_or(&inner.api_key);
        if api_key.is_empty() {
            return Err(Error::Config(
                "no API key: the request's api_key is empty".into(),
            ));
        }
        let base_url = opts
            .base_url
            .as_deref()
            .filter(|u| !u.is_empty())
            .unwrap_or(&inner.base_url);
        let workspace = opts.workspace.as_deref().unwrap_or(&inner.workspace);
        let mut url = format!(
            "{}{}",
            base_url.trim_end_matches('/'),
            spec.path.replacen("{workspace_id}", &seg(workspace), 1)
        );
        if !spec.query.is_empty() {
            let q: Vec<String> = spec
                .query
                .iter()
                .map(|(k, v)| format!("{}={}", enc(k), enc(v)))
                .collect();
            url.push('?');
            url.push_str(&q.join("&"));
        }
        let mut headers = HeaderMap::new();
        let set = |h: &mut HeaderMap, k: &str, v: &str| {
            if let (Ok(k), Ok(v)) = (HeaderName::try_from(k), HeaderValue::from_str(v)) {
                h.insert(k, v);
            }
        };
        set(&mut headers, "x-api-key", api_key);
        set(&mut headers, "accept", "application/json");
        set(
            &mut headers,
            "user-agent",
            &format!("sello-sign-sdk-rust/{VERSION}"),
        );
        for (k, v) in &spec.headers {
            set(&mut headers, k, v);
        }
        if let Some((_, content_type)) = &spec.payload {
            set(&mut headers, "content-type", content_type);
        }
        headers.extend(inner.headers.clone());
        headers.extend(opts.headers.clone());
        let retries = opts.max_retries.unwrap_or(inner.max_retries);
        let timeout = opts.timeout.unwrap_or(inner.timeout);

        let mut attempt = 0u32;
        loop {
            let mut req = inner
                .http
                .request(spec.method.clone(), &url)
                .headers(headers.clone())
                .timeout(timeout);
            if let Some((p, _)) = &spec.payload {
                req = req.body(p.clone());
            }
            match req.send().await {
                Err(e) => {
                    if spec.retry_safe && attempt < retries {
                        tokio::time::sleep(backoff(attempt)).await;
                        attempt += 1;
                        continue;
                    }
                    return Err(if e.is_timeout() {
                        Error::Timeout
                    } else {
                        Error::Connection(e)
                    });
                }
                Ok(res) if res.status().is_success() => return Ok(res),
                Ok(res) => {
                    let status = res.status();
                    let wait = retry_after(res.headers()).unwrap_or_else(|| backoff(attempt));
                    let error = api_error(res).await;
                    if attempt < retries
                        && retryable(status, spec.retry_safe)
                        && wait <= MAX_RETRY_AFTER
                    {
                        tokio::time::sleep(wait).await;
                        attempt += 1;
                        continue;
                    }
                    return Err(error);
                }
            }
        }
    }
}

/// The environment of an API key, by its prefix.
pub fn environment_of(api_key: &str) -> Option<Environment> {
    if api_key.starts_with("sign_test_") {
        Some(Environment::Test)
    } else if api_key.starts_with("sign_prod_") {
        Some(Environment::Prod)
    } else {
        None
    }
}

/// A document to sign, as it is: a JSON value (El Salvador, Honduras) or a
/// text, sent byte for byte.
///
/// A `&str` or a `String` is XML if it starts with `<`, and JSON if not. A
/// `serde_json::Value` keeps its members in the order its map does (sorted,
/// unless serde_json's `preserve_order` is on): to sign a document as it was
/// written, pass its text, or a struct through [`Document::json`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Document {
    data: Vec<u8>,
    content_type: &'static str,
}

impl Document {
    /// A value as JSON: a struct keeps its fields in their order.
    pub fn json<T: Serialize + ?Sized>(value: &T) -> Result<Self> {
        Ok(Self::raw_json(
            serde_json::to_vec(value).map_err(Error::Decode)?,
        ))
    }

    /// A JSON document's text, as it is.
    pub fn raw_json(text: impl Into<Vec<u8>>) -> Self {
        Document {
            data: text.into(),
            content_type: "application/json",
        }
    }

    /// An XML document's text, as it is.
    pub fn xml(text: impl Into<Vec<u8>>) -> Self {
        Document {
            data: text.into(),
            content_type: "application/xml",
        }
    }

    /// A document's text or bytes, as they are: XML if they start with `<`
    /// (after a byte order mark and blanks), JSON if not.
    pub fn text(text: impl Into<Vec<u8>>) -> Self {
        let data = text.into();
        let body = data.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&data);
        let first = body
            .iter()
            .find(|b| !matches!(b, b' ' | b'\t' | b'\r' | b'\n'));
        if first == Some(&b'<') {
            Self::xml(data)
        } else {
            Self::raw_json(data)
        }
    }

    /// Its bytes, as they're sent.
    pub fn as_bytes(&self) -> &[u8] {
        &self.data
    }

    /// Its `Content-Type`.
    pub fn content_type(&self) -> &'static str {
        self.content_type
    }
}

impl From<&str> for Document {
    fn from(s: &str) -> Self {
        Self::text(s)
    }
}

impl From<String> for Document {
    fn from(s: String) -> Self {
        Self::text(s)
    }
}

impl From<Vec<u8>> for Document {
    fn from(b: Vec<u8>) -> Self {
        Self::text(b)
    }
}

impl From<serde_json::Value> for Document {
    fn from(v: serde_json::Value) -> Self {
        Self::raw_json(v.to_string())
    }
}

impl From<&serde_json::Value> for Document {
    fn from(v: &serde_json::Value) -> Self {
        Self::raw_json(v.to_string())
    }
}

async fn api_error(res: reqwest::Response) -> Error {
    let status = res.status().as_u16();
    let reason = res
        .status()
        .canonical_reason()
        .unwrap_or("Error")
        .to_string();
    let text = res.text().await.unwrap_or_default();
    let mut problem =
        serde_json::from_str::<ProblemDetails>(&text).unwrap_or_else(|_| ProblemDetails {
            r#type: "about:blank".into(),
            title: reason.clone(),
            status: status as i64,
            detail: (!text.is_empty()).then(|| text.chars().take(500).collect()),
            ..Default::default()
        });
    if problem.r#type.is_empty() {
        problem.r#type = "about:blank".into();
    }
    if problem.title.is_empty() {
        problem.title = reason;
    }
    Error::Api(Box::new(ApiError { status, problem }))
}

/// `429` always —nothing was done—, the rest only for what's safe to send again.
fn retryable(status: StatusCode, safe: bool) -> bool {
    status == StatusCode::TOO_MANY_REQUESTS
        || safe && (status == StatusCode::REQUEST_TIMEOUT || status.is_server_error())
}

/// 0.5 s, 1 s, 2 s… up to 8 s, with jitter.
fn backoff(attempt: u32) -> Duration {
    let base = (0.5 * 2f64.powi(attempt as i32)).min(8.0);
    let jitter = 0.75 + (uuid::Uuid::new_v4().as_u128() % 1000) as f64 / 4000.0;
    Duration::from_secs_f64(base * jitter)
}

/// `Retry-After`: seconds, or an HTTP date.
fn retry_after(h: &HeaderMap) -> Option<Duration> {
    let v = h.get("retry-after")?.to_str().ok()?.trim();
    if let Ok(s) = v.parse::<u64>() {
        return Some(Duration::from_secs(s));
    }
    let when = httpdate::parse_http_date(v).ok()?;
    Some(
        when.duration_since(std::time::SystemTime::now())
            .unwrap_or_default(),
    )
}

/// What a path segment or a query member escapes: all but RFC 3986's
/// unreserved characters.
const ESCAPED: &percent_encoding::AsciiSet = &percent_encoding::NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'.')
    .remove(b'_')
    .remove(b'~');

fn enc(s: &str) -> String {
    percent_encoding::utf8_percent_encode(s, ESCAPED).to_string()
}

/// A path segment, escaped.
pub(crate) fn seg(s: &str) -> String {
    enc(s)
}

/// A request as the generated resources describe it.
#[derive(Clone, Debug)]
pub(crate) struct Spec {
    pub method: Method,
    /// Its path; `{workspace_id}` is the request's workspace.
    pub path: String,
    pub headers: Vec<(&'static str, String)>,
    pub query: Vec<(String, String)>,
    /// The body and its `Content-Type`.
    pub payload: Option<(Vec<u8>, &'static str)>,
    pub retry_safe: bool,
}

impl Spec {
    pub fn new(method: Method, path: String) -> Self {
        Spec {
            method,
            path,
            headers: vec![],
            query: vec![],
            payload: None,
            retry_safe: true,
        }
    }

    pub fn body<T: Serialize>(mut self, body: &T) -> Self {
        // A body that can't be encoded would be a bug of the generated types.
        let data = serde_json::to_vec(body).expect("the request's body encodes as JSON");
        self.payload = Some((data, "application/json"));
        self
    }

    pub fn document(mut self, document: Document) -> Self {
        self.payload = Some((document.data, document.content_type));
        self
    }
}

/// Builds a query from the members that are set.
#[derive(Default)]
pub(crate) struct Query(pub Vec<(String, String)>);

impl Query {
    pub fn add(&mut self, name: &str, v: Option<impl ToString>) {
        if let Some(v) = v {
            self.0.push((name.into(), v.to_string()));
        }
    }

    #[allow(dead_code)]
    pub fn add_all<T: ToString>(&mut self, name: &str, vs: &Option<Vec<T>>, comma: bool) {
        let Some(vs) = vs.as_ref().filter(|v| !v.is_empty()) else {
            return;
        };
        if comma {
            self.0.push((
                name.into(),
                vs.iter().map(T::to_string).collect::<Vec<_>>().join(","),
            ));
        } else {
            self.0
                .extend(vs.iter().map(|v| (name.to_string(), v.to_string())));
        }
    }
}

#[derive(Clone, Default)]
struct Opts {
    base_url: Option<String>,
    api_key: Option<String>,
    workspace: Option<String>,
    timeout: Option<Duration>,
    max_retries: Option<u32>,
    headers: HeaderMap,
}

/// What an answer is read as.
pub trait Output: Send + 'static {
    type Value: Send;
    #[doc(hidden)]
    fn read(res: reqwest::Response) -> impl Future<Output = Result<Self::Value>> + Send;
}

/// A JSON answer, as `T`.
pub struct Json<T>(PhantomData<fn() -> T>);
/// No answer.
pub struct Empty;
/// A page of `T`.
pub struct PageOf<T>(PhantomData<fn() -> T>);

impl<T: DeserializeOwned + Send + 'static> Output for Json<T> {
    type Value = T;
    async fn read(res: reqwest::Response) -> Result<T> {
        let bytes = res.bytes().await.map_err(Error::Connection)?;
        serde_json::from_slice(&bytes).map_err(Error::Decode)
    }
}

impl Output for Empty {
    type Value = ();
    async fn read(_: reqwest::Response) -> Result<()> {
        Ok(())
    }
}

impl<T: DeserializeOwned + Send + 'static> Output for PageOf<T> {
    type Value = Page<T>;
    async fn read(res: reqwest::Response) -> Result<Page<T>> {
        Json::<Page<T>>::read(res).await
    }
}

/// One page of a list: its items and where the next one starts.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Page<T> {
    pub items: Vec<T>,
    /// The next page's cursor; `None` on the last page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<String>,
}

impl<T> Page<T> {
    pub fn has_next_page(&self) -> bool {
        self.next_cursor.as_deref().is_some_and(|n| !n.is_empty())
    }
}

/// A request, to `.await`, with the options it may take first.
#[must_use = "a request does nothing until it's awaited"]
pub struct Request<'a, O: Output> {
    client: &'a Client,
    spec: Spec,
    opts: Opts,
    _o: PhantomData<O>,
}

impl<'a, O: Output> Request<'a, O> {
    /// This request's Sello Sign, instead of the client's: its URL. A key is
    /// of the installation that made it, so another installation's URL goes
    /// with its own [`api_key`](Self::api_key).
    pub fn base_url(mut self, url: impl Into<String>) -> Self {
        self.opts.base_url = Some(url.into());
        self
    }
    /// This request's API key, instead of the client's.
    pub fn api_key(mut self, key: impl Into<String>) -> Self {
        self.opts.api_key = Some(key.into());
        self
    }
    /// This request's workspace, instead of the client's.
    pub fn workspace(mut self, id: impl Into<String>) -> Self {
        self.opts.workspace = Some(id.into());
        self
    }
    /// This request's timeout, per attempt.
    pub fn timeout(mut self, d: Duration) -> Self {
        self.opts.timeout = Some(d);
        self
    }
    /// This request's retries.
    pub fn max_retries(mut self, n: u32) -> Self {
        self.opts.max_retries = Some(n);
        self
    }
    /// A header sent with this request.
    pub fn header(mut self, name: &str, value: &str) -> Self {
        if let (Ok(n), Ok(v)) = (HeaderName::try_from(name), HeaderValue::try_from(value)) {
            self.opts.headers.insert(n, v);
        }
        self
    }

    /// Sends it.
    pub async fn send(self) -> Result<O::Value> {
        let res = self.client.send(self.spec, &self.opts).await?;
        O::read(res).await
    }
}

impl<'a, T: DeserializeOwned + Send + 'static> Request<'a, PageOf<T>> {
    /// Every item of every page, asking for each page as it's needed.
    pub fn into_stream(self) -> impl Stream<Item = Result<T>> + 'a {
        let Request {
            client, spec, opts, ..
        } = self;
        let state = (Some(String::new()), Vec::<T>::new().into_iter());
        stream::try_unfold(state, move |(mut cursor, mut items)| {
            let (spec, opts) = (spec.clone(), opts.clone());
            async move {
                loop {
                    if let Some(item) = items.next() {
                        return Ok(Some((item, (cursor, items))));
                    }
                    let Some(c) = cursor.take() else {
                        return Ok(None);
                    };
                    let mut spec = spec.clone();
                    spec.query.retain(|(k, _)| k != "cursor");
                    if !c.is_empty() {
                        spec.query.push(("cursor".into(), c));
                    }
                    let page = PageOf::<T>::read(client.send(spec, &opts).await?).await?;
                    cursor = page.next_cursor.filter(|n| !n.is_empty());
                    items = page.items.into_iter();
                }
            }
        })
    }
}

impl<'a, O: Output> IntoFuture for Request<'a, O> {
    type Output = Result<O::Value>;
    type IntoFuture = Pin<Box<dyn Future<Output = Result<O::Value>> + Send + 'a>>;

    fn into_future(self) -> Self::IntoFuture {
        Box::pin(self.send())
    }
}
