import { Button } from '@shared/components/ui/button';
import { AlarmClock, Bot, MessageCirclePlus, Search, SquarePen, Users } from 'lucide-react';

import { configService } from '../../services/config';
import { formatShortcutLabel } from '../../services/shortcutLabel';

const icons = {
  conversation: MessageCirclePlus,
  localInference: Bot,
  scheduledTasks: AlarmClock,
  expert: Users,
};

export interface SidebarNavigationEntry {
  id: string;
  icon: keyof typeof icons;
  label: string;
  active: boolean;
  currentPage?: boolean;
  running?: boolean;
  testId?: string;
  onClick: () => void;
  onIntent?: () => void;
}

function SidebarNavigationItem({ entry }: { entry: SidebarNavigationEntry }) {
  const Icon = icons[entry.icon];
  return (
    <Button
      type="button"
      variant="navigation"
      size="navigation"
      data-active={entry.active || undefined}
      data-testid={entry.testId}
      aria-current={entry.currentPage ? 'page' : undefined}
      onClick={entry.onClick}
      onMouseEnter={entry.onIntent}
      onFocus={entry.onIntent}
    >
      <div className="flex size-4 shrink-0 items-center justify-center">
        <Icon aria-hidden="true" className="size-4" strokeWidth={1.75} />
      </div>
      <span className="min-w-0 flex-1 truncate text-left">{entry.label}</span>
      {entry.running && (
        <span className="ml-auto size-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true" />
      )}
    </Button>
  );
}

interface SidebarNavigationViewProps {
  newConversation: SidebarNavigationEntry;
  entries: SidebarNavigationEntry[];
  search?: { label: string; onClick: () => void };
}

export function SidebarNavigationView({
  newConversation,
  entries,
  search,
}: SidebarNavigationViewProps) {
  const shortcutConfig = configService.getConfig().shortcuts;
  const isMac = window.electron?.platform === 'darwin';
  const newTaskShortcutLabel = formatShortcutLabel(shortcutConfig?.newChat ?? 'CmdOrCtrl+N', isMac);
  const searchShortcutLabel = formatShortcutLabel(shortcutConfig?.search ?? 'CmdOrCtrl+K', isMac);
  return (
    <div className="flex flex-col gap-4 px-2 pt-3 pb-4">
      <div className="flex flex-col gap-0.5">
        <Button
          type="button"
          variant="secondary"
          size="lg"
          className="mb-1 w-full justify-start gap-2.5"
          aria-label={newConversation.label}
          data-testid={newConversation.testId}
          data-active={newConversation.active || undefined}
          aria-current={newConversation.currentPage ? 'page' : undefined}
          onClick={newConversation.onClick}
          onMouseEnter={newConversation.onIntent}
          onFocus={newConversation.onIntent}
        >
          <SquarePen
            data-icon="inline-start"
            className="size-4 shrink-0"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1 truncate text-left">{newConversation.label}</span>
          <span className="theme-shell-kbd shrink-0">{newTaskShortcutLabel}</span>
        </Button>
        {search && (
          <Button
            type="button"
            variant="navigation"
            size="navigation"
            className="w-full justify-start"
            aria-label={search.label}
            aria-haspopup="dialog"
            onClick={search.onClick}
          >
            <Search className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-left">{search.label}</span>
            <span className="theme-shell-kbd shrink-0">{searchShortcutLabel}</span>
          </Button>
        )}
      </div>
      {entries.length > 0 && (
        <div className="flex flex-col gap-0.5">
          {entries.map(entry => (
            <SidebarNavigationItem key={entry.id} entry={entry} />
          ))}
        </div>
      )}
    </div>
  );
}
