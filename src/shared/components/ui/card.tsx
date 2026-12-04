import { cn } from '@shared/lib/utils';
import * as React from 'react';

function Card({
  className,
  size = 'default',
  ...props
}: React.ComponentProps<'div'> & { size?: 'default' | 'sm' }) {
  return (
    <div
      data-slot="card"
      data-size={size}
      className={cn('theme-card group/card flex flex-col overflow-hidden', className)}
      {...props}
    />
  );
}

export { Card };
