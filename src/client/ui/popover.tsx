import * as PopoverPrimitive from '@radix-ui/react-popover';
import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import { cn } from '../lib/utils';

export const Popover = PopoverPrimitive.Root;
export const PopoverTrigger = PopoverPrimitive.Trigger;
export const PopoverClose = PopoverPrimitive.Close;

export function PopoverContent({
  className,
  align = 'end',
  sideOffset = 10,
  onCloseAutoFocus,
  ...props
}: ComponentPropsWithoutRef<typeof PopoverPrimitive.Content>) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        align={align}
        sideOffset={sideOffset}
        onCloseAutoFocus={(event) => {
          // The caller knows best whether it is taking focus; let it decide
          // first so it can opt out of the trigger-returning default.
          onCloseAutoFocus?.(event);
          if (event.defaultPrevented) return;
          // A dialog or form field outside the menu owns focus now (confirm
          // dialog, rename input); otherwise return focus to the trigger.
          // The menu's own content also carries role="dialog", so exclude it.
          const active = document.activeElement;
          const scope = event.currentTarget as HTMLElement | null;
          const outside =
            active instanceof HTMLElement && !!scope && !scope.contains(active);
          const handedOff =
            outside &&
            (active.closest('[role="dialog"]') !== null ||
              active.matches('input, textarea, select'));
          if (handedOff) event.preventDefault();
        }}
        className={cn(
          'z-50 w-80 rounded-2xl border border-border bg-surface/95 p-2 text-popover-foreground shadow-[var(--shadow)] backdrop-blur-2xl outline-none',
          className,
        )}
        {...props}
      />
    </PopoverPrimitive.Portal>
  );
}

/** A simple menu of actions inside a Popover (BetterChat-specific). */
export function MenuItem({
  onSelect,
  danger,
  children,
}: {
  onSelect: () => void;
  danger?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      className={`menu-item${danger ? ' danger' : ''}`}
      onClick={onSelect}
    >
      {children}
    </button>
  );
}
