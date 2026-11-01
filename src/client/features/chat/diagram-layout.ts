import type { Diagram } from './diagrams';

export const rowHeight = 16;
// Conservative at the preview's 12px font, including wide ASCII glyphs.
const labelWidth = 240;
const boxWidth = labelWidth + 24;
const margin = 24;

export function wrapDiagramLabel(text: string) {
  const rows: string[] = [];
  let row = '';
  let columns = 0;
  for (const character of text) {
    const size = character.codePointAt(0)! <= 127 ? 1 : 2;
    if (columns + size > 20) {
      rows.push(row);
      row = '';
      columns = 0;
    }
    row += character;
    columns += size;
  }
  if (row) rows.push(row);
  return rows;
}

/** Linear in nodes, edges and label code points; no DOM measurement needed. */
export function layoutDiagram(diagram: Diagram) {
  const sequence = diagram.kind === 'sequence';
  const horizontal = sequence || diagram.direction === 'LR';
  const labels = diagram.nodes.map((n) => wrapDiagramLabel(n.label));
  const boxHeight = Math.max(
    90,
    ...labels.map((rows) => rows.length * rowHeight + 24),
  );
  const nodes = diagram.nodes.map((n, i) => ({
    id: n.id,
    rows: labels[i]!,
    x: margin + boxWidth / 2 + (horizontal ? i * (boxWidth + 40) : 0),
    y: margin + boxHeight / 2 + (horizontal ? 0 : i * (boxHeight + 60)),
    width: boxWidth,
    height: boxHeight,
  }));
  const positions = new Map(nodes.map((n) => [n.id, n]));
  let width = Math.max(...nodes.map((n) => n.x + boxWidth / 2)) + margin;
  let height = Math.max(...nodes.map((n) => n.y + boxHeight / 2)) + margin;
  let cursor = margin + boxHeight + 24;
  const edges = diagram.edges.map((e, i) => {
    const a = positions.get(e.from)!;
    const b = positions.get(e.to)!;
    const rows = wrapDiagramLabel(e.label);
    const textHeight = rows.length * rowHeight;
    const self = e.from === e.to;
    let x: number;
    let top: number;
    let arrowY: number;
    let d: string;
    if (sequence) {
      x = self ? a.x + 24 : (a.x + b.x) / 2 - labelWidth / 2;
      top = cursor;
      arrowY = top + textHeight + 12;
      d = self
        ? `M ${a.x} ${arrowY} h 65 v 45 h -65`
        : `M ${a.x} ${arrowY} H ${b.x}`;
      cursor = arrowY + (self ? 45 : 0) + 28;
      height = Math.max(height, cursor);
    } else if (horizontal) {
      x = (a.x + b.x) / 2 - labelWidth / 2;
      top = cursor;
      arrowY = top + textHeight + 12;
      const bottom = margin + boxHeight;
      d = `M ${a.x - 20} ${bottom} V ${arrowY} H ${b.x + 20} V ${bottom}`;
      cursor = arrowY + 28;
      height = Math.max(height, cursor);
    } else {
      const lane = margin + boxWidth + 40 + i * (labelWidth + 40);
      x = lane + 8;
      top = Math.max(margin, (a.y + b.y) / 2 - textHeight / 2);
      arrowY = b.y + 15;
      d = `M ${margin + boxWidth} ${a.y - 15} H ${lane} V ${arrowY} H ${margin + boxWidth}`;
      height = Math.max(height, top + textHeight + margin);
    }
    width = Math.max(width, x + labelWidth + margin);
    return {
      rows,
      x,
      top,
      width: labelWidth,
      height: textHeight,
      arrowY,
      d,
      reply: e.reply,
    };
  });
  return { width, height, nodes, edges };
}
