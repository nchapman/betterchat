import { useId, useState } from 'react';
import { parseDiagram, type Diagram } from './diagrams';
import { layoutDiagram, rowHeight } from './diagram-layout';

export function DiagramSvg({ diagram }: { diagram: Diagram }) {
  const uid = useId();
  const marker = `${uid}-arrow`;
  const title = diagram.kind === 'flow' ? 'Flowchart' : 'Sequence diagram';
  const sequence = diagram.kind === 'sequence';
  const { width, height, nodes, edges } = layoutDiagram(diagram);
  return (
    <div className="diagram-preview" tabIndex={0}>
      <svg
        role="img"
        aria-labelledby={`${uid}-title`}
        aria-describedby={`${uid}-desc`}
        viewBox={`0 0 ${width} ${height}`}
        width={width}
        height={height}
      >
        <title id={`${uid}-title`}>{title}</title>
        <desc id={`${uid}-desc`}>
          Restricted diagram preview. Full source and connections remain
          available below.
        </desc>
        <defs>
          <marker
            id={marker}
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" />
          </marker>
        </defs>
        {nodes.map((n) => (
          <g key={n.id}>
            {sequence && (
              <path
                className="diagram-lifeline"
                d={`M ${n.x} ${n.y + n.height / 2} V ${height - 20}`}
              />
            )}
            <rect
              x={n.x - n.width / 2}
              y={n.y - n.height / 2}
              width={n.width}
              height={n.height}
              rx="5"
            />
            <text
              x={n.x}
              y={n.y - (n.rows.length * rowHeight) / 2 + 12}
              textAnchor="middle"
            >
              {n.rows.map((line, i) => (
                <tspan key={i} x={n.x} dy={i ? rowHeight : 0}>
                  {line}
                </tspan>
              ))}
            </text>
          </g>
        ))}
        {edges.map((e, i) => (
          <g key={i}>
            <path
              d={e.d}
              className={e.reply ? 'diagram-reply' : undefined}
              markerEnd={`url(#${marker})`}
            />
            <text x={e.x} y={e.top + 12} textAnchor="start">
              {e.rows.map((line, j) => (
                <tspan key={j} x={e.x} dy={j ? rowHeight : 0}>
                  {line}
                </tspan>
              ))}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}
export function DiagramPreview({ source }: { source: string }) {
  const [result, setResult] = useState<{
    source: string;
    diagram?: Diagram;
    error?: string;
  } | null>(null);
  const current = result?.source === source ? result : null;
  return (
    <>
      <button
        type="button"
        className="text-button"
        onClick={() => {
          if (current) {
            setResult(null);
            return;
          }
          try {
            setResult({ source, diagram: parseDiagram(source) });
          } catch (error) {
            setResult({
              source,
              error:
                error instanceof Error ? error.message : 'Invalid diagram.',
            });
          }
        }}
      >
        {current ? 'Hide diagram' : 'Render diagram'}
      </button>
      {current?.error && (
        <p role="alert">Diagram unavailable: {current.error}</p>
      )}
      {current?.diagram && (
        <>
          <p>
            {current.diagram.kind === 'flow' ? 'Flowchart' : 'Sequence diagram'}{' '}
            — {current.diagram.nodes.length} nodes,{' '}
            {current.diagram.edges.length} connections. Plain-text source below.
          </p>
          <DiagramSvg diagram={current.diagram} />
        </>
      )}
    </>
  );
}
