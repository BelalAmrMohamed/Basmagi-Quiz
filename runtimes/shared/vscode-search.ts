// =============================================================================
// runtimes/shared/vscode-search.ts
// VS Code-style Find & Replace panel and keybindings for CodeMirror 6.
// =============================================================================
import { StateEffect, StateField } from '@codemirror/state';
import type { EditorView, KeyBinding, Panel } from '@codemirror/view';
import {
  SearchQuery,
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  openSearchPanel,
  replaceAll,
  replaceNext,
  searchPanelOpen,
  selectMatches,
  setSearchQuery,
} from '@codemirror/search';

const setReplaceVisible = StateEffect.define<boolean>();

export const replaceVisibleField = StateField.define<boolean>({
  create: () => false,
  update(val, tr) {
    for (const e of tr.effects) {
      if (e.is(setReplaceVisible)) return e.value;
    }
    return val;
  },
});

function svgIcon(pathD: string, size = 14): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', pathD);
  svg.append(p);
  return svg;
}

const ICONS = {
  chevronRight: 'M6 4l4 4-4 4V4z',
  chevronDown: 'M4 6l4 4 4-4H4z',
  arrowUp: 'M8 3.2l4.2 4.2-.8.8L8.6 5.4V13H7.4V5.4L4.6 8.2l-.8-.8L8 3.2z',
  arrowDown: 'M8 12.8L3.8 8.6l.8-.8 2.8 2.8V3h1.2v7.6l2.8-2.8.8.8L8 12.8z',
  selectAll: 'M2 3h12v1.3H2V3zm0 4.3h12v1.3H2V7.3zm0 4.4h8V13H2v-1.3z',
  close: 'M8 8.7l3.1 3.1.7-.7L8.7 8l3.1-3.1-.7-.7L8 7.3 4.9 4.2l-.7.7L7.3 8l-3.1 3.1.7.7L8 8.7z',
  replaceOne: 'M3 4h5v1.2H4.2v5.6H8V12H3V4zm7.5 1.5L14 8l-3.5 2.5V8.6H7.2V7.4h3.3V5.5z',
  replaceAll: 'M2 3h5v1.2H3.2v5.6H7V11H2V3zm8.2 1.8L14 7.5l-3.8 2.7V8.3H6.8V6.7h3.4V4.8zM4 12.5h10v1.2H4v-1.2z',
};

function countMatches(view: EditorView, query: SearchQuery): { total: number; current: number; capped: boolean } {
  if (!query.search || !query.valid) return { total: 0, current: 0, capped: false };
  const sel = view.state.selection.main;
  const cursor = query.getCursor(view.state.doc);
  let total = 0;
  let current = 0;
  const CAP = 999;
  for (let next = cursor.next(); !next.done; next = cursor.next()) {
    total++;
    const { from, to } = next.value;
    if (!current && from === sel.from && to === sel.to) current = total;
    if (total >= CAP) return { total, current, capped: true };
  }
  return { total, current, capped: false };
}

function seedSelectionQuery(view: EditorView) {
  const sel = view.state.selection.main;
  if (sel.empty) return;
  const selected = view.state.sliceDoc(sel.from, sel.to);
  if (!selected || selected.includes('\n') || selected.length > 200) return;
  const cur = getSearchQuery(view.state);
  if (cur.search === selected) return;
  view.dispatch({
    effects: setSearchQuery.of(new SearchQuery({
      search: selected,
      replace: cur.replace,
      caseSensitive: cur.caseSensitive,
      wholeWord: cur.wholeWord,
      regexp: cur.regexp,
    })),
  });
}

export function toggleFindCommand(view: EditorView): boolean {
  if (searchPanelOpen(view.state)) {
    closeSearchPanel(view);
    view.focus();
    return true;
  }
  seedSelectionQuery(view);
  return openSearchPanel(view);
}

export function openReplaceCommand(view: EditorView): boolean {
  if (!searchPanelOpen(view.state)) {
    seedSelectionQuery(view);
    openSearchPanel(view);
  }
  view.dispatch({ effects: setReplaceVisible.of(true) });
  requestAnimationFrame(() => {
    const panel = view.dom.querySelector('.cm-vs-search');
    const findInput = panel?.querySelector<HTMLInputElement>('.cm-vs-find-input');
    const replaceInput = panel?.querySelector<HTMLInputElement>('.cm-vs-replace-input');
    if (findInput && !findInput.value) { findInput.focus(); findInput.select(); }
    else if (replaceInput) { replaceInput.focus(); replaceInput.select(); }
  });
  return true;
}

