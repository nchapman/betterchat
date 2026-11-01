/** Deliberately restricted Mermaid subset, not Mermaid JS.
 * One statement per line; blank lines and one trailing semicolon allowed.
 * flowchart TD/TB/LR: ID, ID[Label], ID["Label"], or NODE -->|label| NODE.
 * sequenceDiagram: participant ID [as Label], ID->>ID: message, ID-->>ID: reply.
 * IDs are ASCII [A-Za-z_][A-Za-z0-9_]*. No directives, comments, nesting,
 * escapes, markup, or HTML line breaks. Labels are plain Unicode text.
 * Limits: 8000 UTF-16 units, 120 physical lines, 24 nodes, 48 edges,
 * 100 Unicode code points per label. Duplicate labels must agree.
 */
export interface Diagram {
  kind: 'flow' | 'sequence';
  direction: 'TD' | 'TB' | 'LR';
  nodes: { id: string; label: string }[];
  edges: { from: string; to: string; label: string; reply: boolean }[];
}
const id = '[A-Za-z_][A-Za-z0-9_]*';
const node = `(${id})(?:\\[(?:"([^"\\[\\]]+)"|([^"\\[\\]]+))\\])?`;
export function parseDiagram(source: string): Diagram {
  const fail = (message: string): never => {
    throw new Error(message);
  };
  if (source.length > 8000) fail('Input exceeds 8000 characters.');
  const lines = source.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  if (lines.length > 120) fail('Input exceeds 120 lines.');
  const statements = lines
    .map((s) => s.trim().replace(/;$/, '').trim())
    .filter(Boolean);
  const header = statements.shift();
  const flow = /^flowchart (TD|TB|LR)$/.exec(header ?? '');
  if (!flow && header !== 'sequenceDiagram')
    fail('Expected flowchart TD/TB/LR or sequenceDiagram.');
  const result: Diagram = {
    kind: flow ? 'flow' : 'sequence',
    direction: (flow?.[1] ?? 'TD') as Diagram['direction'],
    nodes: [],
    edges: [],
  };
  const nodes = new Map<
    string,
    { id: string; label: string; explicit: boolean }
  >();
  function label(value: string) {
    value = value.trim();
    if (!value || [...value].length > 100)
      fail('Labels must contain 1–100 characters.');
    if (
      /[<>\\]/.test(value) ||
      [...value].some((character) => character.charCodeAt(0) < 32)
    )
      fail(
        'Markup, escapes, and control characters are unsupported in labels.',
      );
    return value;
  }
  function add(key: string, text?: string) {
    const value = text === undefined ? key : label(text);
    const old = nodes.get(key);
    if (old) {
      if (text !== undefined && old.explicit && old.label !== value)
        fail(`Conflicting labels for ${key}.`);
      if (text !== undefined) {
        old.label = value;
        old.explicit = true;
      }
    } else {
      if (nodes.size === 24) fail('Diagram exceeds 24 nodes/participants.');
      nodes.set(key, { id: key, label: value, explicit: text !== undefined });
    }
  }
  for (const statement of statements) {
    if (result.kind === 'flow') {
      const match = new RegExp(
        `^${node}(?:\\s*-->\\s*(?:\\|([^|]+)\\|\\s*)?${node})?$`,
      ).exec(statement);
      if (!match)
        fail(`Unsupported or incomplete flowchart statement: ${statement}`);
      const m = match!;
      add(m[1]!, m[2] ?? m[3]);
      if (m[5]) {
        add(m[5], m[6] ?? m[7]);
        result.edges.push({
          from: m[1]!,
          to: m[5],
          label: m[4] ? label(m[4]) : '',
          reply: false,
        });
      }
    } else {
      const participant = new RegExp(`^participant (${id})(?: as (.+))?$`).exec(
        statement,
      );
      const message = new RegExp(
        `^(${id})\\s*(-->>|->>)\\s*(${id}):\\s*(.+)$`,
      ).exec(statement);
      if (participant) add(participant[1]!, participant[2]);
      else if (message) {
        add(message[1]!);
        add(message[3]!);
        result.edges.push({
          from: message[1]!,
          to: message[3]!,
          label: label(message[4]!),
          reply: message[2] === '-->>',
        });
      } else fail(`Unsupported or incomplete sequence statement: ${statement}`);
    }
    if (result.edges.length > 48) fail('Diagram exceeds 48 edges/events.');
  }
  if (!nodes.size) fail('Add at least one node or participant.');
  result.nodes = [...nodes.values()].map(({ id, label }) => ({ id, label }));
  return result;
}
