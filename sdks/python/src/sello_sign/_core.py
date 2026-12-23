from __future__ import annotations

import asyncio
import email.utils
import json
import math
import os
import random
import time
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from typing import TYPE_CHECKING, Any, Literal, TypeAlias, TypedDict, cast
from urllib.parse import quote as _quote

import httpx

from ._errors import APIConnectionError, APIError, APITimeoutError, SelloSignError, api_error
from ._pagination import AsyncPage, SyncPage
from ._version import __version__

if TYPE_CHECKING:
    from .types import ProblemDetails

DEFAULT_BASE_URL = "https://api.sign.sello.tax"
SELF = "self"
"""The workspace of the key: the one the client reads unless it's given another."""
MAX_RETRY_AFTER = 60.0

DocumentBody: TypeAlias = "str | bytes | Mapping[str, Any] | Sequence[Any]"
"""A document to sign, as it is: a JSON value —a ``dict``, sent with its members in
their order— or its text or bytes, sent as they are: XML if they start with ``<``,
JSON if not."""


class NotGiven:
    """A member left out of the request, unlike ``None``, which sends ``null``."""

    def __bool__(self) -> Literal[False]:
        return False

    def __repr__(self) -> str:
        return "NOT_GIVEN"


NOT_GIVEN = NotGiven()


class RequestOptions(TypedDict, total=False):
    """What every operation takes, after its own arguments."""

    base_url: str
    """This request's Sello Sign, instead of the client's: its URL. A key is of the
    installation that made it, so another installation's URL goes with its own
    ``api_key``."""
    api_key: str
    """This request's API key, instead of the client's."""
    workspace: str
    """This request's workspace, instead of the client's."""
    timeout: float
    """This request's timeout, in seconds."""
    max_retries: int
    extra_headers: Mapping[str, str]


@dataclass(frozen=True)
class Spec:
    """A request as the generated resources describe it."""

    method: str
    path: str
    """Its path; ``{workspace_id}`` is the request's workspace."""
    headers: Mapping[str, str] = field(default_factory=dict)
    query: Mapping[str, Any] = field(default_factory=dict)
    body: Any = None
    """A JSON body."""
    document: Any = None
    """A document to sign, as it is."""
    retry_safe: bool = True
    response: Literal["json", "none"] = "json"


def comma(values: Any) -> Any:
    """An array of the query, comma-separated."""
    if isinstance(values, NotGiven) or values is None:
        return values
    return ",".join(str(v) for v in values)


def quote(segment: str) -> str:
    """A path segment, escaped."""
    return _quote(segment, safe="")


def environment_of(api_key: str) -> Literal["test", "prod"] | None:
    """The environment a key is of, by its prefix."""
    if api_key.startswith("sign_test_"):
        return "test"
    if api_key.startswith("sign_prod_"):
        return "prod"
    return None


def omit(members: Mapping[str, Any]) -> dict[str, Any]:
    """The members given: a body or a query without what's ``NOT_GIVEN``."""
    return {k: v for k, v in members.items() if not isinstance(v, NotGiven)}


def encode_document(document: Any) -> tuple[bytes, str]:
    """A document's payload and its ``Content-Type``: a text or bytes as they are, XML
    if they start with ``<``; any other value, as JSON."""
    if isinstance(document, str):
        document = document.encode()
    if isinstance(document, (bytes, bytearray)):
        data = bytes(document)
        text = data.removeprefix(b"\xef\xbb\xbf").lstrip(b" \t\r\n")
        return data, "application/xml" if text.startswith(b"<") else "application/json"
    return json.dumps(document, ensure_ascii=False, separators=(",", ":")).encode(), "application/json"


