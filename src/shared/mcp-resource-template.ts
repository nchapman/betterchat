import { UriTemplate } from '@modelcontextprotocol/sdk/shared/uriTemplate.js';

// Control characters are explicitly forbidden in remote identifiers.
// eslint-disable-next-line no-control-regex
const unsafe = /[\u0000-\u0020\u007f-\u009f]/u;
const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
function validUri(uri: string) {
  if (uri.length > 2048 || unsafe.test(uri) || /[{}]/u.test(uri))
    throw new Error('Invalid resource URI.');
  const parsed = new URL(uri); // Validation only: never fetched or navigated.
  if (parsed.username || parsed.password)
    throw new Error('Resource credentials are forbidden.');
}
export function resourceTemplateVariables(value: string): string[] {
  if (!value || value.length > 2048 || unsafe.test(value))
    throw new Error('Invalid resource template.');
  // Only simple RFC6570 scalar expressions are accepted. Reserved, path,
  // fragment and query operators can let values escape an advertised namespace.
  const expressions = value.match(/\{[^{}]*\}/gu) ?? [];
  if (
    value.replace(/\{[^{}]*\}/gu, '').includes('{') ||
    value.replace(/\{[^{}]*\}/gu, '').includes('}') ||
    expressions.some(
      (expression) => !/^\{[A-Za-z][A-Za-z0-9_.-]*\}$/u.test(expression),
    )
  )
    throw new Error(
      'Only simple scalar resource template variables are supported.',
    );
  const template = new UriTemplate(value);
  const names = [...new Set(template.variableNames)];
  if (
    names.length > 20 ||
    names.some((n) => !n || n.length > 128 || forbidden.has(n))
  )
    throw new Error('Invalid template variables.');
  const values = Object.fromEntries(names.map((n) => [n, 'value']));
  const uri = template.expand(values);
  validUri(uri);
  const baseline = new URL(uri);
  for (const name of names) {
    const variedUri = template.expand({ ...values, [name]: 'different' });
    validUri(variedUri);
    const varied = new URL(variedUri);
    if (baseline.protocol !== varied.protocol || baseline.host !== varied.host)
      throw new Error(
        'Resource template cannot change its scheme or authority.',
      );
  }
  return names;
}
export function expandResourceTemplate(
  value: string,
  args: Record<string, unknown>,
): string {
  const names = resourceTemplateVariables(value);
  if (
    Object.keys(args).some((n) => !names.includes(n) || forbidden.has(n)) ||
    names.some(
      (n) =>
        !Object.hasOwn(args, n) ||
        typeof args[n] !== 'string' ||
        // eslint-disable-next-line no-control-regex
        /[\u0000-\u001f\u007f-\u009f]/u.test(args[n] as string) ||
        (args[n] as string)
          .split(/[\\/]/u)
          .some((part) => part === '.' || part === '..'),
    )
  )
    throw new Error(
      'Supply exactly the declared template variables as strings.',
    );
  // Empty scalar strings are intentional: SDK RFC6570 expansion defines their representation.
  const uri = new UriTemplate(value).expand(args as Record<string, string>);
  validUri(uri);
  const baseline = new URL(
    new UriTemplate(value).expand(
      Object.fromEntries(names.map((n) => [n, 'fixedvalue'])),
    ),
  );
  const expanded = new URL(uri);
  if (
    baseline.protocol !== expanded.protocol ||
    baseline.host !== expanded.host
  )
    throw new Error('Resource template cannot change its scheme or authority.');
  return uri;
}
