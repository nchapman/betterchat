/** Human labels for built-in tools; MCP tools are named `server__tool`. */
export function describeTool(
  toolName: string,
  args: Record<string, unknown>,
  running: boolean,
): string {
  if (toolName === 'web_search') {
    // Tool input streams in, so use whichever descriptive field has
    // arrived: Parallel's objective, its query batch, or Brave's query.
    const objective = typeof args.objective === 'string' ? args.objective : '';
    const queries = Array.isArray(args.queries) ? args.queries.join(', ') : '';
    const query = typeof args.query === 'string' ? args.query : '';
    const label = objective || queries || query;
    return label
      ? `${running ? 'Searching' : 'Searched'} the web for “${label}”`
      : `${running ? 'Searching' : 'Searched'} the web`;
  }
  if (toolName === 'read_url')
    return `${running ? 'Reading' : 'Read'} ${String(args.url ?? 'a page')}`;
  const [server, ...rest] = toolName.split('__');
  return rest.length ? `${server} · ${rest.join('__')}` : toolName;
}
