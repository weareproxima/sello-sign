"""A stand-in for Sello Sign, as an httpx transport."""

from __future__ import annotations

import json
from typing import Any

import httpx

KEY = "sign_test_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG"
OTHER_KEY = "sign_prod_9876543210abcdefghijklmnopqrstuvwxyzABCDEFG"
ORG = "0193a0b1-0000-7000-8000-00000000000a"

SIGNED = {"signature": "eyJhbGciOiJSUzUxMiJ9.e30.c2ln", "document_id": "D", "document_type": "01"}


def organization(id: str) -> dict[str, Any]:
    return {
        "id": id, "workspace_id": "0193a0b1-0000-7000-8000-000000000001", "name": "Ejemplo, S.A. de C.V.",
        "tax_id": "06140101011011", "country": "SV", "contact_email": None, "relation": "owned",
        "sello_workspace_id": None, "delegation": None, "certificates": {"test": None, "prod": None},
        "created_at": "2026-12-17T15:04:05Z",
    }


def problem(status: int, type: str = "about:blank", **members: Any) -> dict[str, Any]:
    return {"type": type, "title": "Error", "status": status, **members}


class Sign:
    """Answers each route with its answers, in order; the last one repeats."""

    def __init__(self) -> None:
        self.received: list[httpx.Request] = []
        self.routes: dict[str, list[dict[str, Any]]] = {}

    def on(self, method: str, path: str, *answers: dict[str, Any]) -> None:
        self.routes[f"{method} {path}"] = list(answers)

    def handle(self, request: httpx.Request) -> httpx.Response:
        request.read()
        self.received.append(request)
        answers = self.routes.get(f"{request.method} {request.url.raw_path.decode().split('?')[0]}")
        if not answers:
            return httpx.Response(404, json=problem(404, "not-found"))
        a = answers.pop(0) if len(answers) > 1 else answers[0]
        status = a.get("status", 200)
        headers = dict(a.get("headers", {}))
        if "json" in a:
            headers["Content-Type"] = "application/problem+json" if status >= 400 else "application/json"
            return httpx.Response(status, content=json.dumps(a["json"]).encode(), headers=headers)
        return httpx.Response(status, content=a.get("body", b""), headers=headers)

    def body(self, i: int) -> Any:
        return json.loads(self.received[i].content)
