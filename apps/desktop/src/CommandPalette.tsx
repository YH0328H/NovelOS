import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  buildBaseCommands,
  filterRegistryCommands,
  isImeComposing,
  type RegistryCommand,
} from './ui/commands';
import {
  Clock,
  Keyboard,
  Layers,
  MessageSquareLock,
  Palette,
  PanelLeftClose,
  RouteIcon,
  Search,
} from './ui/icons';
import { navigationGroupFor, navigationLabel, type WorkspacePage } from './workspace-navigation';
import type { SkinId } from './ui/theme';

type Props = {
  open: boolean;
  onClose: () => void;
  currentPage: WorkspacePage;
  onSelectSkin: (skin: SkinId) => void;
  onToggleSideChat: () => void;
  onOpenRewind: () => void;
  onCycleMode: () => void;
  onOpenShortcuts: () => void;
  onToggleSidebar: () => void;
};

export function CommandPalette({
  open,
  onClose,
  currentPage,
  onSelectSkin,
  onToggleSideChat,
  onOpenRewind,
  onCycleMode,
  onOpenShortcuts,
  onToggleSidebar,
}: Props) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listboxId = useId();
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setQuery('');
      setActiveIndex(0);
      dialog.showModal();
      requestAnimationFrame(() => inputRef.current?.focus());
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Progressive fallback for browsers lacking <dialog closedby="any">
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;
    const isOutside = (event: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      );
    };
    let pressedOutside = false;
    const onDown = (event: PointerEvent) => {
      pressedOutside = isOutside(event);
    };
    const onUp = (event: PointerEvent) => {
      if (pressedOutside && isOutside(event)) dialog.close();
    };
    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, []);

  const commands = useMemo(() => buildBaseCommands(currentPage), [currentPage]);
  const filtered = useMemo(() => filterRegistryCommands(commands, query), [commands, query]);
  const safeIndex = filtered.length ? Math.min(activeIndex, filtered.length - 1) : -1;
  const activeOption = safeIndex >= 0 ? filtered[safeIndex] : undefined;

  function execute(item: RegistryCommand) {
    dialogRef.current?.close();
    if (item.kind === 'navigate' && item.route) {
      window.location.hash = `#/${item.route}`;
      return;
    }
    if (item.kind === 'theme' && item.skinId) {
      onSelectSkin(item.skinId);
      return;
    }
    if (item.id === 'action:sidechat') onToggleSideChat();
    else if (item.id === 'action:rewind') onOpenRewind();
    else if (item.id === 'action:cycle-mode') onCycleMode();
    else if (item.id === 'action:shortcuts') onOpenShortcuts();
    else if (item.id === 'action:toggle-sidebar') onToggleSidebar();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDialogElement>) {
    if (isImeComposing(event)) return;
    if (!filtered.length) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((idx) => (idx + 1) % filtered.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((idx) => (idx - 1 + filtered.length) % filtered.length);
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActiveIndex(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setActiveIndex(filtered.length - 1);
    } else if (event.key === 'Enter' && activeOption) {
      event.preventDefault();
      execute(activeOption);
    }
  }

  const activeGroup = navigationGroupFor(currentPage);

  function renderIcon(item: RegistryCommand) {
    if (item.route) return <RouteIcon page={item.route} size={15} />;
    if (item.kind === 'theme') return <Palette size={15} strokeWidth={1.6} aria-hidden="true" />;
    if (item.id === 'action:sidechat')
      return <MessageSquareLock size={15} strokeWidth={1.6} aria-hidden="true" />;
    if (item.id === 'action:rewind')
      return <Clock size={15} strokeWidth={1.6} aria-hidden="true" />;
    if (item.id === 'action:cycle-mode')
      return <Layers size={15} strokeWidth={1.6} aria-hidden="true" />;
    if (item.id === 'action:shortcuts')
      return <Keyboard size={15} strokeWidth={1.6} aria-hidden="true" />;
    return <PanelLeftClose size={15} strokeWidth={1.6} aria-hidden="true" />;
  }

  return (
    <dialog
      ref={dialogRef}
      className="swiss-dialog cmdk-dialog"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
      onKeyDown={onKeyDown}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
    >
      <h1 id={titleId} className="sr-only">
        全局命令面板
      </h1>
      <div className="cmdk-input-row">
        <Search size={15} strokeWidth={1.6} className="cmdk-search-icon" aria-hidden="true" />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-autocomplete="list"
          aria-controls={listboxId}
          aria-activedescendant={activeOption ? `cmdk-${activeOption.id}` : undefined}
          value={query}
          placeholder={`搜索命令、皮肤或页面（> 动作 · @ 页面）· 当前：${activeGroup.label} / ${navigationLabel(currentPage)}`}
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setActiveIndex(0);
          }}
        />
        <kbd className="swiss-kbd">Esc</kbd>
      </div>

      <ul id={listboxId} className="cmdk-list" role="listbox" aria-label="可用命令">
        {filtered.length === 0 ? (
          <li className="cmdk-empty" role="status">
            未找到匹配「{query}」的工作区或命令
          </li>
        ) : (
          filtered.map((item, idx) => {
            const selected = idx === safeIndex;
            const isCurrent = item.route === currentPage;
            return (
              <li
                key={item.id}
                id={`cmdk-${item.id}`}
                role="option"
                aria-selected={selected}
                className={`cmdk-option${selected ? ' is-active' : ''}`}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => execute(item)}
              >
                <span className="cmdk-option-left">
                  <span className="cmdk-option-icon">{renderIcon(item)}</span>
                  <span className="cmdk-option-label">{item.label}</span>
                  <span className="cmdk-option-group">{item.group}</span>
                </span>
                <span className="cmdk-option-right">
                  {isCurrent && <span className="cmdk-current-tag">当前</span>}
                  {item.shortcut && <kbd className="swiss-kbd">{item.shortcut}</kbd>}
                </span>
              </li>
            );
          })
        )}
      </ul>

      <footer className="swiss-dialog-footer" aria-live="polite">
        <span>{filtered.length} 项匹配</span>
        <span>↑↓ 选择 · Enter 执行 · Shift+Tab 换模式</span>
      </footer>
    </dialog>
  );
}
