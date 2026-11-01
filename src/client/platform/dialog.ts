/** Preserve focus already restored by the browser or moved by the user. */
export function restoreDialogFocus(
  dialog: HTMLDialogElement | null,
  trigger: HTMLButtonElement | null,
) {
  if (!dialog || !trigger) return;
  const active = dialog.ownerDocument.activeElement;
  if (
    !active ||
    active === dialog.ownerDocument.body ||
    dialog.contains(active)
  )
    trigger.focus();
}
