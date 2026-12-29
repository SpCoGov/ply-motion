// Adapted from shadcn/ui (MIT). See THIRD_PARTY.md.
import * as React from 'react';
import { Slot, Slottable } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import type { MaterialIconName } from '../../lib/material-icons.ts';
import { MaterialIcon } from './material-icon';
import { cn } from './utils';

const variants = cva('', {
  variants: {
    // Timeline handles, media and other graphical controls supply their own geometry.
    variant: { default: 'ui-button', accent: 'ui-button ui-accent', ghost: 'ui-button ui-ghost', plain: '' },
    size: { sm: 'ui-sm' },
  },
  defaultVariants: { variant: 'default' },
});

type ButtonProps = React.ComponentProps<'button'> & VariantProps<typeof variants> & {
  icon: MaterialIconName | React.ReactElement;
  iconSize?: number;
  asChild?: boolean;
};

export function Button({ icon, iconSize, className, variant, size, asChild, children, ...props }: ButtonProps) {
  const graphic = typeof icon === 'string' ? <MaterialIcon name={icon} size={iconSize} /> : icon;
  const classes = cn(variants({ variant, size }), children == null && variant !== 'plain' && 'ui-icon-only', className);
  if (asChild) return <Slot className={classes} {...props}>{graphic}<Slottable>{children}</Slottable></Slot>;
  return <button type="button" className={classes} title={children == null ? props['aria-label'] : undefined} {...props}>{graphic}{children}</button>;
}
