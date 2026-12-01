// =============================================================================
// runtimes/shared/editor.ts
// CodeMirror factory shared by every engine: theme, highlight style, line numbers,
// no line wrapping, indentWithTab. Engines contribute language support through
// `engine.editor.extensions()` and optional `completions`.
// =============================================================================
import { EditorState, Prec, type Extension } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { HighlightStyle, bracketMatching, codeFolding, foldGutter, foldKeymap, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language';
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import { closeSearchPanel, highlightSelectionMatches, search, searchKeymap, searchPanelOpen } from '@codemirror/search';
import { tags } from '@lezer/highlight';
import type { Engine } from './engine';
import { indentGuides } from './indent-guides';
import { editorLint } from './lint';
import { createVsCodeSearchPanel, replaceVisibleField, vsCodeSearchKeymap } from './vscode-search';

export const highlightStyle = HighlightStyle.define([
  { tag: tags.keyword, color: 'var(--syntax-keyword)', fontWeight: '650' },
  { tag: tags.standard(tags.variableName), color: 'var(--syntax-builtin)', fontWeight: '600' },
  { tag: [tags.typeName, tags.className], color: 'var(--syntax-type)', fontWeight: '600' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: 'var(--syntax-function, var(--syntax-builtin))' },
  { tag: [tags.variableName, tags.propertyName], color: 'var(--syntax-variable)' },
  { tag: [tags.string, tags.character, tags.special(tags.string)], color: 'var(--syntax-string)' },
  { tag: [tags.number, tags.bool], color: 'var(--syntax-number)' },
  { tag: tags.atom, color: 'var(--syntax-constant)', fontWeight: '600' },
  { tag: tags.comment, color: 'var(--syntax-comment)', fontStyle: 'italic' },
  { tag: [tags.operator, tags.punctuation], color: 'var(--syntax-operator)' },
  { tag: tags.invalid, color: 'var(--syntax-error)', textDecoration: 'underline wavy' },
]);

export const editorTheme = EditorView.theme({
  '&': { color: 'var(--ink)', backgroundColor: 'var(--code)', fontSize: '14px' },
  '.cm-content': { fontFamily: 'ui-monospace, "Cascadia Code", Menlo, Consolas, monospace', padding: '12px 0', caretColor: 'var(--accent)' },
  '.cm-line': { padding: '0 14px' },
  '.cm-gutters': { color: 'var(--mute)', backgroundColor: 'var(--code)', border: 'none', borderRight: '1px solid var(--line)' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--accent) 7%, transparent)' },
  '.cm-activeLineGutter': { color: 'var(--ink)', backgroundColor: 'color-mix(in srgb, var(--accent) 7%, transparent)' },
  '.cm-cursor': { borderLeftColor: 'var(--accent)' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': { backgroundColor: 'color-mix(in srgb, var(--ring) 34%, transparent) !important' },
  '.cm-matchingBracket': { color: 'var(--ink)', backgroundColor: 'color-mix(in srgb, var(--run) 20%, transparent)', outline: '1px solid var(--run)' },
  '.cm-nonmatchingBracket': { color: 'var(--syntax-error)' },
});

export type EditorHooks = {
  /** Shift+Enter */ runAdvance(): void;
  /** Ctrl/Cmd+Enter */ runStay(): void;
  /** Escape: leave the editor and enter command mode. */ escape(): void;
  /** Document changed. */ change(src: string, state: EditorState): void;
  /** Text was pasted into an editor that held nothing else (or all of it was selected). */ pasteReplaced?(text: string): void;
};

function foldChevron(open: boolean): HTMLElement {
  const span = document.createElement('span');
  span.className = 'cm-fold-chevron' + (open ? ' is-open' : '');
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '12');
  svg.setAttribute('height', '12');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', open ? 'M4.5 6L8 9.5L11.5 6' : 'M6 4.5L9.5 8L6 11.5');
  svg.append(p);
  span.append(svg);
  return span;
}

/** Build an editor state. Kept per cell by the shell so undo history survives re-renders. */
export function createEditorState(engine: Engine, doc: string, hooks: EditorHooks): EditorState {
  const { extensions, completions, lint } = engine.editor;
  const base: Extension[] = [
    lineNumbers(),
    foldGutter({ markerDOM: foldChevron }),
    codeFolding(),
    highlightActiveLine(), highlightActiveLineGutter(), drawSelection(),
    history(), indentOnInput(), bracketMatching(), closeBrackets(),
    highlightSelectionMatches(),
    replaceVisibleField,
    search({ top: true, createPanel: createVsCodeSearchPanel }),
    syntaxHighlighting(highlightStyle),
    editorTheme,
    EditorState.tabSize.of(4),
    // No EditorView.lineWrapping: long lines scroll horizontally so source layout is preserved.
    indentUnit.of('    '),
    indentGuides(),
    completions
      ? autocompletion({ override: Array.isArray(completions) ? completions : [completions], activateOnTyping: true, maxRenderedOptions: 40, icons: true, tooltipClass: () => 'mlweb-complete' })
      : [],
    ...extensions(),
    editorLint(lint),
    Prec.highest(keymap.of([
      { key: 'Shift-Enter', run: () => { hooks.runAdvance(); return true; } },
      { key: 'Mod-Enter', run: () => { hooks.runStay(); return true; } },
      { key: 'Escape', run: (view) => searchPanelOpen(view.state) ? (closeSearchPanel(view), view.focus(), true) : (hooks.escape(), true) },
      ...vsCodeSearchKeymap,
      indentWithTab,
    ])),
    keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...foldKeymap, ...historyKeymap, ...completionKeymap]),
    EditorView.domEventHandlers({
      paste(e, view) {
        const text = e.clipboardData?.getData('text/plain');
        const sel = view.state.selection.main;
        const replacesAll = view.state.doc.length === 0 || (sel.from === 0 && sel.to === view.state.doc.length);
        if (text && hooks.pasteReplaced && replacesAll) hooks.pasteReplaced(text); // the paste itself proceeds normally
        return false;
      },
    }),
    EditorView.updateListener.of((u) => { if (u.docChanged) hooks.change(u.state.doc.toString(), u.state); }),
  ];
  return EditorState.create({ doc, extensions: base });
}
