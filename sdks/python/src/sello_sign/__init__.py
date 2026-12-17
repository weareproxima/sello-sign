"""The client of Sello Sign's API (``api.sign.sello.tax``)."""

from . import types
from ._client import AsyncSelloSign, SelloSign
from ._core import DEFAULT_BASE_URL, NOT_GIVEN, SELF, DocumentBody, NotGiven, RequestOptions, environment_of
from ._errors import (
    APIConnectionError,
    APIError,
    APITimeoutError,
    AuthenticationError,
    BadRequestError,
    ConflictError,
    InternalServerError,
    NotFoundError,
    PermissionDeniedError,
    RateLimitError,
    SelloSignError,
    UnprocessableEntityError,
)
from ._pagination import AsyncPage, SyncPage
from ._version import __version__
from .types import ProblemType

__all__ = [
    "APIConnectionError",
    "APIError",
    "APITimeoutError",
    "AsyncPage",
    "AsyncSelloSign",
    "AuthenticationError",
    "BadRequestError",
    "ConflictError",
    "DEFAULT_BASE_URL",
    "DocumentBody",
    "InternalServerError",
    "NOT_GIVEN",
    "NotFoundError",
    "NotGiven",
    "PermissionDeniedError",
    "ProblemType",
    "RateLimitError",
    "RequestOptions",
    "SELF",
    "SelloSign",
    "SelloSignError",
    "SyncPage",
    "UnprocessableEntityError",
    "__version__",
    "environment_of",
    "types",
]
