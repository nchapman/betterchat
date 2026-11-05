/** Reads a form's fields as strings. */
export function formValues(form: HTMLFormElement) {
  return Object.fromEntries(
    [...new FormData(form)].map(([key, value]) => [
      key,
      typeof value === 'string' ? value : '',
    ]),
  );
}
