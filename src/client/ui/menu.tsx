import * as DropdownMenuPrimitive from '@radix-ui/react-dropdown-menu';
import { useEffect, useRef, type ComponentPropsWithoutRef } from 'react';
import { cn } from '../lib/utils';

/**
 * Non-modal: a modal menu locks scroll and focus, and that lock outlives the
 * menu when an item opens a confirm dialog, leaving the dialog unfocusable.
 * Escape and outside-click still close a non-modal menu.
 */
export function Menu(
  props: ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Root>,
) {
  return <DropdownMenuPrimitive.Root modal={false} {...props} />;
}

export const MenuTrigger = DropdownMenuPrimitive.Trigger;

/**
 * A menu of actions. Radix owns the keyboard model — arrows, typeahead,
 * Escape, and focus restoration — so callers only supply the items.
 */
export function MenuContent({
  className,
  align = 'end',
  sideOffset = 10,
  ...props
}: ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Content>) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // A non-modal menu does not take focus on open, so keyboard users would
    // have nothing to arrow through. Start on the first item.
    ref.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, []);
  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.Content
        ref={ref}
        align={align}
        sideOffset={sideOffset}
        className={cn(
          'z-50 w-56 rounded-2xl border border-border bg-surface/95 p-1 text-popover-foreground shadow-pop backdrop-blur-2xl outline-none',
          className,
        )}
        {...props}
      />
    </DropdownMenuPrimitive.Portal>
  );
}

/**
 * One action. Pass `asChild` with an anchor to link out; the menu-item
 * presentation holds either way.
 */
export function MenuItem({
  className,
  variant = 'default',
  ...props
}: ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Item> & {
  variant?: 'default' | 'danger';
}) {
  return (
    <DropdownMenuPrimitive.Item
      className={cn('menu-item', variant === 'danger' && 'danger', className)}
      {...props}
    />
  );
}

/** A non-interactive heading grouping the items below it. */
export function MenuLabel({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Label>) {
  return (
    <DropdownMenuPrimitive.Label
      className={cn('menu-label', className)}
      {...props}
    />
  );
}
