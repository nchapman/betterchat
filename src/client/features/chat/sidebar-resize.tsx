import { useRef } from 'react';
import {
  boundSidebarWidth,
  keyboardSidebarWidth,
  SIDEBAR_DEFAULT,
  SIDEBAR_MIN,
  SIDEBAR_MAX,
} from './sidebar-width';

export function SidebarResize({
  width,
  onChange,
  onCommit,
  onDragging,
}: {
  width: number;
  onChange: (width: number) => void;
  onCommit: (width: number) => void;
  onDragging: (dragging: boolean) => void;
}) {
  const drag = useRef<{
    id: number;
    x: number;
    width: number;
    current: number;
  } | null>(null);
  function finish() {
    if (drag.current) onCommit(drag.current.current);
    drag.current = null;
    onDragging(false);
  }
  return (
    <hr
      className="sidebar-resize"
      tabIndex={0}
      aria-label="Resize chat sidebar"
      aria-orientation="vertical"
      aria-controls="chat-sidebar"
      aria-valuemin={SIDEBAR_MIN}
      aria-valuemax={SIDEBAR_MAX}
      aria-valuenow={width}
      aria-valuetext={`${width} pixels`}
      title="Resize sidebar: Left/Right arrows, Home/End. Enter or double-click to reset."
      onKeyDown={(event) => {
        const next = keyboardSidebarWidth(width, event.key);
        if (next !== undefined) {
          event.preventDefault();
          onCommit(next);
        }
      }}
      onDoubleClick={() => onCommit(SIDEBAR_DEFAULT)}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary || drag.current) return;
        event.preventDefault();
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          id: event.pointerId,
          x: event.clientX,
          width,
          current: width,
        };
        onDragging(true);
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (start?.id === event.pointerId) {
          const next = boundSidebarWidth(start.width + event.clientX - start.x);
          if (next !== start.current) {
            start.current = next;
            onChange(next);
          }
        }
      }}
      onPointerUp={(event) => {
        if (drag.current?.id !== event.pointerId) return;
        finish();
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      }}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
    />
  );
}
