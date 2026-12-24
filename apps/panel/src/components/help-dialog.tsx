import { ExternalLinkIcon, MailIcon } from 'lucide-react'
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '#/components/ui/dialog'
import { CopyButton } from '#/components/copy-button'
import { buttonVariants } from '#/lib/button-variants'
import { ISSUES_URL, SUPPORT_EMAIL, supportMailto } from '#/lib/help'

/**
 * «Ayuda»: how to ask a person. In the cloud, Sello, by e-mail; in a
 * self-hosted install, who runs it and the project's issues: Sello doesn't
 * see it.
 *
 * TODO(ayuda): an assistant that floats over the page, with Sello AI's
 * engine, the same in Sello's three products (`../sello/DESIGN.md`,
 * «Documentación y Ayuda»), which hands the conversation to a person when it
 * doesn't solve the problem. This is that person, until there is one.
 */
export function HelpDialog({
	open,
	onOpenChange,
	cloud,
	space,
}: {
	open: boolean
	onOpenChange: (open: boolean) => void
	cloud: boolean
	/** The space on view, `null` while it isn't known. */
	space: { id: string; name: string } | null
}) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Ayuda</DialogTitle>
					<DialogDescription>
						{cloud
							? 'Escríbanos qué necesita y le respondemos por correo.'
							: 'Quien administra esta instalación es la primera persona a quien preguntar. Si el problema es de Sello Sign, cuéntelo en las incidencias del proyecto.'}
					</DialogDescription>
				</DialogHeader>
				{cloud ? (
					<div className="flex min-h-control-lg items-center gap-3 rounded-panel bg-fill py-2 pr-2 pl-4">
						<span className="min-w-0 flex-1 truncate">{SUPPORT_EMAIL}</span>
						<CopyButton
							value={SUPPORT_EMAIL}
							size="icon-sm"
							label="Copiar el correo"
						/>
					</div>
				) : null}
				<p className="text-meta text-muted-foreground">
					{cloud
						? 'No envíe por correo certificados, contraseñas ni claves de API.'
						: 'Las incidencias son públicas: no incluya certificados, contraseñas, claves de API ni datos de sus clientes.'}
				</p>
				<DialogFooter>
					{cloud ? (
						<a href={supportMailto(space)} className={buttonVariants()}>
							<MailIcon />
							Escribir un correo
						</a>
					) : (
						<a
							href={ISSUES_URL}
							target="_blank"
							rel="noreferrer"
							className={buttonVariants()}
						>
							<ExternalLinkIcon />
							Abrir las incidencias
						</a>
					)}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	)
}
