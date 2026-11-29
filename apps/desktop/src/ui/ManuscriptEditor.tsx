import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { Compartment, EditorState, RangeSetBuilder, Transaction } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  keymap,
  placeholder as cmPlaceholder,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import {
  detectEditorTrigger,
  filterMentionEntities,
  filterSlashBeats,
  findEntityMatches,
  type ActiveTrigger,
  type ContextEntityCard,
} from './editor-helpers';
import { isImeComposing } from './commands';
import {
  ghostController,
  ghostTextExtension,
  setGhostTextEffect,
  type GhostRequest,
} from './ghost-text-extension';
import { BookOpen, Sparkles, X } from './icons';

export type ManuscriptEditorHandle = {
  focus: () => void;
  selectRange: (start: number, end: number) => void;
  getSelection: () => { from: number; to: number; text: string };
};

type Props = {
  value: string;
  readOnly: boolean;
  placeholder?: string;
  className?: string;
  entities: readonly ContextEntityCard[];
  fallbackTextarea?: boolean;
  onChange: (nextValue: string) => void;
  onTriggerInlineAi?: () => void;
  ghostRequest?: GhostRequest;
  onFocusRewrite?: () => void;
};

type PopupMenuState = {
  trigger: NonNullable<ActiveTrigger>;
  top: number;
  left: number;
};

type HoverCardState = {
  entity: ContextEntityCard;
  top: number;
  left: number;
};

function createEntityHighlightPlugin(entitiesRef: { current: readonly ContextEntityCard[] }) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = this.build(view);
      }
      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged) {
          this.decorations = this.build(update.view);
        }
      }
      build(view: EditorView): DecorationSet {
        const entities = entitiesRef.current;
        if (!entities.length) return Decoration.none;
        const builder = new RangeSetBuilder<Decoration>();
        for (const { from, to } of view.visibleRanges) {
          const slice = view.state.doc.sliceString(from, to);
          const matches = findEntityMatches(slice, entities, from);
          for (const match of matches) {
            builder.add(
              match.from,
              match.to,
              Decoration.mark({
                class: `cm-entity-mention is-layer-${match.entity.layer.toLowerCase()}`,
                attributes: {
                  'data-entity-name': match.entity.name,
                  title: `${match.entity.kindLabel} · ${match.entity.layer} · v${match.entity.version}`,
                },
              }),
            );
          }
        }
        return builder.finish();
      }
    },
    {
      decorations: (v) => v.decorations,
    },
  );
}

