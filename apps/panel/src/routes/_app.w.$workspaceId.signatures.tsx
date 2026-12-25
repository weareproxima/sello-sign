import type * as React from 'react'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { FileSignatureIcon } from 'lucide-react'
import { Badge } from '#/components/ui/badge'
import { Button } from '#/components/ui/button'
import { Card } from '#/components/ui/card'
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from '#/components/ui/dialog'
import { Empty } from '#/components/empty'
import { Input } from '#/components/ui/input'
import { NativeSelect, NativeSelectOption } from '#/components/ui/native-select'
import { Skeleton } from '#/components/ui/skeleton'
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from '#/components/ui/table'
import { TableCards } from '#/components/table-cards'
import { FormError, Mono, Page, PageHeader } from '#/components/page'
import {
	api,
	errorMessage,
	type Environment,
	type SignatureEntry,
	type SignatureStatus,
} from '#/lib/api'
import { ENVIRONMENT_LABELS, formatDateTime, formatNumber } from '#/lib/format'
import { STATUS_FILTERS, failureLabel } from '#/lib/signature-status'
import { useWorkspace } from '#/lib/workspace'

type Search = {
	status?: SignatureStatus
	organization?: string
	environment?: Environment
	from?: string
	to?: string
	entry?: string
}

export const Route = createFileRoute('/_app/w/$workspaceId/signatures')({
	validateSearch: (s: Record<string, unknown>): Search => ({
		status:
			s.status === 'signed' || s.status === 'failed' ? s.status : undefined,
		organization:
			typeof s.organization === 'string' ? s.organization : undefined,
		environment:
			s.environment === 'test' || s.environment === 'prod'
				? s.environment
				: undefined,
		from: typeof s.from === 'string' ? s.from : undefined,
		to: typeof s.to === 'string' ? s.to : undefined,
		entry: typeof s.entry === 'string' ? s.entry : undefined,
	}),
	head: () => ({ meta: [{ title: 'Registro de firmas — Sello Sign' }] }),
	component: Signatures,
})

/** A date of the filter (`YYYY-MM-DD`, the person's day) as an instant. */
const startOf = (day?: string) =>
	day ? new Date(`${day}T00:00:00`).toISOString() : undefined
const endOf = (day?: string) =>
	day ? new Date(`${day}T23:59:59.999`).toISOString() : undefined

