from __future__ import annotations

from typing import TYPE_CHECKING

import httpx

if TYPE_CHECKING:
    from .types import ProblemDetails


class SelloSignError(Exception):
    """Every error the SDK raises."""


class APIError(SelloSignError):
    """Sello Sign answered with an error: its status and its problem (RFC 9457).

    ``type`` says which one —compare it with ``ProblemType``— and ``detail``
    is written for a person, in Spanish. ``problem`` has the members of a
    limit's (``limit``, ``applies_to``, ``resets_at``…).
    """

    status: int
    type: str
    title: str
    detail: str | None
    problem: ProblemDetails
    headers: httpx.Headers

    def __init__(self, status: int, problem: ProblemDetails, headers: httpx.Headers) -> None:
        self.status = status
        self.problem = problem
        self.type = problem.get("type", "about:blank")
        self.title = problem.get("title", "")
        self.detail = problem.get("detail")
        self.headers = headers
        super().__init__(f"{status} {self.title}" + (f": {self.detail}" if self.detail else ""))

    def is_problem(self, type: str) -> bool:
        """Whether the problem is of ``type``, one of ``ProblemType``."""
        return self.type == type


class BadRequestError(APIError):
    """``400``: the request can't be made as it is (``invalid-request``…)."""


class AuthenticationError(APIError):
    """``401``: the API key is missing, malformed, unknown or revoked."""


class PermissionDeniedError(APIError):
    """``403``: the key may not do this: its scopes, its organization, or a route only the panel calls."""


class NotFoundError(APIError):
    """``404``: it doesn't exist, or the key doesn't reach it."""


class ConflictError(APIError):
    """``409``: permanent until something changes (``certificate-not-active``, ``organization-ambiguous``…)."""


class UnprocessableEntityError(APIError):
    """``422``: a document or a certificate the organization's country can't read (``invalid-document``…)."""


class RateLimitError(APIError):
    """``429``: past the signatures per minute of the key or the workspace (``rate-limited``), which the
    SDK already retried, or past the month's (``monthly-limit-reached``, until ``resets_at``)."""


class InternalServerError(APIError):
    """``5xx``: Sello Sign couldn't now; the SDK already retried what's safe to."""


def api_error(status: int, problem: ProblemDetails, headers: httpx.Headers) -> APIError:
    cls: type[APIError] = {
        400: BadRequestError,
        401: AuthenticationError,
        403: PermissionDeniedError,
        404: NotFoundError,
        409: ConflictError,
        422: UnprocessableEntityError,
        429: RateLimitError,
    }.get(status, InternalServerError if status >= 500 else APIError)
    return cls(status, problem, headers)


class APIConnectionError(SelloSignError):
    """Sello Sign couldn't be reached, or the connection dropped."""


class APITimeoutError(APIConnectionError):
    """The request took longer than its ``timeout``."""