class _Base:
    def __init__(
        self,
        api_key: str | None,
        base_url: str | None,
        workspace: str | None,
        timeout: float,
        max_retries: int,
        default_headers: Mapping[str, str] | None,
    ) -> None:
        key = api_key or os.environ.get("SELLO_SIGN_API_KEY")
        if not key:
            raise SelloSignError("No API key: pass api_key or set SELLO_SIGN_API_KEY (sign_test_… or sign_prod_…).")
        self.api_key = key
        self.environment = environment_of(key)
        self.base_url = (base_url or os.environ.get("SELLO_SIGN_BASE_URL") or DEFAULT_BASE_URL).rstrip("/")
        self.workspace = workspace or SELF
        self.timeout = timeout
        self.max_retries = max_retries
        self.default_headers = dict(default_headers or {})

    def _url(self, spec: Spec, opts: RequestOptions) -> httpx.URL:
        path = spec.path.replace("{workspace_id}", quote(opts.get("workspace", self.workspace)), 1)
        params: list[tuple[str, str]] = []
        for k, v in spec.query.items():
            if v is None or isinstance(v, NotGiven):
                continue
            if isinstance(v, (list, tuple)):
                params.extend((k, str(x)) for x in v)
            elif isinstance(v, bool):
                params.append((k, "true" if v else "false"))
            else:
                params.append((k, str(v)))
        base_url = (opts.get("base_url") or self.base_url).rstrip("/")
        return httpx.URL(base_url + path, params=params)

    def _payload(self, spec: Spec, opts: RequestOptions) -> tuple[dict[str, str], bytes | None]:
        key = opts.get("api_key", self.api_key)
        if not key:
            raise SelloSignError("No API key: the request's api_key is empty.")
        headers = {
            "X-API-Key": key,
            "Accept": "application/json",
            "User-Agent": f"sello-sign-sdk-python/{__version__}",
            **self.default_headers,
            **spec.headers,
        }
        content: bytes | None = None
        if spec.document is not None:
            content, headers["Content-Type"] = encode_document(spec.document)
        elif spec.body is not None:
            content = json.dumps(spec.body).encode()
            headers["Content-Type"] = "application/json"
        headers.update(opts.get("extra_headers", {}))
        return headers, content

    @staticmethod
    def _parse(spec: Spec, res: httpx.Response) -> Any:
        if spec.response == "none" or res.status_code == 204:
            return None
        return res.json()

    @staticmethod
    def _error(res: httpx.Response) -> APIError:
        problem: dict[str, Any]
        try:
            parsed = res.json()
            problem = parsed if isinstance(parsed, dict) else {}
        except (json.JSONDecodeError, UnicodeDecodeError):
            problem = {}
        if not problem:
            problem = {"type": "about:blank", "title": res.reason_phrase or f"HTTP {res.status_code}", "status": res.status_code}
            if res.text:
                problem["detail"] = res.text[:500]
        problem.setdefault("type", "about:blank")
        problem.setdefault("status", res.status_code)
        problem.setdefault("title", res.reason_phrase)
        return api_error(res.status_code, cast("ProblemDetails", problem), res.headers)

    def _retry_wait(self, res: httpx.Response | None, attempt: int) -> float:
        if res is not None:
            after = retry_after(res.headers)
            if after is not None:
                return after
        return backoff(attempt)


