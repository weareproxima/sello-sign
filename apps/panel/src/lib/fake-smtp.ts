/** A fake SMTP server, for the tests of the panel's e-mail. */

import { createServer, type Server, type Socket } from 'node:net'

/** An SMTP server on 127.0.0.1 that answers each command (RCPT and the end
 * of DATA as set) and keeps what it was told. */
type Fake = {
	url: (user?: string) => string
	commands: string[]
	auth: string | null
	data: string | null
	rcpt: string
	end: string
}

const servers: Server[] = []

/** Closes every fake server: after each test, or before to have none. */
export function closeSmtp(): void {
	for (const s of servers.splice(0)) s.close()
}

export async function fakeSmtp(): Promise<Fake> {
	const fake: Fake = {
		url: () => '',
		commands: [],
		auth: null,
		data: null,
		rcpt: '250 2.1.5 ok',
		end: '250 2.0.0 queued',
	}
	const server = createServer((socket: Socket) => {
		const say = (line: string) => socket.write(`${line}\r\n`)
		let buffer = ''
		let inData = false
		let body: string[] = []
		say('220 fake ESMTP')
		socket.on('data', (chunk) => {
			buffer += chunk.toString('utf8')
			let end: number
			while ((end = buffer.indexOf('\r\n')) >= 0) {
				const line = buffer.slice(0, end)
				buffer = buffer.slice(end + 2)
				if (inData) {
					if (line === '.') {
						inData = false
						fake.data = body.join('\r\n')
						say(fake.end)
					} else {
						// RFC 5321 §4.5.2: the client doubled a leading dot.
						body.push(line.startsWith('.') ? line.slice(1) : line)
					}
					continue
				}
				const upper = line.toUpperCase()
				fake.commands.push(
					upper.startsWith('AUTH')
						? 'AUTH'
						: line.split(' ')[0] === 'EHLO'
							? 'EHLO'
							: line
				)
				if (upper.startsWith('EHLO')) {
					say('250-fake')
					say('250-AUTH PLAIN')
					say('250 SIZE 1000000')
				} else if (upper.startsWith('AUTH PLAIN ')) {
					fake.auth = line.slice('AUTH PLAIN '.length)
					say('235 2.7.0 ok')
				} else if (upper.startsWith('MAIL FROM:')) say('250 2.1.0 ok')
				else if (upper.startsWith('RCPT TO:')) say(fake.rcpt)
				else if (upper === 'DATA') {
					inData = true
					body = []
					say('354 go ahead')
				} else if (upper === 'QUIT') {
					say('221 bye')
					socket.end()
				} else say('502 5.5.1 unknown')
			}
		})
	})
	servers.push(server)
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	const { port } = server.address() as { port: number }
	fake.url = (user) => `smtp://${user ? `${user}@` : ''}127.0.0.1:${port}`
	return fake
}

/** The message as the server got it: its headers and the decoded parts. */
export function readMessage(data: string) {
	const [head, ...rest] = data.split('\r\n\r\n')
	const headers = Object.fromEntries(
		head!.split('\r\n').map((l) => {
			const i = l.indexOf(':')
			return [l.slice(0, i), l.slice(i + 2)]
		})
	)
	return { headers, rest: rest.join('\r\n\r\n') }
}

/** The text of a part, sent in base64. */
export const decodeBase64 = (b64: string) =>
	new TextDecoder().decode(
		Uint8Array.from(atob(b64.replace(/\s+/g, '')), (c) => c.charCodeAt(0))
	)
