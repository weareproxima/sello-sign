// Writes the SDKs' generated files from Sello Sign's contract, or, with
// --check, fails if any of them isn't what the contract makes.
//
//   bun sdks/codegen/main.ts [--check] [typescript|go|python|dotnet|rust…]
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { load } from './ir.ts'
import * as dotnet from './dotnet.ts'
import * as go from './go.ts'
import * as python from './python.ts'
import * as rust from './rust.ts'
import * as typescript from './typescript.ts'

const ROOT = new URL('..', import.meta.url).pathname
const REPO = new URL('../..', import.meta.url).pathname

type Emitter = {
	emit: (s: Awaited<ReturnType<typeof load>>) => Record<string, string>
}
const EMITTERS: Record<string, Emitter> = {
	typescript,
	go,
	python,
	dotnet,
	rust,
}

const args = process.argv.slice(2)
const check = args.includes('--check')
const only = args.filter((a) => !a.startsWith('--'))
const surface = await load()

const files: Record<string, string> = {}
for (const [name, e] of Object.entries(EMITTERS))
	if (!only.length || only.includes(name)) Object.assign(files, e.emit(surface))

// Each language's formatter, so the files are what its own check accepts.
async function format(
	files: Record<string, string>
): Promise<Record<string, string>> {
	const dir = await mkdtemp(join(tmpdir(), 'sello-codegen-'))
	try {
		const out: Record<string, string> = {}
		const byTool: Record<string, string[]> = {}
		for (const [path, text] of Object.entries(files)) {
			const tmp = join(dir, path)
			await Bun.write(tmp, text)
			const tool = path.endsWith('.ts')
				? 'prettier'
				: path.endsWith('.go')
					? 'gofmt'
					: path.endsWith('.rs')
						? 'rustfmt'
						: ''
			if (tool) (byTool[tool] ??= []).push(tmp)
		}
		const run = (cmd: string[]) => {
			const r = Bun.spawnSync(cmd, {
				cwd: REPO,
				stderr: 'pipe',
				stdout: 'pipe',
			})
			if (r.exitCode !== 0)
				throw new Error(
					`${cmd[0]} failed:\n${r.stderr.toString()}${r.stdout.toString()}`
				)
		}
		if (byTool.prettier)
			run([
				join(REPO, 'node_modules/.bin/prettier'),
				'--config',
				join(REPO, '.prettierrc'),
				'--no-plugin-search',
				'--write',
				...byTool.prettier,
			])
		if (byTool.gofmt) run(['gofmt', '-w', ...byTool.gofmt])
		if (byTool.rustfmt) run(['rustfmt', '--edition', '2021', ...byTool.rustfmt])
		for (const path of Object.keys(files))
			out[path] = await Bun.file(join(dir, path)).text()
		return out
	} finally {
		await rm(dir, { recursive: true, force: true })
	}
}

const formatted = await format(files)
const stale: string[] = []
for (const [path, text] of Object.entries(formatted)) {
	const target = join(ROOT, path)
	const file = Bun.file(target)
	const current = (await file.exists()) ? await file.text() : undefined
	if (current === text) continue
	if (check) stale.push(path)
	else {
		await Bun.$`mkdir -p ${dirname(target)}`
		await Bun.write(target, text)
		console.log('wrote', path)
	}
}
if (stale.length) {
	console.error(
		`Out of date with the contract (bun sdks/codegen/main.ts):\n  ${stale.join('\n  ')}`
	)
	process.exit(1)
}
