import {
  createContext,
  useContext,
  useLayoutEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { UiIcon } from './ui-icon';
import './options-menu.css';

const LauncherContext = createContext<{
  close: () => void;
  restore: () => void;
} | null>(null);

/** Ordinary buttons and native form controls, intentionally not an ARIA menu. */
export function OptionsMenu({
  label,
  children,
  icon = 'more',
  text,
  className = '',
}: {
  label: string;
  children: ReactNode;
  icon?: ComponentProps<typeof UiIcon>['name'];
  text?: ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const restore = () => trigger.current?.focus();
  const close = () => {
    setOpen(false);
    restore();
  };
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const anchor = trigger.current?.getBoundingClientRect();
      const box = panel.current?.getBoundingClientRect();
      if (!anchor || !box) return;
      setPosition({
        left: Math.max(
          8,
          Math.min(anchor.right - box.width, window.innerWidth - box.width - 8),
        ),
        top: Math.max(
          8,
          Math.min(anchor.bottom + 6, window.innerHeight - box.height - 8),
        ),
      });
    };
    place();
    const observer = new ResizeObserver(place);
    if (panel.current) observer.observe(panel.current);
    panel.current
      ?.querySelector<HTMLElement>(
        'button:not(:disabled), input, select, summary',
      )
      ?.focus();
    const dismiss = (event: PointerEvent) => {
      if (
        !panel.current?.contains(event.target as Node) &&
        !trigger.current?.contains(event.target as Node)
      )
        setOpen(false);
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) {
        event.preventDefault();
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', keyboard);
    window.addEventListener('resize', place);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', keyboard);
      window.removeEventListener('resize', place);
      observer.disconnect();
    };
  }, [open]);
  return (
    <LauncherContext.Provider value={{ close, restore }}>
      <button
        ref={trigger}
        type="button"
        className={`options-trigger ${className}`}
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <UiIcon name={icon} size={19} />
        {text}
      </button>
      {createPortal(
        <div
          ref={panel}
          id={id}
          className="options-panel"
          role="group"
          aria-label={label}
          hidden={!open}
          style={position}
          onBlur={(event) => {
            if (
              event.relatedTarget &&
              !event.currentTarget.contains(event.relatedTarget) &&
              event.relatedTarget !== trigger.current
            )
              setOpen(false);
          }}
        >
          {children}
        </div>,
        document.body,
      )}
    </LauncherContext.Provider>
  );
}

/** Close/focus the visible launcher before opening a destination, without DOM clicks. */
export function LauncherButton({
  onClick,
  ...props
}: ComponentProps<'button'>) {
  const launcher = useContext(LauncherContext);
  return (
    <button
      {...props}
      onClick={(event) => {
        launcher?.close();
        onClick?.(event);
      }}
    />
  );
}

/** Dialog state stays owned by its feature and mounted independently of a closed launcher. */
export function LauncherDialog({
  onClose,
  onBeforeToggle,
  restoreFocus = true,
  ...props
}: ComponentProps<'dialog'> & { restoreFocus?: boolean }) {
  const launcher = useContext(LauncherContext);
  const opener = useRef<HTMLElement | null>(null);
  return createPortal(
    <dialog
      {...props}
      onBeforeToggle={(event) => {
        if (event.newState === 'open')
          opener.current = document.activeElement as HTMLElement;
        onBeforeToggle?.(event);
      }}
      onClose={(event) => {
        onClose?.(event);
        if (!restoreFocus || document.querySelector('dialog[open]')) return;
        // Native close events are queued. Keep focus if it has already moved
        // to another visible control instead of pulling it back to the opener.
        const active = document.activeElement;
        if (
          active &&
          active !== document.body &&
          !event.currentTarget.contains(active) &&
          active.getClientRects().length &&
          !active.closest('[inert]')
        )
          return;
        if (
          opener.current?.isConnected &&
          opener.current.getClientRects().length &&
          !opener.current.closest('[inert]')
        )
          opener.current.focus();
        else launcher?.restore();
      }}
    />,
    document.body,
  );
}

export function OptionsGroup({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <section className="options-group" aria-label={label}>
      <h3>{label}</h3>
      {children}
    </section>
  );
}
