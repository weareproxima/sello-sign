/*
 * Sello UI · @sello/second-press · https://sello.tax/r/registry.json
 * Copyright (c) 2026 Proxima AI LLC. MIT License: https://sello.tax/r/LICENSE.txt
 * Derived from shadcn/ui (https://ui.shadcn.com), Copyright (c) 2023
 * shadcn, MIT License.
 *
 * Generated from Sello's design system. Don't edit it here: update it with
 * `bunx shadcn@latest add @sello/second-press --overwrite`.
 */

/** How long the second press of a double click may take, in milliseconds. */
const DOUBLE_CLICK = 500

/** How far from the first it may fall, in pixels: half a row. */
const SAME_PLACE = 18

/**
 * As a panel closes, what it covered is under the pointer again, and the
 * second press of a double click would choose it, or give it the focus:
 * signing out, in the account's menu; a link, on a page. For as long as a
 * double click lasts, a press where `first` was does nothing, and one anywhere
 * else does what it always does.
 *
 * Its `detail` doesn't tell it apart: to Safari on a phone, every tap is a
 * first press.
 */
export function ignoreSecondPress(first: Event) {
	// The click the keyboard makes counts no press, and no other follows it.
	if (!(first instanceof MouseEvent) || first.detail === 0) return
	const ignore = (event: MouseEvent) => {
		const [x, y] = [
			event.clientX - first.clientX,
			event.clientY - first.clientY,
		]
		if (event.detail === 0 || Math.hypot(x, y) > SAME_PLACE) return
		event.stopPropagation()
		event.preventDefault()
	}
	const presses = ['mousedown', 'click'] as const
	for (const press of presses) document.addEventListener(press, ignore, true)
	setTimeout(() => {
		for (const press of presses)
			document.removeEventListener(press, ignore, true)
	}, DOUBLE_CLICK)
}