export const ManuscriptEditor = forwardRef<ManuscriptEditorHandle, Props>(function ManuscriptEditor(
  {
    value,
    readOnly,
    placeholder = '在此撰写本章正文……输入 / 插入场景节拍，@ 引用设定实体，Ctrl+J 呼出内联 AI 补丁。',
    className = '',
    entities,
    fallbackTextarea = false,
    onChange,
    onTriggerInlineAi,
    ghostRequest,
    onFocusRewrite,
  },
  ref,
) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const readOnlyCompartment = useRef(new Compartment());
  const ghostCompartment = useRef(new Compartment());
  const entitiesRef = useRef<readonly ContextEntityCard[]>(entities);
  const onChangeRef = useRef(onChange);
  const onInlineAiRef = useRef(onTriggerInlineAi);

  const [menu, setMenu] = useState<PopupMenuState | null>(null);
  const [menuIdx, setMenuIdx] = useState(0);
  const [hoverCard, setHoverCard] = useState<HoverCardState | null>(null);

  entitiesRef.current = entities;
  onChangeRef.current = onChange;
  onInlineAiRef.current = onTriggerInlineAi;

  const entityByName = useMemo(() => new Map(entities.map((e) => [e.name, e])), [entities]);

  const menuItems = useMemo(() => {
    if (!menu) return [];
    if (menu.trigger.kind === 'slash') {
      return filterSlashBeats(menu.trigger.query).map((beat) => ({
        id: beat.id,
        label: beat.label,
        hint: beat.hint,
        insert: beat.template,
      }));
    }
    return filterMentionEntities(entities, menu.trigger.query).map((ent) => ({
      id: ent.id,
      label: ent.name,
      hint: `${ent.kindLabel} · ${ent.layer} v${ent.version}`,
      insert: ent.name,
    }));
  }, [menu, entities]);

  useImperativeHandle(
    ref,
    () => ({
      focus() {
        if (fallbackTextarea) {
          textareaRef.current?.focus();
        } else {
          viewRef.current?.focus();
        }
      },
      selectRange(start: number, end: number) {
        if (fallbackTextarea) {
          const el = textareaRef.current;
          if (!el) return;
          el.focus();
          el.setSelectionRange(start, end);
          return;
        }
        const view = viewRef.current;
        if (!view) return;
        const len = view.state.doc.length;
        const from = Math.max(0, Math.min(start, len));
        const to = Math.max(from, Math.min(end, len));
        view.dispatch({
          selection: { anchor: from, head: to },
          effects: EditorView.scrollIntoView(from, { y: 'center' }),
        });
        view.focus();
      },
      getSelection() {
        if (fallbackTextarea) {
          const el = textareaRef.current;
          if (!el) return { from: 0, to: 0, text: '' };
          const from = el.selectionStart ?? 0;
          const to = el.selectionEnd ?? from;
          return { from, to, text: el.value.slice(from, to) };
        }
        const view = viewRef.current;
        if (!view) return { from: 0, to: 0, text: '' };
        const main = view.state.selection.main;
        return {
          from: main.from,
          to: main.to,
          text: view.state.doc.sliceString(main.from, main.to),
        };
      },
    }),
    [fallbackTextarea],
  );

  // Mount CodeMirror 6 EditorView with native IME protection & viewport virtualization
  useEffect(() => {
    if (fallbackTextarea || !hostRef.current) return;

    const entityPlugin = createEntityHighlightPlugin(entitiesRef);
    const state = EditorState.create({
      doc: value,
      extensions: [
        history(),
        EditorView.lineWrapping,
        readOnlyCompartment.current.of([
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
        ]),
        ghostCompartment.current.of(
          ghostRequest && !readOnly ? ghostTextExtension(ghostRequest) : [],
        ),
        cmPlaceholder(placeholder),
        entityPlugin,
        keymap.of([
          {
            key: 'Mod-j',
            run: () => {
              onInlineAiRef.current?.();
              return true;
            },
          },
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          // Never interfere while Windows Chinese IME is composing
          if (update.view.composing) return;

          if (update.docChanged) {
            onChangeRef.current(update.state.doc.toString());
          }

          if (update.docChanged || update.selectionSet) {
            if (update.state.readOnly) {
              setMenu(null);
              return;
            }
            const head = update.state.selection.main.head;
            const trigger = detectEditorTrigger(update.state.doc.toString(), head);
            if (trigger && hostRef.current) {
              const coords = update.view.coordsAtPos(trigger.from);
              const hostRect = hostRef.current.getBoundingClientRect();
              if (coords) {
                setMenu({
                  trigger,
                  top: Math.max(24, coords.bottom - hostRect.top + 6),
                  left: Math.max(0, Math.min(hostRect.width - 260, coords.left - hostRect.left)),
                });
                setMenuIdx(0);
                return;
              }
            }
            setMenu(null);
          }
        }),
        EditorView.domEventHandlers({
          mouseover: (event) => {
            const target = event.target as HTMLElement | null;
            const mention = target?.closest<HTMLElement>('.cm-entity-mention');
            if (!mention || !hostRef.current) return;
            const name = mention.getAttribute('data-entity-name');
            if (!name) return;
            const entity = entitiesRef.current.find((item) => item.name === name);
            if (!entity) return;
            const rect = mention.getBoundingClientRect();
            const hostRect = hostRef.current.getBoundingClientRect();
            setHoverCard({
              entity,
              top: Math.max(0, rect.bottom - hostRect.top + 8),
              left: Math.max(0, Math.min(hostRect.width - 280, rect.left - hostRect.left)),
            });
          },
          click: (event) => {
            const target = event.target as HTMLElement | null;
            const mention = target?.closest<HTMLElement>('.cm-entity-mention');
            if (!mention) {
              setHoverCard(null);
              return;
            }
            if (!hostRef.current) return;
            const name = mention.getAttribute('data-entity-name');
            const entity = name
              ? entitiesRef.current.find((item) => item.name === name)
              : undefined;
            if (!entity) return;
            const rect = mention.getBoundingClientRect();
            const hostRect = hostRef.current.getBoundingClientRect();
            setHoverCard({
              entity,
              top: Math.max(0, rect.bottom - hostRect.top + 8),
              left: Math.max(0, Math.min(hostRect.width - 280, rect.left - hostRect.left)),
            });
          },
        }),
      ],
    });

    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Intentionally mount once per engine switch; external updates sync below.
  }, [fallbackTextarea]);

  // Sync external value changes safely (never overwriting during active IME composition)
  useEffect(() => {
    if (fallbackTextarea) return;
    const view = viewRef.current;
    if (!view || view.composing) return;
    const current = view.state.doc.toString();
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
        annotations: Transaction.remote.of(true),
      });
    }
  }, [value, fallbackTextarea]);

  // A chapter/scope change supplies a new request callback, even for identical text.
  useLayoutEffect(() => {
    if (fallbackTextarea) return;
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: [
        readOnlyCompartment.current.reconfigure([
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
        ]),
        ghostCompartment.current.reconfigure(
          ghostRequest && !readOnly ? ghostTextExtension(ghostRequest) : [],
        ),
        setGhostTextEffect.of(null),
      ],
    });
  }, [readOnly, ghostRequest, fallbackTextarea]);

  // Refresh entity highlights when CIE context reloads
  useEffect(() => {
    if (fallbackTextarea) return;
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({});
  }, [entities, fallbackTextarea]);

  function applyMenuChoice(insertText: string) {
    const view = viewRef.current;
    if (!view || !menu) return;
    const { from, to } = menu.trigger;
    view.dispatch({
      changes: { from, to, insert: insertText },
      selection: { anchor: from + insertText.length },
    });
    setMenu(null);
    view.focus();
  }

  function handleFocusRewrite(event: ReactKeyboardEvent) {
    if (
      !readOnly &&
      onFocusRewrite &&
      !viewRef.current?.composing &&
      !isImeComposing(event.nativeEvent) &&
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === 'k'
    ) {
      event.preventDefault();
      event.stopPropagation();
      onFocusRewrite();
      return true;
    }
    return false;
  }

  function handleContainerKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (
      viewRef.current?.compositionStarted ||
      viewRef.current?.composing ||
      isImeComposing(event.nativeEvent)
    )
      return;
    if (
      event.target instanceof Node &&
      viewRef.current?.contentDOM.contains(event.target) &&
      handleFocusRewrite(event)
    )
      return;
    if (menu && menuItems.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setMenuIdx((i) => (i + 1) % menuItems.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setMenuIdx((i) => (i - 1 + menuItems.length) % menuItems.length);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        const chosen = menuItems[Math.min(menuIdx, menuItems.length - 1)];
        if (chosen) applyMenuChoice(chosen.insert);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        viewRef.current?.plugin(ghostController)?.dismiss();
        setMenu(null);
        return;
      }
    }
    if (event.key === 'Escape' && hoverCard) {
      event.preventDefault();
      viewRef.current?.plugin(ghostController)?.dismiss();
      setHoverCard(null);
    }
  }

  if (fallbackTextarea) {
    return (
      <label className="workbench-editor-field">
        <span className="sr-only">章节正文草稿（经典文本框模式）</span>
        <textarea
          ref={textareaRef}
          className={`workbench-manuscript ${className}`}
          name="chapter-manuscript"
          rows={22}
          placeholder={placeholder}
          value={value}
          readOnly={readOnly}
          onKeyDown={handleFocusRewrite}
          onChange={(event) => onChange(event.currentTarget.value)}
        />
      </label>
    );
  }

  return (
    <div
      className={`cm-manuscript-wrapper ${className}`}
      onKeyDownCapture={handleContainerKeyDown}
      onKeyDown={(event) => {
        // Keep composition keystrokes native while excluding the bubbling global palette shortcut.
        if (
          viewRef.current?.compositionStarted &&
          (event.ctrlKey || event.metaKey) &&
          event.key.toLowerCase() === 'k'
        )
          event.stopPropagation();
      }}
      onMouseLeave={() => setHoverCard(null)}
    >
      <div
        ref={hostRef}
        className="cm-manuscript-host"
        aria-label="章节正文编辑器（CodeMirror 6）"
      />

      {/* Slash Scene Beats & @ Entity Mention Popup */}
      {menu && (
        <div
          className="editor-floating-menu"
          style={{ top: menu.top, left: menu.left }}
          role="listbox"
          aria-label={menu.trigger.kind === 'slash' ? '场景节拍快捷块' : '引用上下文设定实体'}
        >
          <div className="editor-floating-head">
            <Sparkles size={12} strokeWidth={1.6} aria-hidden="true" />
            <span>
              {menu.trigger.kind === 'slash' ? '场景节拍块 (/)' : '引用已加载设定实体 (@)'}
            </span>
          </div>
          {menuItems.length === 0 ? (
            <p className="work-note" style={{ margin: 8 }}>
              {menu.trigger.kind === 'slash' ? '没有匹配的节拍模板' : '当前章节上下文中无匹配实体'}
            </p>
          ) : (
            <ul className="editor-floating-list">
              {menuItems.map((item, idx) => (
                <li key={item.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={idx === menuIdx}
                    className={`editor-floating-item${idx === menuIdx ? ' is-active' : ''}`}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      applyMenuChoice(item.insert);
                    }}
                  >
                    <strong>{item.label}</strong>
                    <span className="work-note">{item.hint}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Non-blocking Entity Hover Reference Card */}
      {hoverCard && entityByName.has(hoverCard.entity.name) && (
        <aside
          className="entity-hover-card"
          style={{ top: hoverCard.top, left: hoverCard.left }}
          aria-label={`实体参考：${hoverCard.entity.name}`}
        >
          <header className="entity-hover-head">
            <div className="work-row">
              <BookOpen size={13} strokeWidth={1.6} aria-hidden="true" />
              <strong>{hoverCard.entity.name}</strong>
            </div>
            <button
              type="button"
              className="icon-btn"
              aria-label="关闭设定卡片"
              onClick={() => setHoverCard(null)}
            >
              <X size={13} strokeWidth={1.6} aria-hidden="true" />
            </button>
          </header>
          <div className="work-row" style={{ marginBlockEnd: 6 }}>
            <span className="workbench-pill">{hoverCard.entity.kindLabel}</span>
            <span className="workbench-pill ok">
              {hoverCard.entity.layer} · v{hoverCard.entity.version}
            </span>
          </div>
          <p className="entity-hover-summary">
            {hoverCard.entity.summary.slice(0, 220)}
            {hoverCard.entity.summary.length > 220 ? '…' : ''}
          </p>
        </aside>
      )}
    </div>
  );
});
