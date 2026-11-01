import { expect, it } from 'vitest';
import {
  expandResourceTemplate,
  resourceTemplateVariables,
} from './mcp-resource-template';

it('uses SDK scalar escaping while rejecting malformed and reserved-operator templates', () => {
  const template = 'notes://projects/{project}/budget';
  expect(resourceTemplateVariables(template)).toEqual(['project']);
  expect(expandResourceTemplate(template, { project: 'a/b ?#é' })).toBe(
    `notes://projects/${encodeURIComponent('a/b ?#é')}/budget`,
  );
  for (const unsafe of [
    'https://{+host}/resource',
    'https://example.com/{/path}',
    'https://example.com/{?query}',
    'https://example.com/{#fragment}',
    'https://example.com/{value*}',
    'https://example.com/{value:3}',
    'https://example.com/{nested',
  ])
    expect(() => resourceTemplateVariables(unsafe), unsafe).toThrow();
});

it('requires exactly the declared scalar arguments with bounded URI-safe values', () => {
  const template = 'notes://projects/{project}/budget';
  for (const invalid of [
    {},
    { project: 2 },
    { project: 'iris', extra: 'surprise' },
    { project: '../other' },
    { project: '.' },
    { project: '..' },
    { project: 'a\nb' },
  ])
    expect(() => expandResourceTemplate(template, invalid)).toThrow();
  expect(() =>
    expandResourceTemplate(template, { project: 'x'.repeat(3000) }),
  ).toThrow();
});

it('rejects credentials and dynamic scheme or authority changes', () => {
  for (const template of ['https://{host}/path', '{scheme}://example.com/path'])
    expect(() =>
      expandResourceTemplate(
        template,
        template.includes('{host}') ? { host: 'evil.com' } : { scheme: 'http' },
      ),
    ).toThrow();
  expect(() =>
    resourceTemplateVariables('https://user:password@example.com/{value}'),
  ).toThrow();
  expect(
    expandResourceTemplate('urn:example:{value}', { value: 'a/b ?#é' }),
  ).toBe('urn:example:a%2Fb%20%3F%23%C3%A9');
});

it('omits templates with any scheme or authority variable during discovery', () => {
  for (const template of [
    'https://{host}/path',
    'notes://{tenant}.example.com/{path}',
    '{scheme}://example.com/path',
    'https://example.com:{port}/path',
    'https://{first}.{second}/path',
  ])
    expect(() => resourceTemplateVariables(template), template).toThrow();
  expect(resourceTemplateVariables('urn:example:{value}')).toEqual(['value']);
});
