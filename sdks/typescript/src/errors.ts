import type { ProblemDetails } from './generated/types.js'

/** Every error the SDK throws. */
export class SelloSignError extends Error {
	override name = 'SelloSignError'
}

/**
 * Sello Sign answered with an error: its status and its problem (RFC 9457),
 * whose `type` says which one —compare it with `ProblemTypes`— and whose
 * `detail` is written for a person, in Spanish.
 */
export class APIError extends SelloSignError {
	override name = 'APIError'
	/** The HTTP status. */
	readonly status: number
	/** The problem's type: one of `ProblemTypes`, or `about:blank`. */
	readonly type: string
	readonly title: string
	readonly detail?: string
	/** The whole problem, with the members of a limit's (`limit`, `applies_to`, `resets_at`…). */
	readonly problem: ProblemDetails
	readonly headers: Headers

	constructor(status: number, problem: ProblemDetails, headers: Headers) {
		super(
			`${status} ${problem.title}${problem.detail ? `: ${problem.detail}` : ''}`
		)
		this.status = status
		this.problem = problem
		this.type = problem.type
		this.title = problem.title
		this.detail = problem.detail
		this.headers = headers
	}

	/** Whether the problem is of `type`, one of `ProblemTypes`. */
	is(type: string): boolean {
		return this.type === type
	}

	static from(status: number, problem: ProblemDetails, headers: Headers) {
		const E =
			status === 400
				? BadRequestError
				: status === 401
					? AuthenticationError
					: status === 403
						? PermissionDeniedError
						: status === 404
							? NotFoundError
							: status === 409
								? ConflictError
								: status === 422
									? UnprocessableEntityError
									: status === 429
										? RateLimitError
										: status >= 500
											? InternalServerError
											: APIError
		return new E(status, problem, headers)
	}
}

/** `400`: the request can't be made as it is (`invalid-request`…). */
export class BadRequestError extends APIError {
	override name = 'BadRequestError'
}
/** `401`: the API key is missing, malformed, unknown or revoked. */
export class AuthenticationError extends APIError {
	override name = 'AuthenticationError'
}
/** `403`: the key may not do this: its scopes, its organization, or a route only the panel calls. */
export class PermissionDeniedError extends APIError {
	override name = 'PermissionDeniedError'
}
/** `404`: it doesn't exist, or the key doesn't reach it. */
export class NotFoundError extends APIError {
	override name = 'NotFoundError'
}
/** `409`: permanent until something changes (`certificate-not-active`, `organization-ambiguous`…). */
export class ConflictError extends APIError {
	override name = 'ConflictError'
}
/** `422`: a document or a certificate the organization's country can't read (`invalid-document`, `invalid-certificate`…). */
export class UnprocessableEntityError extends APIError {
	override name = 'UnprocessableEntityError'
}
/**
 * `429`: past the signatures per minute of the key or the workspace
 * (`rate-limited`), which the SDK already retried, or past the month's
 * (`monthly-limit-reached`, until `resets_at`).
 */
export class RateLimitError extends APIError {
	override name = 'RateLimitError'
}
/** `5xx`: Sello Sign couldn't now; the SDK already retried what's safe to. */
export class InternalServerError extends APIError {
	override name = 'InternalServerError'
}

/** Sello Sign couldn't be reached, or the connection dropped. */
export class APIConnectionError extends SelloSignError {
	override name = 'APIConnectionError'
}

/** The request took longer than its `timeout`. */
export class APITimeoutError extends APIConnectionError {
	override name = 'APITimeoutError'
}