export function openCellSearch(view: EditorView, withReplace = false): void {
  if (withReplace) {
    openReplaceCommand(view);
    return;
  }
  if (!searchPanelOpen(view.state)) {
    seedSelectionQuery(view);
    openSearchPanel(view);
  }
  view.dispatch({ effects: setReplaceVisible.of(false) });
  requestAnimationFrame(() => {
    const findInput = view.dom.querySelector<HTMLInputElement>('.cm-vs-find-input');
    findInput?.focus();
    findInput?.select();
  });
}

export const vsCodeSearchKeymap: readonly KeyBinding[] = [
  { key: 'Mod-f', run: toggleFindCommand, preventDefault: true },
  { key: 'Mod-h', run: openReplaceCommand, preventDefault: true },
];

export function createVsCodeSearchPanel(view: EditorView): Panel {
  let q = getSearchQuery(view.state);
  let showReplace = view.state.field(replaceVisibleField, false) ?? false;

  const root = document.createElement('div');
  root.className = 'cm-vs-search';
  root.setAttribute('role', 'region');
  root.setAttribute('aria-label', 'Find and Replace');

  // Toggle replace chevron
  const chevronBtn = document.createElement('button');
  chevronBtn.type = 'button';
  chevronBtn.className = 'cm-vs-toggle-replace';
  chevronBtn.title = 'Toggle Replace';
  chevronBtn.setAttribute('aria-label', 'Toggle Replace');

  const rows = document.createElement('div');
  rows.className = 'cm-vs-rows';

  // ---- Find Row ----
  const findRow = document.createElement('div');
  findRow.className = 'cm-vs-row';

  const findBox = document.createElement('div');
  findBox.className = 'cm-vs-input-box';

  const findInput = document.createElement('input');
  findInput.type = 'text';
  findInput.className = 'cm-vs-input cm-vs-find-input';
  findInput.placeholder = 'Find';
  findInput.setAttribute('aria-label', 'Find');
  findInput.setAttribute('main-field', 'true');
  findInput.value = q.search;

  const mkOpt = (text: string, title: string, active: boolean, onToggle: () => void) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'cm-vs-opt';
    b.textContent = text;
    b.title = title;
    b.setAttribute('aria-label', title);
    b.setAttribute('aria-pressed', String(active));
    b.onclick = onToggle;
    return b;
  };

  let caseSensitive = q.caseSensitive;
  let wholeWord = q.wholeWord;
  let regexp = q.regexp;

  const commitQuery = () => {
    const next = new SearchQuery({
      search: findInput.value,
      replace: replaceInput.value,
      caseSensitive,
      wholeWord,
      regexp,
    });
    if (!next.eq(getSearchQuery(view.state))) {
      view.dispatch({ effects: setSearchQuery.of(next) });
    }
    refreshStatus();
  };

  const optCase = mkOpt('Aa', 'Match Case', caseSensitive, () => {
    caseSensitive = !caseSensitive;
    optCase.setAttribute('aria-pressed', String(caseSensitive));
    commitQuery();
  });
  const optWord = mkOpt('ab', 'Match Whole Word', wholeWord, () => {
    wholeWord = !wholeWord;
    optWord.setAttribute('aria-pressed', String(wholeWord));
    commitQuery();
  });
  const optRegex = mkOpt('.*', 'Use Regular Expression', regexp, () => {
    regexp = !regexp;
    optRegex.setAttribute('aria-pressed', String(regexp));
    commitQuery();
  });

  findBox.append(findInput, optCase, optWord, optRegex);

  const countEl = document.createElement('span');
  countEl.className = 'cm-vs-count';

  const mkIconBtn = (iconD: string, title: string, onClick: () => void) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'cm-vs-icon-btn';
    b.title = title;
    b.setAttribute('aria-label', title);
    b.append(svgIcon(iconD));
    b.onclick = onClick;
    return b;
  };

  const prevBtn = mkIconBtn(ICONS.arrowUp, 'Previous Match (Shift+Enter)', () => findPrevious(view));
  const nextBtn = mkIconBtn(ICONS.arrowDown, 'Next Match (Enter)', () => findNext(view));
  const allBtn = mkIconBtn(ICONS.selectAll, 'Select All Matches (Alt+Enter)', () => selectMatches(view));
  const closeBtn = mkIconBtn(ICONS.close, 'Close (Escape)', () => { closeSearchPanel(view); view.focus(); });

  findRow.append(findBox, countEl, prevBtn, nextBtn, allBtn, closeBtn);

  // ---- Replace Row ----
  const replaceRow = document.createElement('div');
  replaceRow.className = 'cm-vs-row cm-vs-replace-row';

  const replaceBox = document.createElement('div');
  replaceBox.className = 'cm-vs-input-box';

  const replaceInput = document.createElement('input');
  replaceInput.type = 'text';
  replaceInput.className = 'cm-vs-input cm-vs-replace-input';
  replaceInput.placeholder = 'Replace';
  replaceInput.setAttribute('aria-label', 'Replace');
  replaceInput.value = q.replace;
  replaceBox.append(replaceInput);

  const repOneBtn = mkIconBtn(ICONS.replaceOne, 'Replace (Enter)', () => replaceNext(view));
  const repAllBtn = mkIconBtn(ICONS.replaceAll, 'Replace All (Ctrl+Alt+Enter)', () => replaceAll(view));
  replaceRow.append(replaceBox, repOneBtn, repAllBtn);

  const syncReplaceVisibility = (open: boolean) => {
    showReplace = open;
    replaceRow.hidden = !open;
    chevronBtn.setAttribute('aria-expanded', String(open));
    chevronBtn.replaceChildren(svgIcon(open ? ICONS.chevronDown : ICONS.chevronRight, 12));
  };

  chevronBtn.onclick = () => {
    const next = !showReplace;
    syncReplaceVisibility(next);
    view.dispatch({ effects: setReplaceVisible.of(next) });
  };

  rows.append(findRow, replaceRow);
  root.append(chevronBtn, rows);

  const setActionsDisabled = (disabled: boolean) => {
    prevBtn.disabled = disabled;
    nextBtn.disabled = disabled;
    allBtn.disabled = disabled;
    repOneBtn.disabled = disabled;
    repAllBtn.disabled = disabled;
  };

  const refreshStatus = () => {
    const cur = getSearchQuery(view.state);
    if (!cur.search) {
      countEl.textContent = '';
      countEl.classList.remove('is-empty');
      findBox.classList.remove('is-invalid');
      setActionsDisabled(true);
      return;
    }
    if (!cur.valid) {
      countEl.textContent = 'Invalid regex';
      countEl.classList.add('is-empty');
      findBox.classList.add('is-invalid');
      setActionsDisabled(true);
      return;
    }
    findBox.classList.remove('is-invalid');
    setActionsDisabled(false);
    const { total, current, capped } = countMatches(view, cur);
    if (!total) {
      countEl.textContent = 'No results';
      countEl.classList.add('is-empty');
    } else {
      countEl.classList.remove('is-empty');
      const totalLabel = capped ? '999+' : String(total);
      countEl.textContent = current ? `${current} of ${totalLabel}` : `${totalLabel} found`;
    }
  };

  findInput.addEventListener('input', commitQuery);
  replaceInput.addEventListener('input', commitQuery);

  const handlePanelShortcut = (e: KeyboardEvent) => {
    const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
    if (mod && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      closeSearchPanel(view);
      view.focus();
      return true;
    }
    if (mod && e.key.toLowerCase() === 'h') {
      e.preventDefault();
      syncReplaceVisibility(true);
      view.dispatch({ effects: setReplaceVisible.of(true) });
      replaceInput.focus();
      replaceInput.select();
      return true;
    }
    return false;
  };

  findInput.addEventListener('keydown', (e) => {
    if (handlePanelShortcut(e)) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.altKey) selectMatches(view);
      else if (e.shiftKey) findPrevious(view);
      else findNext(view);
      refreshStatus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeSearchPanel(view);
      view.focus();
    }
  });

  replaceInput.addEventListener('keydown', (e) => {
    if (handlePanelShortcut(e)) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      if ((e.ctrlKey || e.metaKey) && e.altKey) replaceAll(view);
      else replaceNext(view);
      refreshStatus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeSearchPanel(view);
      view.focus();
    }
  });

  syncReplaceVisibility(showReplace);
  refreshStatus();

  return {
    dom: root,
    top: true,
    mount() {
      findInput.focus();
      findInput.select();
    },
    update(vu) {
      for (const tr of vu.transactions) {
        for (const eff of tr.effects) {
          if (eff.is(setReplaceVisible)) syncReplaceVisibility(eff.value);
          if (eff.is(setSearchQuery)) {
            const nextQ = eff.value;
            if (findInput.value !== nextQ.search) findInput.value = nextQ.search;
            if (replaceInput.value !== nextQ.replace) replaceInput.value = nextQ.replace;
            caseSensitive = nextQ.caseSensitive;
            wholeWord = nextQ.wholeWord;
            regexp = nextQ.regexp;
            optCase.setAttribute('aria-pressed', String(caseSensitive));
            optWord.setAttribute('aria-pressed', String(wholeWord));
            optRegex.setAttribute('aria-pressed', String(regexp));
          }
        }
      }
      if (vu.docChanged || vu.selectionSet || vu.transactions.some((t) => t.effects.length > 0)) {
        refreshStatus();
      }
    },
  };
}
