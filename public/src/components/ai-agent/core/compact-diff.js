// =============================================================================
// public/src/components/ai-agent/core/compact-diff.js
// Pure (DOM-free) compact line-diff helper for edit_item, edit_pdf, and
// notebook_edit_cell tool outputs.
// =============================================================================

/**
 * Computes a compact unified line diff between two texts.
 * Uses a bounded LCS table when small enough, falling back to a simple
 * prefix/suffix slice for very large inputs so it never stalls the UI thread.
 * @param {string} beforeText
 * @param {string} afterText
 * @param {number} [maxLines=24]
 * @returns {{ added: number, removed: number, lines: string[], truncated: boolean }}
 */
export function computeLineDiff(beforeText, afterText, maxLines = 24) {
  const a = String(beforeText ?? "").replace(/\r\n?/g, "\n").split("\n");
  const b = String(afterText ?? "").replace(/\r\n?/g, "\n").split("\n");

  if (a.length === b.length && a.every((line, i) => line === b[i])) {
    return { added: 0, removed: 0, lines: [], truncated: false };
  }

  // Trim identical head and tail for fast, focused diffs.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const allDiff = [];
  let added = 0;
  let removed = 0;

  if (midA.length * midB.length <= 25000) {
    // Classic LCS DP on the differing window.
    const m = midA.length;
    const n = midB.length;
    const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] = midA[i] === midB[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        allDiff.push(`- ${midA[i]}`);
        removed++;
        i++;
      } else {
        allDiff.push(`+ ${midB[j]}`);
        added++;
        j++;
      }
    }
    while (i < m) {
      allDiff.push(`- ${midA[i++]}`);
      removed++;
    }
    while (j < n) {
      allDiff.push(`+ ${midB[j++]}`);
      added++;
    }
  } else {
    for (const line of midA) {
      allDiff.push(`- ${line}`);
      removed++;
    }
    for (const line of midB) {
      allDiff.push(`+ ${line}`);
      added++;
    }
  }

  const truncated = allDiff.length > maxLines;
  const lines = truncated ? allDiff.slice(0, maxLines) : allDiff;
  return { added, removed, lines, truncated };
}

/**
 * Formats a compact human-readable diff block suitable for tool results.
 * @param {string} beforeText
 * @param {string} afterText
 * @param {number} [maxLines=18]
 * @returns {string}
 */
export function formatCompactDiff(beforeText, afterText, maxLines = 18) {
  const diff = computeLineDiff(beforeText, afterText, maxLines);
  if (!diff.added && !diff.removed) return "";
  const clipped = diff.lines.map((l) => (l.length > 140 ? `${l.slice(0, 139)}…` : l));
  const header = `Diff (+${diff.added} / -${diff.removed}):`;
  const footer = diff.truncated ? `\n… (${diff.added + diff.removed - clipped.length} more changed lines)` : "";
  return `${header}\n${clipped.join("\n")}${footer}`;
}
