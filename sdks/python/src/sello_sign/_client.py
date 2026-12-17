from __future__ import annotations

from collections.abc import Mapping
from types import TracebackType
from typing import Literal

import httpx

from ._core import AsyncCore, SyncCore
from ._resources import _AsyncResources, _SyncResources


class SelloSign(_SyncResources):
    """The client of Sello Sign's API (``api.sign.sello.tax``, or your own
    installation's), with an API key of one workspace and one environment.

    ``api_key`` defaults to ``SELLO_SIGN_API_KEY``, and ``base_url`` to
    ``SELLO_SIGN_BASE_URL`` or ``https://api.sign.sello.tax``. ``workspace``
    is the one whose organizations, keys and signatures it reads: ``self``,
    the key's, by default. ``timeout`` is in seconds; ``max_retries`` is how
    many times a failed request is tried again.
    """

    def __init__(
        self,
        *,
        api_key: str | None = None,
        base_url: str | None = None,
        workspace: str | None = None,
        timeout: float = 60.0,
        max_retries: int = 2,
        default_headers: Mapping[str, str] | None = None,
        http_client: httpx.Client | None = None,
    ) -> None:
        self._core = SyncCore(
            api_key=api_key,
            base_url=base_url,
            workspace=workspace,
            timeout=timeout,
            max_retries=max_retries,
            default_headers=default_headers,
            http_client=http_client,
        )
        super().__init__(self._core)

    @property
    def environment(self) -> Literal["test", "prod"] | None:
        """The key's environment, by its prefix."""
        return self._core.environment

    @property
    def workspace(self) -> str:
        """The workspace the client reads."""
        return self._core.workspace

    def close(self) -> None:
        self._core.http.close()

    def __enter__(self) -> SelloSign:
        return self

    def __exit__(self, exc_type: type[BaseException] | None, exc: BaseException | None, tb: TracebackType | None) -> None:
        self.close()


class AsyncSelloSign(_AsyncResources):
    """``SelloSign`` for asyncio: every operation is a coroutine."""

    def __init__(
        self,
        *,
        api_key: str | None = None,
        base_url: str | None = None,
        workspace: str | None = None,
        timeout: float = 60.0,
        max_retries: int = 2,
        default_headers: Mapping[str, str] | None = None,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self._core = AsyncCore(
            api_key=api_key,
            base_url=base_url,
            workspace=workspace,
            timeout=timeout,
            max_retries=max_retries,
            default_headers=default_headers,
            http_client=http_client,
        )
        super().__init__(self._core)

    @property
    def environment(self) -> Literal["test", "prod"] | None:
        return self._core.environment

    @property
    def workspace(self) -> str:
        return self._core.workspace

    async def close(self) -> None:
        await self._core.http.aclose()

    async def __aenter__(self) -> AsyncSelloSign:
        return self

    async def __aexit__(self, exc_type: type[BaseException] | None, exc: BaseException | None, tb: TracebackType | None) -> None:
        await self.close()
