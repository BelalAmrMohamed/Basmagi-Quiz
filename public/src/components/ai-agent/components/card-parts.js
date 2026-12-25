// Small pieces shared by the sub-agent and answered-question cards.

/** Direction of the card's own content, so English cards are not mirrored inside the Arabic UI. */
export const contentDir = (text) => (/^[^A-Za-z\u0591-\u08FF]*[\u0591-\u08FF]/.test(String(text || "")) ? "rtl" : "ltr");

const PATHS = {
  agent: '<rect x="4" y="8" width="16" height="12" rx="3"/><path d="M12 8V4M9 13v2M15 13v2"/>',
  question: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.7M12 16.5v.01"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
};

export function cardIcon(document, name, className) {
  const span = document.createElement("span");
  span.className = className;
  span.setAttribute("aria-hidden", "true");
  span.innerHTML = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${PATHS[name]}</svg>`;
  return span;
}
