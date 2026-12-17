from __future__ import annotations

from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from typing import Generic, TypeVar

T = TypeVar("T")


class SyncPage(Generic[T]):
    """One page of a list; iterating it goes through every item of this page and
    of the ones after it, asking for them as they're needed."""

    def __init__(self, items: list[T], next_cursor: str | None, fetch: Callable[[str], SyncPage[T]]) -> None:
        self.items = items
        self.next_cursor = next_cursor
        """The next page's cursor; ``None`` on the last page."""
        self._fetch = fetch

    def has_next_page(self) -> bool:
        return bool(self.next_cursor)

    def get_next_page(self) -> SyncPage[T]:
        if not self.next_cursor:
            raise StopIteration("this is the last page")
        return self._fetch(self.next_cursor)

    def __iter__(self) -> Iterator[T]:
        page: SyncPage[T] = self
        while True:
            yield from page.items
            if not page.has_next_page():
                return
            page = page.get_next_page()


class AsyncPage(Generic[T]):
    """One page of a list; ``async for`` goes through every item of this page and
    of the ones after it."""

    def __init__(self, items: list[T], next_cursor: str | None, fetch: Callable[[str], Awaitable[AsyncPage[T]]]) -> None:
        self.items = items
        self.next_cursor = next_cursor
        """The next page's cursor; ``None`` on the last page."""
        self._fetch = fetch

    def has_next_page(self) -> bool:
        return bool(self.next_cursor)

    async def get_next_page(self) -> AsyncPage[T]:
        if not self.next_cursor:
            raise StopAsyncIteration("this is the last page")
        return await self._fetch(self.next_cursor)

    async def __aiter__(self) -> AsyncIterator[T]:
        page: AsyncPage[T] = self
        while True:
            for item in page.items:
                yield item
            if not page.has_next_page():
                return
            page = await page.get_next_page()
