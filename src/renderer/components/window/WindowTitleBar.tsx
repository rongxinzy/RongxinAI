import { Button } from '@shared/components/ui/button';
import { Copy, Minus, Square, X } from 'lucide-react';
import React, { useEffect, useState } from 'react';

import { i18nService } from '../../services/i18n';

interface WindowTitleBarProps {
  isOverlayActive?: boolean;
  inline?: boolean;
  className?: string;
}

type WindowState = {
  isMaximized: boolean;
  isFullscreen: boolean;
  isFocused: boolean;
};

const DEFAULT_STATE: WindowState = {
  isMaximized: false,
  isFullscreen: false,
  isFocused: true,
};

const WindowTitleBar: React.FC<WindowTitleBarProps> = ({
  isOverlayActive = false,
  inline = false,
  className = '',
}) => {
  const [state, setState] = useState<WindowState>(DEFAULT_STATE);

  useEffect(() => {
    let disposed = false;
    window.electron.window
      .isMaximized()
      .then(isMaximized => {
        if (!disposed) {
          setState(prev => ({ ...prev, isMaximized }));
        }
      })
      .catch(error => {
        console.error('Failed to get initial maximize state:', error);
      });

    const unsubscribe = window.electron.window.onStateChanged(nextState => {
      setState(nextState);
    });

    return () => {
      disposed = true;
      unsubscribe();
    };
  }, []);

  const handleMinimize = () => {
    window.electron.window.minimize();
  };

  const handleToggleMaximize = () => {
    window.electron.window.toggleMaximize();
  };

  const handleClose = () => {
    window.electron.window.close();
  };

  const handleContextMenu = (event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    window.electron.window.showSystemMenu({
      x: event.clientX,
      y: event.clientY,
    });
  };

  const handleDoubleClick = () => {
    if (!state.isFullscreen) {
      handleToggleMaximize();
    }
  };

  if (window.electron.platform !== 'win32') {
    return null;
  }

  const containerClassName = inline
    ? `window-controls-floating non-draggable flex h-8 items-center gap-0.5 transition-colors ${!state.isFocused ? 'opacity-70' : 'opacity-100'} ${className}`.trim()
    : `window-controls-floating non-draggable absolute top-0 right-0 z-55 flex h-full items-center gap-0.5 rounded-bl-xl pl-1 pb-1 pt-0.5 transition-colors ${
        !state.isFocused ? 'opacity-70' : 'opacity-100'
      } ${isOverlayActive ? 'bg-transparent' : 'bg-surface'} ${className}`.trim();

  const minimizeLabel = i18nService.t('windowMinimize');
  const toggleMaximizeLabel = state.isMaximized
    ? i18nService.t('windowRestore')
    : i18nService.t('windowMaximize');
  const closeLabel = i18nService.t('windowClose');

  return (
    <div
      className={containerClassName}
      onDoubleClick={handleDoubleClick}
      onContextMenu={handleContextMenu}
    >
      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={handleMinimize}
        className="theme-action-window non-draggable"
        aria-label={minimizeLabel}
        title={minimizeLabel}
      >
        <Minus className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={handleToggleMaximize}
        className="theme-action-window non-draggable"
        aria-label={toggleMaximizeLabel}
        title={toggleMaximizeLabel}
      >
        {state.isMaximized ? (
          <Copy className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
        ) : (
          <Square className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
        )}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={handleClose}
        className="theme-page-window-title-bar-button-1 non-draggable"
        aria-label={closeLabel}
        title={closeLabel}
      >
        <X className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
      </Button>
    </div>
  );
};

export default WindowTitleBar;
