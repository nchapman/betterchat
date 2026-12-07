import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
import { cn } from '../lib/utils';

const buttonVariants = cva(
  'inline-flex cursor-pointer select-none items-center justify-center gap-2 whitespace-nowrap rounded-lg text-sm font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 active:scale-[0.98]',
  {
    variants: {
      variant: {
        default:
          'bg-primary text-primary-foreground shadow-sm hover:bg-primary/90',
        secondary:
          'border border-border bg-surface text-foreground hover:bg-tint',
        ghost: 'text-muted-foreground hover:bg-tint hover:text-foreground',
        outline:
          'border border-border bg-transparent text-foreground hover:bg-tint',
        subtle: 'bg-tint/60 text-foreground hover:bg-tint',
        destructive:
          'border border-destructive/25 bg-destructive/10 text-destructive hover:bg-destructive/20',
      },
      size: {
        default: 'h-9 px-4 py-2',
        sm: 'h-8 rounded-md px-3 text-xs',
        lg: 'h-11 rounded-full px-6 text-sm font-semibold',
        // Touch targets grow to 40px where the pointer is coarse.
        icon: 'h-9 w-9 rounded-full pointer-coarse:h-10 pointer-coarse:w-10',
        'icon-sm':
          'h-8 w-8 rounded-full pointer-coarse:h-10 pointer-coarse:w-10',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

export interface ButtonProps
  extends ComponentProps<'button'>, VariantProps<typeof buttonVariants> {
  /** Render the child instead of a <button>, keeping these styles. */
  asChild?: boolean;
}

export function Button({
  className,
  variant,
  size,
  asChild = false,
  type = 'button',
  ...props
}: ButtonProps) {
  const classes = cn(buttonVariants({ variant, size, className }));
  // `type` says nothing on a non-button element, so asChild leaves it off.
  if (asChild) return <Slot className={classes} {...props} />;
  return <button type={type} className={classes} {...props} />;
}