function Signatures() {
	const { workspaceId } = useWorkspace()
	const search = Route.useSearch()
	const navigate = useNavigate({ from: Route.fullPath })
	const setSearch = (patch: Partial<Search>) =>
		navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true })

	const organizations = useQuery({
		queryKey: ['organizations', workspaceId],
		queryFn: () => api.organizations(workspaceId),
	})
	const filters = {
		status: search.status,
		organization_id: search.organization,
		environment: search.environment,
		from: startOf(search.from),
		to: endOf(search.to),
	}
	const log = useInfiniteQuery({
		queryKey: ['signatures', workspaceId, filters],
		queryFn: ({ pageParam }) =>
			api.signatures(workspaceId, { ...filters, limit: 50, cursor: pageParam }),
		initialPageParam: undefined as string | undefined,
		getNextPageParam: (last) => last.next_cursor ?? undefined,
	})
	const entries = log.data?.pages.flatMap((p) => p.items) ?? []
	const filtered = !!(
		search.status ||
		search.organization ||
		search.environment ||
		search.from ||
		search.to
	)

	return (
		<Page size="wide">
			<PageHeader
				title="Registro de firmas"
				description="Cada documento firmado por el espacio y cada intento que falló, con su motivo. En las organizaciones propias, también lo de otro espacio por delegación."
			/>
			<Card>
				<div className="flex flex-wrap items-end gap-3">
					<NativeSelect
						aria-label="Organización"
						className="min-w-56"
						value={search.organization ?? ''}
						onChange={(e) =>
							setSearch({ organization: e.target.value || undefined })
						}
					>
						<NativeSelectOption value="">
							Todas las organizaciones
						</NativeSelectOption>
						{(organizations.data ?? []).map((o) => (
							<NativeSelectOption key={o.id} value={o.id}>
								{o.name}
							</NativeSelectOption>
						))}
					</NativeSelect>
					<NativeSelect
						aria-label="Resultado"
						value={search.status ?? ''}
						onChange={(e) =>
							setSearch({
								status: (e.target.value || undefined) as
									SignatureStatus | undefined,
							})
						}
					>
						<NativeSelectOption value="">
							Todos los resultados
						</NativeSelectOption>
						{STATUS_FILTERS.map(([value, label]) => (
							<NativeSelectOption key={value} value={value}>
								{label}
							</NativeSelectOption>
						))}
					</NativeSelect>
					<NativeSelect
						aria-label="Ambiente"
						value={search.environment ?? ''}
						onChange={(e) =>
							setSearch({
								environment: (e.target.value || undefined) as
									Environment | undefined,
							})
						}
					>
						<NativeSelectOption value="">
							Todos los ambientes
						</NativeSelectOption>
						<NativeSelectOption value="test">Pruebas</NativeSelectOption>
						<NativeSelectOption value="prod">Producción</NativeSelectOption>
					</NativeSelect>
					<label className="flex items-center gap-2 text-meta text-muted-foreground">
						Desde
						<Input
							type="date"
							className="w-auto"
							value={search.from ?? ''}
							onChange={(e) => setSearch({ from: e.target.value || undefined })}
						/>
					</label>
					<label className="flex items-center gap-2 text-meta text-muted-foreground">
						Hasta
						<Input
							type="date"
							className="w-auto"
							value={search.to ?? ''}
							onChange={(e) => setSearch({ to: e.target.value || undefined })}
						/>
					</label>
					{filtered ? (
						<Button
							variant="ghost"
							size="sm"
							onClick={() =>
								setSearch({
									status: undefined,
									organization: undefined,
									environment: undefined,
									from: undefined,
									to: undefined,
								})
							}
						>
							Limpiar
						</Button>
					) : null}
				</div>

				{log.isPending ? (
					<Skeleton className="h-64" />
				) : log.error ? (
					<FormError
						message={errorMessage(log.error, 'leer el registro de firmas')}
					/>
				) : entries.length === 0 ? (
					filtered ? (
						<Empty
							title="Sin resultados"
							description="Nada del registro coincide con los filtros."
						/>
					) : (
						<Empty
							icon={<FileSignatureIcon />}
							title="Sin firmas todavía"
							description="Las firmas del espacio aparecerán aquí."
						/>
					)
				) : (
					<>
						<TableCards>
							<Table>
								<TableHeader>
									<TableRow>
										<TableHead>Organización</TableHead>
										<TableHead>Tipo</TableHead>
										<TableHead>Documento</TableHead>
										<TableHead>Resultado</TableHead>
										<TableHead>Ambiente</TableHead>
										<TableHead>Origen</TableHead>
										<TableHead className="text-right">Fecha</TableHead>
									</TableRow>
								</TableHeader>
								<TableBody>
									{entries.map((entry) => (
										<TableRow
											key={entry.id}
											className="cursor-pointer hover:bg-fill"
											onClick={() => setSearch({ entry: entry.id })}
										>
											<TableCell className="font-medium">
												{/* The row's click, for the keyboard: it bubbles. */}
												<button
													type="button"
													className="text-start"
													aria-haspopup="dialog"
													aria-label={rowLabel(entry)}
												>
													{entry.organization_name ?? 'Organización borrada'}
												</button>
											</TableCell>
											<TableCell
												data-label="Tipo"
												className="font-mono text-label"
											>
												{entry.document_type || '—'}
											</TableCell>
											<TableCell
												data-label="Documento"
												className="max-w-48 truncate font-mono text-label"
											>
												{entry.document_id || '—'}
											</TableCell>
											<TableCell data-label="Resultado">
												<Outcome entry={entry} />
											</TableCell>
											<TableCell data-label="Ambiente">
												<Badge
													variant={
														entry.environment === 'prod'
															? 'default'
															: 'secondary'
													}
												>
													{ENVIRONMENT_LABELS[entry.environment]}
												</Badge>
											</TableCell>
											<TableCell data-label="Origen">
												<Origin entry={entry} workspaceId={workspaceId} />
											</TableCell>
											<TableCell
												data-label="Fecha"
												className="text-right text-meta text-muted-foreground"
											>
												{formatDateTime(entry.created_at)}
											</TableCell>
										</TableRow>
									))}
								</TableBody>
							</Table>
						</TableCards>
						<div className="flex items-center justify-between">
							<p className="text-meta text-muted-foreground">
								{entries.length === 1
									? '1 registro'
									: `${formatNumber(entries.length)} registros`}
							</p>
							{log.hasNextPage ? (
								<Button
									variant="secondary"
									size="sm"
									disabled={log.isFetchingNextPage}
									onClick={() => log.fetchNextPage()}
								>
									Cargar más
								</Button>
							) : null}
						</div>
					</>
				)}
			</Card>
			<EntryDetail
				workspaceId={workspaceId}
				id={search.entry}
				onClose={() => setSearch({ entry: undefined })}
			/>
		</Page>
	)
}

