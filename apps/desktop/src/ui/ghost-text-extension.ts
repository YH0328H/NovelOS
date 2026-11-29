import {
  Facet,
  Prec,
  StateEffect,
  StateField,
  Transaction,
  type Extension,
} from '@codemirror/state';
import {
  Decoration,
  EditorView,
  keymap,
  ViewPlugin,
  WidgetType,
  type KeyBinding,
  type ViewUpdate,
} from '@codemirror/view';
import { isImeComposing } from './commands.ts';

export type GhostRequest = (beforeCursor: string, afterCursor: string) => Promise<string>;
export type GhostSuggestion = { pos: number; text: string };

const requestSource = Facet.define<GhostRequest, GhostRequest | undefined>({
  combine: (sources) => sources[0],
});
export const setGhostTextEffect = StateEffect.define<GhostSuggestion | null>();

class GhostWidget extends WidgetType {
  readonly text: string;

  constructor(text: string) {
    super();
    this.text = text;
  }

  eq(other: GhostWidget) {
    return this.text === other.text;
  }

  toDOM(view: EditorView) {
    const span = view.dom.ownerDocument.createElement('span');
    span.className = 'cm-ghost-text';
    span.textContent = this.text;
    span.setAttribute('aria-hidden', 'true');
    return span;
  }
}

export const ghostTextField = StateField.define<GhostSuggestion | null>({
  create: () => null,
  update(value, tr) {
    if (
      tr.docChanged ||
      tr.selection ||
      tr.state.readOnly ||
      tr.startState.facet(requestSource) !== tr.state.facet(requestSource)
    )
      return null;
    for (const effect of tr.effects) {
      if (!effect.is(setGhostTextEffect)) continue;
      const suggestion = effect.value;
      const { main, ranges } = tr.state.selection;
      value =
        suggestion?.text.trim() && suggestion.pos === main.head && main.empty && ranges.length === 1
          ? suggestion
          : null;
    }
    return value;
  },
  provide: (field) =>
    EditorView.decorations.from(field, (suggestion) =>
      suggestion
        ? Decoration.set([
            Decoration.widget({ widget: new GhostWidget(suggestion.text), side: 1 }).range(
              suggestion.pos,
            ),
          ])
        : Decoration.none,
    ),
});

export const ghostController = ViewPlugin.fromClass(
  class {
    readonly view: EditorView;
    sequence = 0;
    timer?: ReturnType<typeof setTimeout>;
    composing = false;
    editedDuringComposition = false;

    constructor(view: EditorView) {
      this.view = view;
    }

    invalidate() {
      this.sequence++;
      clearTimeout(this.timer);
      this.timer = undefined;
    }

    dismiss() {
      this.invalidate();
      if (this.view.state.field(ghostTextField)) {
        this.view.dispatch({ effects: setGhostTextEffect.of(null) });
      }
    }

    update(update: ViewUpdate) {
      if (
        update.startState.facet(requestSource) !== update.state.facet(requestSource) ||
        update.startState.readOnly !== update.state.readOnly
      ) {
        this.invalidate();
        this.editedDuringComposition = false;
      }
      if (!update.docChanged && !update.selectionSet) return;
      this.invalidate();
      if (!update.docChanged || update.transactions.some((tr) => tr.annotation(Transaction.remote)))
        return;
      if (this.composing || update.view.composing) this.editedDuringComposition = true;
      else this.schedule();
    }

    schedule() {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        this.timer = undefined;
        void this.request(true);
      }, 1800);
    }

    async request(automatic = false) {
      this.dismiss();
      const { view, sequence } = this;
      const { state } = view;
      const source = state.facet(requestSource);
      const { head, empty } = state.selection.main;
      if (
        !source ||
        state.readOnly ||
        !view.hasFocus ||
        this.composing ||
        view.composing ||
        !empty ||
        state.selection.ranges.length !== 1
      )
        return;
      // A code point spans at most two UTF-16 units in CodeMirror's document.
      const before = Array.from(state.sliceDoc(Math.max(0, head - 1600), head)).slice(-800);
      if (automatic && before.length < 20) return;
      const after = Array.from(state.sliceDoc(head, Math.min(state.doc.length, head + 400))).slice(
        0,
        200,
      );
      try {
        const text = await source(before.join(''), after.join(''));
        if (
          this.sequence !== sequence ||
          !text.trim() ||
          !view.hasFocus ||
          this.composing ||
          view.composing ||
          view.state.readOnly
        )
          return;
        view.dispatch({ effects: setGhostTextEffect.of({ pos: head, text }) });
      } catch {
        // Completion is optional. A failed request leaves the draft untouched.
      }
    }

    destroy() {
      this.invalidate();
    }
  },
  {
    eventObservers: {
      keydown(event) {
        if (isImeComposing(event)) this.dismiss();
      },
      compositionstart() {
        this.composing = true;
        this.editedDuringComposition = false;
        this.dismiss();
      },
      compositionend() {
        this.composing = false;
        if (this.editedDuringComposition) this.schedule();
        this.editedDuringComposition = false;
      },
      blur() {
        this.editedDuringComposition = false;
        this.dismiss();
      },
    },
  },
);

export const ghostKeymap: readonly KeyBinding[] = [
  {
    any(view, event) {
      const controller = view.plugin(ghostController);
      if (!controller) return false;
      if (view.composing || controller.composing || isImeComposing(event)) {
        controller.dismiss();
        return false;
      }
      if (event.shiftKey || event.ctrlKey || event.metaKey || view.state.readOnly) return false;
      if (event.altKey) {
        if (event.key !== '\\' && event.code !== 'Backslash') return false;
        void controller.request();
        return true;
      }
      const suggestion = view.state.field(ghostTextField);
      if (event.key === 'Escape') {
        controller.dismiss();
        return !!suggestion;
      }
      const selection = view.state.selection.main;
      if (
        event.key !== 'Tab' ||
        !suggestion ||
        !view.hasFocus ||
        !selection.empty ||
        view.state.selection.ranges.length !== 1 ||
        selection.head !== suggestion.pos
      )
        return false;
      view.dispatch({
        changes: { from: suggestion.pos, insert: suggestion.text },
        selection: { anchor: suggestion.pos + view.state.toText(suggestion.text).length },
        userEvent: 'input.complete',
      });
      return true;
    },
  },
];

export function ghostTextExtension(request: GhostRequest): Extension {
  return [
    requestSource.of(request),
    ghostTextField,
    ghostController,
    Prec.high(keymap.of(ghostKeymap)),
    EditorView.baseTheme({
      '.cm-ghost-text': {
        color: 'var(--ink-muted)',
        opacity: '0.72',
        fontStyle: 'italic',
        whiteSpace: 'pre-wrap',
        pointerEvents: 'none',
        userSelect: 'none',
      },
    }),
  ];
}
