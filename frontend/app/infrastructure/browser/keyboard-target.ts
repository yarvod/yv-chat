const TYPES_WITHOUT_KEYBOARD = new Set([
  'button', 'checkbox', 'color', 'file', 'hidden', 'radio', 'range', 'reset', 'submit',
  // Phones open a system picker for these. Hiding the tab bar for a keyboard that never comes
  // moves the page under the finger, and the tap that should open the picker is lost.
  'date', 'datetime-local', 'month', 'time', 'week',
])

/** Whether focusing the element brings up the on-screen keyboard. */
export function opensKeyboard(target: EventTarget | null): boolean {
  if (target instanceof HTMLTextAreaElement) return true
  if (target instanceof HTMLElement && target.isContentEditable) return true
  return target instanceof HTMLInputElement && !TYPES_WITHOUT_KEYBOARD.has(target.type)
}
