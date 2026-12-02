/**
 * Registry icon tile with fallbacks (image → first letter → generic icon).
 * Extracted verbatim from McpManager.tsx (issue #1069).
 */
import { cn } from '@shared/lib/utils';
import { Cable } from 'lucide-react';
import React from 'react';

import { CuteMcpCategoryIcon, type McpCategoryId } from './cuteMcpCategoryIcons';

const McpIcon: React.FC<{
  iconSrc?: string;
  fallbackLabel?: string;
  category?: McpCategoryId;
  fallbackIcon?: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  fallbackIconClassName?: string;
  imageClassName?: string;
  size?: 'sm' | 'md';
}> = ({
  iconSrc,
  fallbackLabel,
  category,
  fallbackIcon: FallbackIcon = Cable,
  fallbackIconClassName,
  imageClassName,
  size = 'md',
}) => {
  const isSmall = size === 'sm';
  const resolvedImageClass = imageClassName ?? (isSmall ? 'size-5' : 'size-9');
  const resolvedFallbackIconClass =
    fallbackIconClassName ??
    (isSmall ? 'size-4 text-muted-foreground' : 'size-5 text-muted-foreground');

  return (
    <div
      className={cn(
        'flex shrink-0 items-center justify-center overflow-hidden border border-border bg-accent',
        isSmall ? 'size-7 rounded-md' : 'size-12 rounded-xl',
      )}
    >
      {iconSrc ? (
        <img
          src={iconSrc}
          alt=""
          className={cn(isSmall ? 'size-5' : resolvedImageClass, 'object-contain')}
        />
      ) : category ? (
        <CuteMcpCategoryIcon category={category} className="size-full border-0" />
      ) : fallbackLabel ? (
        <span className={cn('font-semibold text-foreground', isSmall ? 'text-xs' : 'text-lg')}>
          {fallbackLabel.trim().charAt(0).toUpperCase()}
        </span>
      ) : (
        <FallbackIcon className={resolvedFallbackIconClass} strokeWidth={1.75} />
      )}
    </div>
  );
};

export default McpIcon;
