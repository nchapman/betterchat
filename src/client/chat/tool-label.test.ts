import { describe, expect, it } from 'vitest';
import { describeTool } from './tool-label';

describe('describeTool', () => {
  it('labels a search whose input has not streamed in yet', () => {
    // Tool input arrives incrementally, so the first renders have no
    // fields yet; the label must not show empty quotes.
    expect(describeTool('web_search', {}, true)).toBe('Searching the web');
    expect(describeTool('web_search', {}, false)).toBe('Searched the web');
  });

  it('prefers the Parallel objective while queries stream in', () => {
    expect(
      describeTool(
        'web_search',
        { objective: 'Compare noise-canceling headphones', queries: ['a'] },
        true,
      ),
    ).toBe('Searching the web for “Compare noise-canceling headphones”');
  });

  it('joins Parallel queries when there is no objective', () => {
    expect(
      describeTool(
        'web_search',
        { queries: ['dog breeds', 'puppy care'] },
        true,
      ),
    ).toBe('Searching the web for “dog breeds, puppy care”');
  });

  it('shows the Brave query', () => {
    expect(describeTool('web_search', { query: 'cats' }, false)).toBe(
      'Searched the web for “cats”',
    );
  });

  it('labels read_url and MCP tools', () => {
    expect(describeTool('read_url', { url: 'https://x.example' }, true)).toBe(
      'Reading https://x.example',
    );
    expect(describeTool('read_url', {}, true)).toBe('Reading a page');
    expect(describeTool('brave__search', {}, true)).toBe('brave · search');
    expect(describeTool('solo', {}, true)).toBe('solo');
  });
});
