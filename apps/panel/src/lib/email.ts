/**
 * The panel's e-mail: an SMTP server with `SMTP_URL` (`lib/smtp.ts`; in the
 * cloud, Recado), else the server's console. Every e-mail the panel sends
 * goes through here: the sales inquiry (`lib/sales-inquiry.ts`), the
 * invitations (`lib/invitations.ts`) and better-auth's.
 *
 * Server only: it reads the URL, which carries a password.
 */

import { readConfig } from './config'
import { serverEnv } from './env'
import { buildMessage, parseAddress, parseSmtpUrl, sendSmtp } from './smtp'

export type EmailMessage = {
	to: string
	subject: string
	text: string
	html?: string
	/** Where a reply goes, when it isn't `EMAIL_FROM`. */
	replyTo?: string
}

/** The SMTP server (`SMTP_URL`; `null` → the console) and the sender,
 * `EMAIL_FROM`. */
export type EmailSettings = {
	smtpUrl: string | null
	from: string
}

/**
 * Sends `message` with `settings`. Without a server it writes it to the
 * console and returns. Throws if the server refuses it: the caller decides
 * whether that fails what it was doing.
 */
export async function deliverEmail(
	message: EmailMessage,
	settings: EmailSettings
): Promise<void> {
	if (settings.smtpUrl) {
		await sendSmtp(
			parseSmtpUrl(settings.smtpUrl),
			{
				from: parseAddress(settings.from).address,
				to: parseAddress(message.to).address,
			},
			buildMessage({ from: settings.from, ...message })
		)
		return
	}
	console.info(
		`[email] to=${message.to} subject=${message.subject}\n${message.text}`
	)
}

/** `deliverEmail` with the environment's settings (`SMTP_URL`,
 * `EMAIL_FROM`), read at each call, so it works on Workers. */
export function sendEmail(message: EmailMessage): Promise<void> {
	return deliverEmail(message, readConfig(serverEnv()).email)
}

/** Escapes text for an e-mail's HTML. */
export const escapeHtml = (s: string) =>
	s.replace(
		/[&<>"']/g,
		(c) =>
			({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
				c
			]!
	)
