from __future__ import annotations

import os
import unittest
from unittest import mock

import httpx

from sello_sign import (
    DEFAULT_BASE_URL,
    APIConnectionError,
    APIError,
    AsyncSelloSign,
    AuthenticationError,
    ConflictError,
    InternalServerError,
    ProblemType,
    RateLimitError,
    SelloSign,
    SelloSignError,
    UnprocessableEntityError,
)

from .fake import KEY, ORG, OTHER_KEY, SIGNED, Sign, organization, problem


class SyncTest(unittest.TestCase):
    def setUp(self) -> None:
        self.sign = Sign()
        self.client = self.make()

    def make(self, workspace: str | None = None) -> SelloSign:
        transport = httpx.MockTransport(self.sign.handle)
        return SelloSign(api_key=KEY, base_url="https://sign.test", workspace=workspace, http_client=httpx.Client(transport=transport))

    def test_the_key_and_the_environment(self) -> None:
        self.sign.on("GET", "/workspaces/self", {"json": {"id": "W", "role": None}})
        self.client.workspaces.retrieve(extra_headers={"X-Trace": "t-1"})
        r = self.sign.received[0]
        self.assertEqual(r.headers["x-api-key"], KEY)
        self.assertNotIn("authorization", r.headers)
        self.assertTrue(r.headers["user-agent"].startswith("sello-sign-sdk-python/"))
        self.assertEqual(r.headers["x-trace"], "t-1")
        self.assertEqual(self.client.environment, "test")
        self.assertEqual(SelloSign(api_key="sign_prod_x").environment, "prod")
        self.assertIsNone(SelloSign(api_key="x").environment)
        with mock.patch.dict(os.environ, {"SELLO_SIGN_API_KEY": ""}):
            with self.assertRaises(SelloSignError):
                SelloSign()

    def test_the_key_and_the_url_from_the_environment(self) -> None:
        with mock.patch.dict(os.environ, {"SELLO_SIGN_API_KEY": "sign_prod_env", "SELLO_SIGN_BASE_URL": "https://mine.test/"}):
            c = SelloSign(http_client=httpx.Client(transport=httpx.MockTransport(self.sign.handle)))
        self.sign.on("GET", "/workspaces/self", {"json": {"id": "W"}})
        c.workspaces.retrieve()
        r = self.sign.received[0]
        self.assertEqual(r.headers["x-api-key"], "sign_prod_env")
        self.assertEqual(r.url.host, "mine.test")

    def test_the_workspace_is_the_keys_unless_its_given_another(self) -> None:
        for w in ("self", "W2", "W3"):
            self.sign.on("GET", f"/workspaces/{w}/organizations/{ORG}", {"json": organization(ORG)})
        self.client.organizations.retrieve(ORG)
        self.client.organizations.retrieve(ORG, workspace="W2")
        self.make(workspace="W3").organizations.retrieve(ORG)
        self.assertEqual([r.url.path.split("/")[2] for r in self.sign.received], ["self", "W2", "W3"])

    def sent(self) -> list[tuple[str, str]]:
        return [(f"{r.url.scheme}://{r.url.netloc.decode()}", r.headers["x-api-key"]) for r in self.sign.received]

    def test_a_requests_own_url_and_key_are_only_for_that_request(self) -> None:
        self.sign.on("POST", "/signatures", {"json": SIGNED})
        self.client.signatures.sign(ORG, {}, base_url="http://192.0.2.20:4441/", api_key=OTHER_KEY)
        self.client.signatures.sign(ORG, {})
        # The same installation at another address: the client's key.
        self.client.signatures.sign(ORG, {}, base_url="http://192.0.2.20:4441")
        self.assertEqual(self.sent(), [
            ("http://192.0.2.20:4441", OTHER_KEY),
            ("https://sign.test", KEY),
            ("http://192.0.2.20:4441", KEY),
        ])
        self.assertEqual({r.url.path for r in self.sign.received}, {"/signatures"})

    def test_a_requests_own_url_is_for_every_page_of_a_list(self) -> None:
        self.sign.on(
            "GET", "/workspaces/self/organizations",
            {"json": {"items": [organization("A")], "next_cursor": "c2"}},
            {"json": {"items": [organization("B")], "next_cursor": None}},
        )
        ids = [o["id"] for o in self.client.organizations.list(base_url="http://192.0.2.20:4441", api_key=OTHER_KEY)]
        self.assertEqual(ids, ["A", "B"])
        self.assertEqual(self.sent(), [("http://192.0.2.20:4441", OTHER_KEY)] * 2)

    def test_an_empty_url_is_none_and_an_empty_key_an_error(self) -> None:
        self.sign.on("GET", "/workspaces/self", {"json": {"id": "W"}})
        self.client.workspaces.retrieve(base_url="")
        with self.assertRaises(SelloSignError):
            self.client.workspaces.retrieve(base_url="http://192.0.2.20:4441", api_key="")
        self.assertEqual(self.sent(), [("https://sign.test", KEY)])
        with mock.patch.dict(os.environ, {"SELLO_SIGN_BASE_URL": ""}):
            self.assertEqual(SelloSign(api_key=KEY)._core.base_url, DEFAULT_BASE_URL)
        with mock.patch.dict(os.environ, {"SELLO_SIGN_BASE_URL": "https://mine.test"}):
            self.assertEqual(SelloSign(api_key=KEY, base_url="")._core.base_url, "https://mine.test")

    def test_an_error_says_which_sign_didnt_answer(self) -> None:
        def refuse(request: httpx.Request) -> httpx.Response:
            raise httpx.ConnectError("refused")

        client = SelloSign(api_key=KEY, http_client=httpx.Client(transport=httpx.MockTransport(refuse)))
        with self.assertRaises(APIConnectionError) as caught:
            client.signatures.sign(ORG, {}, base_url="http://192.0.2.20:4441")
        self.assertEqual(str(caught.exception), "POST http://192.0.2.20:4441/signatures: refused")

    def test_signing_a_json_document_with_its_organization(self) -> None:
        self.sign.on("POST", "/signatures", {"json": SIGNED})
        dte = {"identificacion": {"version": 1}, "emisor": {"nit": "x", "nombre": "Pérez & Cía"}}
        signed = self.client.signatures.sign("0614-010101-101-1", dte)
        self.assertEqual(signed["signature"], SIGNED["signature"])
        r = self.sign.received[0]
        self.assertEqual(r.headers["x-organization-id"], "0614-010101-101-1")
        self.assertEqual(r.headers["content-type"], "application/json")
        self.assertEqual(r.content.decode(), '{"identificacion":{"version":1},"emisor":{"nit":"x","nombre":"Pérez & Cía"}}')

    def test_signing_a_text_as_it_is(self) -> None:
        self.sign.on("POST", "/signatures", {"json": SIGNED})
        xml = '\n<?xml version="1.0"?><FacturaElectronica/>'
        cases = [
            (xml, xml.encode(), "application/xml"),
            ('{"b":1,  "a":2}', b'{"b":1,  "a":2}', "application/json"),
            (b"\xef\xbb\xbf <x/>", b"\xef\xbb\xbf <x/>", "application/xml"),
        ]
        for document, _, _ in cases:
            self.client.signatures.sign(ORG, document)
        for r, (_, body, content_type) in zip(self.sign.received, cases):
            self.assertEqual(r.content, body)
            self.assertEqual(r.headers["content-type"], content_type)

    def test_signing_isnt_sent_again_after_a_500_but_is_after_a_429(self) -> None:
        self.sign.on("POST", "/signatures", {"status": 500, "json": problem(500, ProblemType.INTERNAL)})
        with self.assertRaises(InternalServerError):
            self.client.signatures.sign(ORG, {})
        self.assertEqual(len(self.sign.received), 1)
        limited = problem(429, ProblemType.RATE_LIMITED, applies_to="api_key", limit=60)
        self.sign.on("POST", "/signatures", {"status": 429, "json": limited, "headers": {"Retry-After": "0"}}, {"json": SIGNED})
        self.assertEqual(self.client.signatures.sign(ORG, {})["document_type"], "01")
        self.assertEqual(len(self.sign.received), 3)

    def test_verifying_a_signature(self) -> None:
        self.sign.on("POST", "/verifications", {"json": {"valid": True, "document": "{}", "document_id": "D", "document_type": "01"}})
        v = self.client.verifications.verify(ORG, signature="jws")
        self.assertTrue(v["valid"])
        self.assertEqual(self.sign.received[0].headers["x-organization-id"], ORG)
        self.assertEqual(self.sign.body(0), {"signature": "jws"})

    def test_a_problem_with_its_type_and_members(self) -> None:
        self.sign.on("POST", "/signatures", {"status": 422, "json": problem(422, ProblemType.INVALID_DOCUMENT, detail="El documento no es un DTE.")})
        with self.assertRaises(UnprocessableEntityError) as caught:
            self.client.signatures.sign(ORG, {})
        e = caught.exception
        self.assertTrue(e.is_problem(ProblemType.INVALID_DOCUMENT))
        self.assertEqual(e.type, "invalid-document")
        self.assertEqual(e.detail, "El documento no es un DTE.")
        self.assertEqual(e.status, 422)

    def test_the_months_limit_isnt_waited_for(self) -> None:
        monthly = problem(429, ProblemType.MONTHLY_LIMIT_REACHED, environment="test", limit=1000, resets_at="2027-01-01T00:00:00Z")
        self.sign.on("POST", "/signatures", {"status": 429, "json": monthly, "headers": {"Retry-After": "1209600"}})
        with self.assertRaises(RateLimitError) as caught:
            self.client.signatures.sign(ORG, {})
        self.assertEqual(caught.exception.problem.get("resets_at"), "2027-01-01T00:00:00Z")
        self.assertEqual(len(self.sign.received), 1)

    def test_a_409_and_a_401_are_never_retried(self) -> None:
        self.sign.on("DELETE", f"/workspaces/self/organizations/{ORG}", {"status": 409, "json": problem(409, ProblemType.ORGANIZATION_HAS_DELEGATIONS)})
        with self.assertRaises(ConflictError):
            self.client.organizations.delete(ORG)
        self.sign.on("GET", "/workspaces/self/api-keys", {"status": 401, "json": problem(401, ProblemType.UNAUTHORIZED)})
        with self.assertRaises(AuthenticationError):
            self.client.api_keys.list()
        self.assertEqual(len(self.sign.received), 2)

    def test_a_503_is_retried_where_its_safe(self) -> None:
        down = {"status": 503, "json": problem(503, ProblemType.UNAVAILABLE)}
        self.sign.on("POST", "/workspaces/self/api-keys", down)
        with self.assertRaises(InternalServerError):
            self.client.api_keys.create(name="ci", environment="test", scopes=["sign"])
        self.assertEqual(len(self.sign.received), 1)
        self.sign.on("GET", "/workspaces/self", down)
        with self.assertRaises(InternalServerError):
            self.client.workspaces.retrieve(max_retries=1)
        self.assertEqual(len(self.sign.received), 3)
        # Creating an organization answers the one there is: it's retried.
        self.sign.on("POST", "/workspaces/self/organizations", {**down, "headers": {"Retry-After": "0"}}, {"status": 201, "json": organization(ORG)})
        self.assertEqual(self.client.organizations.create(name="Ejemplo", tax_id="06140101011011", country="SV")["id"], ORG)

    def test_an_answer_that_isnt_a_problem(self) -> None:
        self.sign.on("GET", "/workspaces/self", {"status": 502, "body": b"<html>bad gateway</html>"})
        with self.assertRaises(InternalServerError) as caught:
            self.client.workspaces.retrieve(max_retries=0)
        self.assertEqual(caught.exception.status, 502)
        self.assertEqual(caught.exception.type, "about:blank")

    def test_every_page(self) -> None:
        self.sign.on(
            "GET",
            "/workspaces/self/organizations",
            {"json": {"items": [organization("A"), organization("B")], "next_cursor": "c2"}},
            {"json": {"items": [organization("C")], "next_cursor": None}},
        )
        ids = [o["id"] for o in self.client.organizations.list(relation="owned", limit=2)]
        self.assertEqual(ids, ["A", "B", "C"])
        first, second = self.sign.received
        self.assertEqual(first.url.params["relation"], "owned")
        self.assertNotIn("cursor", first.url.params)
        self.assertEqual(second.url.params["cursor"], "c2")
        self.assertEqual(second.url.params["limit"], "2")

    def test_one_page_and_a_keyword(self) -> None:
        self.sign.on("GET", "/workspaces/self/signatures", {"json": {"items": [{"id": "S"}], "next_cursor": "n"}})
        page = self.client.signatures.list(environment="prod", from_="2026-12-01T00:00:00Z")
        self.assertEqual(len(page.items), 1)
        self.assertTrue(page.has_next_page())
        self.assertEqual(page.next_cursor, "n")
        params = self.sign.received[0].url.params
        self.assertEqual(params["environment"], "prod")
        self.assertEqual(params["from"], "2026-12-01T00:00:00Z")

    def test_a_list_that_isnt_paged_and_an_escaped_path(self) -> None:
        self.sign.on("GET", "/workspaces/self/organizations/a%2Fb/certificates", {"json": {"items": [], "next_cursor": None}})
        self.assertEqual(self.client.certificates.list("a/b")["items"], [])

    def test_a_member_set_to_none_is_sent_one_left_out_is_not(self) -> None:
        self.sign.on("PATCH", f"/workspaces/self/organizations/{ORG}", {"json": organization(ORG)})
        self.client.organizations.update(ORG, contact_email=None)
        self.assertEqual(self.sign.body(0), {"contact_email": None})

    def test_a_delete_answers_nothing(self) -> None:
        self.sign.on("DELETE", "/workspaces/self/api-keys/K", {"status": 204})
        self.assertIsNone(self.client.api_keys.revoke("K"))


class AsyncTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self.sign = Sign()
        self.client = AsyncSelloSign(api_key=KEY, base_url="https://sign.test", http_client=httpx.AsyncClient(transport=httpx.MockTransport(self.sign.handle)))

    async def asyncTearDown(self) -> None:
        await self.client.close()

    async def test_signing_after_a_429(self) -> None:
        limited = problem(429, ProblemType.RATE_LIMITED, applies_to="workspace", limit=600)
        self.sign.on("POST", "/signatures", {"status": 429, "json": limited, "headers": {"Retry-After": "0"}}, {"json": SIGNED})
        signed = await self.client.signatures.sign(ORG, "<x/>")
        self.assertEqual(signed["document_type"], "01")
        self.assertEqual([r.headers["content-type"] for r in self.sign.received], ["application/xml"] * 2)

    async def test_pages(self) -> None:
        self.sign.on("GET", "/workspaces/self/api-keys", {"json": {"items": [{"id": "A"}], "next_cursor": "n"}}, {"json": {"items": [{"id": "B"}], "next_cursor": None}})
        page = await self.client.api_keys.list()
        self.assertTrue(page.has_next_page())
        self.assertEqual([k["id"] async for k in page], ["A", "B"])

    async def test_an_error(self) -> None:
        self.sign.on("GET", f"/workspaces/self/organizations/{ORG}", {"status": 404, "json": problem(404, ProblemType.ORGANIZATION_NOT_FOUND)})
        with self.assertRaises(APIError) as caught:
            await self.client.organizations.retrieve(ORG)
        self.assertEqual(caught.exception.type, ProblemType.ORGANIZATION_NOT_FOUND)


if __name__ == "__main__":
    unittest.main()
