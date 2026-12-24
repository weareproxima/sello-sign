import { useState } from 'react'
import {
	ChevronDownIcon,
	MonitorIcon,
	MoonIcon,
	SunIcon,
	type LucideIcon,
} from 'lucide-react'
import {
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuShortcut,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
} from '#/components/ui/dropdown-menu'
import { ignoreSecondPress } from '#/lib/second-press'
import { isTheme, THEME } from '#/lib/shortcuts'
import { toggledTheme, type Theme } from '#/lib/theme'

const MODES: Record<Theme, { name: string; Icon: LucideIcon }> = {
	light: { name: 'Claro', Icon: SunIcon },
	dark: { name: 'Oscuro', Icon: MoonIcon },
	system: { name: 'Según el sistema', Icon: MonitorIcon },
}

/**
 * The options, with the key beside the mode it would choose. Read as the panel
 * opens: the system's mode can change on its own.
 */
function Modes({ theme }: { theme: Theme }) {
	const toggled = toggledTheme(theme)
	return (Object.keys(MODES) as Array<Theme>).map((value) => {
		const { name, Icon } = MODES[value]
		return (
			<DropdownMenuRadioItem key={value} value={value}>
				<Icon aria-hidden="true" />
				{name}
				{value === toggled && (
					<DropdownMenuShortcut
						aria-hidden="true"
						className="pl-4 pointer-coarse:hidden"
					>
						{THEME.text}
					</DropdownMenuShortcut>
				)}
			</DropdownMenuRadioItem>
		)
	})
}

/**
 * The panel takes the focus as it opens. Base UI leaves it on the row when the
 * pointer opened it, and there the arrows are the menu's.
 */
function takeFocus(panel: HTMLDivElement | null) {
	panel?.focus({ preventScroll: true })
}

/**
 * The color mode, as a row of the account's menu: a select, the same one as in
 * the rest of Sello. The row says what is chosen and opens the options right
 * under it, as wide as the menu; choosing one closes them and leaves the menu
 * open, where the change is seen.
 *
 * It is `ThemeMenuItem` of Sello's design system, made with the pieces this
 * panel has: the registry's (`@sello/menu-select`) asks for the design tokens
 * of a later version than the ones in `src/styles/sello/`.
 */
export function ThemeMenuItem({
	theme,
	choose,
}: {
	theme: Theme
	choose: (theme: Theme) => void
}) {
	const [open, setOpen] = useState(false)
	const { name, Icon } = MODES[theme]
	function pick(next: Theme) {
		setOpen(false)
		choose(next)
	}
	return (
		<DropdownMenuSub open={open} onOpenChange={setOpen}>
			<DropdownMenuSubTrigger
				openOnHover={false}
				aria-keyshortcuts={THEME.aria}
				// Its own arrow points to the side, and this panel opens below.
				className="[&>svg]:hidden"
			>
				<span className="shrink-0">Tema</span>
				<span className="ml-auto flex min-w-0 items-center gap-1.5 text-muted-foreground">
					<Icon aria-hidden="true" />
					<span className="truncate">{name}</span>
					<ChevronDownIcon className="size-3" aria-hidden="true" />
				</span>
			</DropdownMenuSubTrigger>
			<DropdownMenuSubContent
				ref={takeFocus}
				side="bottom"
				alignOffset={0}
				className="w-(--anchor-width)"
				onKeyDown={(event) => {
					// A menu looks for the option that starts with the letter, and
					// the page's own listener wouldn't hear this one.
					if (!isTheme(event.nativeEvent)) return
					event.preventDefault()
					event.preventBaseUIHandler()
					pick(toggledTheme(theme))
				}}
			>
				<DropdownMenuRadioGroup
					aria-label="Tema"
					value={theme}
					onValueChange={(value, { event }) => {
						// Under the panel is «Cerrar sesión»: not on a double click.
						ignoreSecondPress(event)
						pick(value as Theme)
					}}
				>
					<Modes theme={theme} />
				</DropdownMenuRadioGroup>
			</DropdownMenuSubContent>
		</DropdownMenuSub>
	)
}
