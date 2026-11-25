import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { SearchIcon } from './NarrativeIcons';
import {
  navigationGroupFor,
  navigationGroups,
  navigationLabel,
  type WorkspacePage,
} from './workspace-navigation';

type CommandItem = {
  id: string;
  group: string;
  label: string;
  hint: string;
  accent?: string;
  run: () => void;
};

type Props = {
  open: boolean;
  onClose: () => void;
  currentPage: WorkspacePage;
};

export function CommandPalette({ open, onClose, currentPage }: Props) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const listboxId = useId();

  useEffect(() => {
    if (open) {
      returnFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setQuery('');
      setActiveIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    } else if (returnFocusRef.current) {
      returnFocusRef.current.focus();
      returnFocusRef.current = null;
    }
  }, [open]);

  const allItems: CommandItem[] = navigationGroups.flatMap((group) =>
    group.items.map((route) => ({
      id: `nav:${route}`,
      group: group.label,
      label: navigationLabel(route),
      hint: route === currentPage ? '当前页面' : `#/${route}`,
      accent: group.accent,
      run: () => {
        window.location.hash = `#/${route}`;
        onClose();
      },
    })),
  );

  const normalized = query.trim().toLocaleLowerCase();
  const filtered = normalized
    ? allItems.filter(
        (item) =>
          item.label.toLocaleLowerCase().includes(normalized) ||
          item.group.toLocaleLowerCase().includes(normalized) ||
          item.hint.toLocaleLowerCase().includes(normalized),
      )
    : allItems;

  const safeIndex = filtered.length ? Math.min(activeIndex, filtered.length - 1) : -1;
  const activeOption = safeIndex >= 0 ? filtered[safeIndex] : undefined;

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      inputRef.current?.focus();
      return;
    }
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
      activeOption.run();
    }
  }

  if (!open) return null;

  const activeGroup = navigationGroupFor(currentPage);

  return (
    <div className="cmdk-overlay" onClick={onClose} onKeyDown={onKeyDown}>
      <div
        className="cmdk-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="全局命令面板"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="cmdk-input-row">
          <SearchIcon size={16} />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls={listboxId}
            aria-activedescendant={activeOption ? `cmdk-${activeOption.id}` : undefined}
            value={query}
            placeholder={`跳转工作区或命令…（当前：${activeGroup.label} / ${navigationLabel(currentPage)}）`}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              setActiveIndex(0);
            }}
          />
          <kbd className="cmdk-kbd">Esc</kbd>
        </div>

        <ul id={listboxId} className="cmdk-list" role="listbox" aria-label="可用命令">
          {filtered.length === 0 ? (
            <li className="cmdk-empty" role="status">
              未找到匹配「{query}」的页面或命令
            </li>
          ) : (
            filtered.map((item, idx) => {
              const selected = idx === safeIndex;
              return (
                <li
                  key={item.id}
                  id={`cmdk-${item.id}`}
                  role="option"
                  aria-selected={selected}
                  className={`cmdk-option${selected ? ' is-active' : ''}${item.accent ? ` domain-${item.accent}` : ''}`}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={item.run}
                >
                  <span className="cmdk-option-left">
                    <span className="cmdk-dot" aria-hidden="true" />
                    <span className="cmdk-option-label">{item.label}</span>
                    <span className="cmdk-option-group">{item.group}</span>
                  </span>
                  <span className="cmdk-option-hint">{item.hint}</span>
                </li>
              );
            })
          )}
        </ul>

        <div className="cmdk-footer" aria-live="polite">
          <span>{filtered.length} 项匹配</span>
          <span>↑↓ 移动 · Enter 打开 · Ctrl+K 切换</span>
        </div>
      </div>
    </div>
  );
}
