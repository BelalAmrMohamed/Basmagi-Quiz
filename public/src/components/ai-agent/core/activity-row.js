// Where the live activity row (brain, status, elapsed time) sits. One row, never two: while the turn's thinking block
// is the last thing in the chat, the row IS that block's header; otherwise it stands alone at the bottom.
export function placeActivity(list, row, block, doc = document) {
  const last = list.lastElementChild === row ? row.previousElementSibling : list.lastElementChild;
  const dock = block && last && block.parentElement === last ? block.querySelector("summary") : null;
  const previous = row.closest(".ai-agent-thinking");
  if (previous && (!dock || previous !== block)) previous.classList.remove("has-activity");
  if (dock) {
    block.classList.add("has-activity");
    if (row.parentNode !== dock) dock.prepend(row);
    return;
  }
  if (list.lastElementChild === row) return;
  // Moving a focused row would drop its focus: move what follows it above it instead.
  if (row.parentNode === list && row.contains(doc.activeElement)) {
    while (row.nextSibling) list.insertBefore(row.nextSibling, row);
  } else list.appendChild(row);
}
