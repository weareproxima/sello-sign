// A stand-in for Sello Sign: answers each request with what the test queued
// for it, and keeps what it received.
export interface Received {
	method: string
	path: string
	query: URLSearchParams
	headers: Headers
	body: string
}

export type Answer = {
	status?: number
	json?: unknown
	body?: string | Uint8Array
	headers?: Record<string, string>
}

export function fakeSign() {
	const received: Received[] = []
	const routes: { method: string; path: string; answers: Answer[] }[] = []
	const server = Bun.serve({
		port: 0,
		async fetch(req) {
			const url = new URL(req.url)
			received.push({
				method: req.method,
				path: url.pathname,
				query: url.searchParams,
				headers: req.headers,
				body: await req.text(),
			})
			const route = routes.find(
				(r) => r.method === req.method && r.path === url.pathname
			)
			const answer =
				route && route.answers.length > 1
					? route.answers.shift()!
					: route?.answers[0]
			if (!answer)
				return Response.json(
					{ type: 'not-found', title: 'Not Found', status: 404 },
					{ status: 404 }
				)
			const headers = new Headers(answer.headers)
			if (answer.json !== undefined) {
				const problem = (answer.status ?? 200) >= 400
				headers.set(
					'Content-Type',
					problem ? 'application/problem+json' : 'application/json'
				)
				return new Response(JSON.stringify(answer.json), {
					status: answer.status ?? 200,
					headers,
				})
			}
			return new Response((answer.body ?? null) as BodyInit | null, {
				status: answer.status ?? 200,
				headers,
			})
		},
	})
	return {
		url: `http://127.0.0.1:${server.port}`,
		received,
		/** Answers method path with answers, in order; the last one repeats. */
		on(method: string, path: string, ...answers: Answer[]) {
			const i = routes.findIndex((r) => r.method === method && r.path === path)
			if (i >= 0) routes.splice(i, 1)
			routes.push({ method, path, answers })
		},
		stop: () => server.stop(true),
	}
}

export const SIGNED = {
	signature: 'eyJhbGciOiJSUzUxMiJ9.e30.c2ln',
	document_id: '0F9A3D3E-1B2C-4D5E-8F90-A1B2C3D4E5F6',
	document_type: '01',
}

export const org = (id: string) => ({
	id,
	workspace_id: '0193a0b1-0000-7000-8000-000000000001',
	name: 'Ejemplo, S.A. de C.V.',
	tax_id: '06140101011011',
	country: 'SV',
	contact_email: null,
	relation: 'owned',
	sello_workspace_id: null,
	delegation: null,
	certificates: { test: null, prod: null },
	created_at: '2026-12-17T15:04:05Z',
})