/** What the row's button is called: the name it shows, and what tells it
 * from the others to whoever doesn't see the row. */
const rowLabel = (entry: SignatureEntry) =>
	[
		`${entry.organization_name ?? 'Organización borrada'}: ver el detalle`,
		entry.document_id
			? `documento ${entry.document_id}`
			: 'sin id del documento',
		failureLabel(entry) ?? 'Firmada',
		formatDateTime(entry.created_at),
	].join(', ')

/** Signed, or why not. */
function Outcome({ entry }: { entry: SignatureEntry }) {
	const failure = failureLabel(entry)
	if (failure) return <Badge variant="destructive">{failure}</Badge>
	return <span className="text-meta text-muted-foreground">Firmada</span>
}

function Origin({
	entry,
	workspaceId,
}: {
	entry: SignatureEntry
	workspaceId: string
}) {
	if (entry.signed_by_workspace_id !== workspaceId)
		return <Badge variant="outline">Por delegación</Badge>
	if (entry.api_key_id)
		return <span className="text-meta text-muted-foreground">Clave de API</span>
	return <span className="text-meta text-muted-foreground">Panel</span>
}

function EntryDetail({
	workspaceId,
	id,
	onClose,
}: {
	workspaceId: string
	id?: string
	onClose: () => void
}) {
	const entry = useQuery({
		queryKey: ['signature', workspaceId, id],
		queryFn: () => api.signature(workspaceId, id!),
		enabled: !!id,
	})
	const failure = entry.data?.error ?? null
	const rows: [string, React.ReactNode][] = entry.data
		? [
				['Resultado', <Outcome key="r" entry={entry.data} />],
				...(failure
					? ([
							['Respuesta del API', failure.detail],
							['Código del error', <Mono key="e">{failure.type}</Mono>],
						] satisfies [string, React.ReactNode][])
					: []),
				[
					'Organización',
					entry.data.organization_name ?? 'Organización borrada',
				],
				['Ambiente', ENVIRONMENT_LABELS[entry.data.environment]],
				[
					'Tipo de documento',
					<Mono key="t">{entry.data.document_type || '—'}</Mono>,
				],
				[
					'Id del documento',
					<Mono key="d">{entry.data.document_id || '—'}</Mono>,
				],
				[
					'Origen',
					entry.data.signed_by_workspace_id !== workspaceId
						? 'Otro espacio, por delegación'
						: entry.data.api_key_id
							? 'Clave de API'
							: 'Panel',
				],
				['Clave de API', <Mono key="k">{entry.data.api_key_id ?? '—'}</Mono>],
				[
					failure ? 'Espacio que lo intentó' : 'Espacio que firmó',
					<Mono key="w">{entry.data.signed_by_workspace_id}</Mono>,
				],
				...(failure
					? []
					: ([
							['Duración', `${formatNumber(entry.data.duration_ms)} ms`],
						] satisfies [string, React.ReactNode][])),
				['Fecha', formatDateTime(entry.data.created_at)],
				['Id del registro', <Mono key="i">{entry.data.id}</Mono>],
			]
		: []
	return (
		<Dialog open={!!id} onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-h-[calc(100dvh-(--spacing(8))-env(safe-area-inset-top)-env(safe-area-inset-bottom))] overflow-y-auto sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>Detalle del registro</DialogTitle>
					<DialogDescription>
						Lo que el registro guarda de la operación. El documento no se
						guarda, y lo que no se firmó no cuenta en el uso.
					</DialogDescription>
				</DialogHeader>
				{entry.isPending ? (
					<Skeleton className="h-48" />
				) : entry.error ? (
					<FormError message={errorMessage(entry.error, 'leer el registro')} />
				) : (
					<dl className="divide-y divide-line">
						{rows.map(([label, value]) => (
							<div
								key={label}
								className="grid grid-cols-[10rem_1fr] gap-3 py-2 text-ui"
							>
								<dt className="text-muted-foreground">{label}</dt>
								<dd className="min-w-0 wrap-anywhere">{value}</dd>
							</div>
						))}
					</dl>
				)}
			</DialogContent>
		</Dialog>
	)
}