class SyncCore(_Base):
    """What every generated resource of ``SelloSign`` sends its requests through."""

    def __init__(self, *, http_client: httpx.Client | None = None, **kwargs: Any) -> None:
        super().__init__(**kwargs)
        self.http = http_client or httpx.Client()

    def request(self, spec: Spec, opts: RequestOptions) -> Any:
        url = self._url(spec, opts)
        headers, content = self._payload(spec, opts)
        retries = opts.get("max_retries", self.max_retries)
        timeout = opts.get("timeout", self.timeout)
        attempt = 0
        while True:
            try:
                res = self.http.request(spec.method, url, headers=headers, content=content, timeout=timeout)
            except httpx.TimeoutException as e:
                err: SelloSignError = APITimeoutError(f"{target(spec, url)} timed out")
                cause: Exception = e
            except httpx.TransportError as e:
                err, cause = APIConnectionError(f"{target(spec, url)}: {e}"), e
            else:
                if res.is_success:
                    return self._parse(spec, res)
                error = self._error(res)
                if attempt < retries and retryable(res.status_code, spec.retry_safe):
                    wait_s = self._retry_wait(res, attempt)
                    if wait_s <= MAX_RETRY_AFTER:
                        time.sleep(wait_s)
                        attempt += 1
                        continue
                raise error
            if spec.retry_safe and attempt < retries:
                time.sleep(backoff(attempt))
                attempt += 1
                continue
            raise err from cause

    def page(self, spec: Spec, opts: RequestOptions) -> SyncPage[Any]:
        def fetch(cursor: str | None) -> SyncPage[Any]:
            query = dict(spec.query)
            if cursor:
                query["cursor"] = cursor
            r = self.request(replace(spec, query=query), opts)
            return SyncPage(r.get("items", []), r.get("next_cursor"), fetch)

        return fetch(None)


class AsyncCore(_Base):
    """What every generated resource of ``AsyncSelloSign`` sends its requests through."""

    def __init__(self, *, http_client: httpx.AsyncClient | None = None, **kwargs: Any) -> None:
        super().__init__(**kwargs)
        self.http = http_client or httpx.AsyncClient()

    async def request(self, spec: Spec, opts: RequestOptions) -> Any:
        url = self._url(spec, opts)
        headers, content = self._payload(spec, opts)
        retries = opts.get("max_retries", self.max_retries)
        timeout = opts.get("timeout", self.timeout)
        attempt = 0
        while True:
            try:
                res = await self.http.request(spec.method, url, headers=headers, content=content, timeout=timeout)
            except httpx.TimeoutException as e:
                err: SelloSignError = APITimeoutError(f"{target(spec, url)} timed out")
                cause: Exception = e
            except httpx.TransportError as e:
                err, cause = APIConnectionError(f"{target(spec, url)}: {e}"), e
            else:
                if res.is_success:
                    return self._parse(spec, res)
                error = self._error(res)
                if attempt < retries and retryable(res.status_code, spec.retry_safe):
                    wait_s = self._retry_wait(res, attempt)
                    if wait_s <= MAX_RETRY_AFTER:
                        await asyncio.sleep(wait_s)
                        attempt += 1
                        continue
                raise error
            if spec.retry_safe and attempt < retries:
                await asyncio.sleep(backoff(attempt))
                attempt += 1
                continue
            raise err from cause

    async def page(self, spec: Spec, opts: RequestOptions) -> AsyncPage[Any]:
        async def fetch(cursor: str | None) -> AsyncPage[Any]:
            query = dict(spec.query)
            if cursor:
                query["cursor"] = cursor
            r = await self.request(replace(spec, query=query), opts)
            return AsyncPage(r.get("items", []), r.get("next_cursor"), fetch)

        return await fetch(None)


def target(spec: Spec, url: httpx.URL) -> str:
    """Which Sello Sign didn't answer: a request may name its own."""
    return f"{spec.method} {url.scheme}://{url.netloc.decode()}{url.path}"


def retryable(status: int, safe: bool) -> bool:
    """``429`` always —nothing was done—, the rest only for what's safe to send again."""
    if status == 429:
        return True
    return safe and (status == 408 or status >= 500)


def backoff(attempt: int) -> float:
    """0.5 s, 1 s, 2 s… up to 8 s, with jitter."""
    return min(0.5 * 2**attempt, 8.0) * (0.75 + random.random() * 0.25)


def retry_after(headers: httpx.Headers) -> float | None:
    """``Retry-After``, in seconds: seconds, or an HTTP date."""
    v = headers.get("retry-after", "").strip()
    if not v:
        return None
    if v.isdigit():
        return float(v)
    try:
        when = email.utils.parsedate_to_datetime(v)
    except (TypeError, ValueError):
        return None
    return max(0.0, when.timestamp() - time.time()) if not math.isnan(when.timestamp()) else None
