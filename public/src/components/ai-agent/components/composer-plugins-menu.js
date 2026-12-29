// =============================================================================
// components/composer-plugins-menu.js
// Claude.ai-style cascading «إضافات» flyout menu for the composer "+" button:
//   Level 2 (Plugins):  Search, Connectors (with monogram badges), Files,
//                       Connector skills, scrollable Skills list, Manage footer
//   Level 3 (Connectors): MCP server rows with live pill toggle switches,
//                         plus «وصول الأدوات» (Tool access) submenu
//   Level 3 (Files):    Resources of connected MCP servers, grouped by server
//   Level 3 (Connector skills): MCP prompts of enabled servers, grouped by server
//   Level 4 (Tool access): Load tools when needed / Tools already loaded
// On narrow viewports (< 680px), submenus drill in inside the same panel.
// =============================================================================

import { getCachedSkillsSnapshot, listAllSkills, setSkillEnabled } from "../core/skills-store.js";
import {
  listMcpServers,
  setMcpServerEnabled,
  isMcpInstalled,
  isMcpEnabled,
  getMcpPromptActions,
  listMcpResources,
  readMcpResource,
  getMcpToolAccessMode,
  setMcpToolAccessMode,
} from "../core/mcp-store.js";
import { pick } from "../core/ui-strings.js";
import { CODE_PLUGINS, isPluginEnabled, isPluginInstalled, setPluginEnabled } from "../core/code-plugins.js";
import { enableConnector, isConnected } from "../core/connector-lifecycle.js";
import { enableIfReady } from "./code-plugin-view.js";
import { createConnectorBadge } from "../core/connector-icon.js";
import { getToolMeta } from "../core/tool-meta.js";

const SVG = (paths, size = 16, cls = "") =>
  `<svg${cls ? ` class="${cls}"` : ""} xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

const ICON_SEARCH = SVG('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>', 15);
const ICON_CONNECTORS = SVG('<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M17.5 14v7M14 17.5h7"/>', 16);
const ICON_FILES = SVG('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/>', 16);
const ICON_SKILL = SVG('<path d="M12 3 3 7.5 12 12l9-4.5Z"/><path d="m3 12 9 4.5 9-4.5"/><path d="m3 16.5 9 4.5 9-4.5"/>', 16);
const ICON_PLUG = SVG('<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>', 15);
const ICON_CHEVRON_LEFT = SVG('<path d="m15 18-6-6 6-6"/>', 14, "ai-plug-chev");
const ICON_CHEVRON_RIGHT = SVG('<path d="m9 18 6-6-6-6"/>', 14, "ai-plug-chev");
const ICON_EXTERNAL = SVG('<path d="M7 17 17 7"/><path d="M7 7h10v10"/>', 14, "ai-plug-ext");
const ICON_SLIDERS = SVG('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/>', 15);
const ICON_CHECK = SVG('<path d="M20 6 9 17l-5-5"/>', 15, "ai-plug-check");
const ICON_PLUS = SVG('<path d="M12 5v14"/><path d="M5 12h14"/>', 15);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function iconBox(svgHtml, className = "ai-plug-icon") {
  const span = el("span", className);
  span.innerHTML = svgHtml;
  return span;
}

function serverBadge(name, { small = false } = {}) {
  return createConnectorBadge(name, small ? "sm" : "");
}

function divider() {
  const hr = el("div", "ai-plug-divider");
  hr.setAttribute("role", "separator");
  return hr;
}

function toggleSwitch(checked, label, onChange) {
  const btn = el("button", "ai-plug-switch");
  btn.type = "button";
  btn.setAttribute("role", "switch");
  btn.setAttribute("aria-checked", String(Boolean(checked)));
  btn.setAttribute("aria-label", label);
  btn.classList.toggle("is-on", Boolean(checked));
  btn.appendChild(el("span", "ai-plug-switch__thumb"));
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    const next = btn.getAttribute("aria-checked") !== "true";
    btn.setAttribute("aria-checked", String(next));
    btn.classList.toggle("is-on", next);
    onChange(next);
  });
  return btn;
}

function positionBeside(panel, anchorEl, { preferLeft = true, alignTop = true } = {}) {
  const rect = anchorEl.getBoundingClientRect();
  const pw = panel.offsetWidth || 280;
  const ph = panel.offsetHeight || 220;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const gap = 8;

  let left = preferLeft ? rect.left - pw - gap : rect.right + gap;
  if (preferLeft && left < 8) {
    const rightCandidate = rect.right + gap;
    left = rightCandidate + pw <= vw - 8 ? rightCandidate : Math.max(8, vw - pw - 8);
  } else if (!preferLeft && left + pw > vw - 8) {
    const leftCandidate = rect.left - pw - gap;
    left = leftCandidate >= 8 ? leftCandidate : Math.max(8, vw - pw - 8);
  }

  let top = alignTop ? rect.top - 6 : rect.bottom - ph;
  if (top + ph > vh - 10) top = vh - ph - 10;
  if (top < 8) top = 8;

  panel.style.left = `${Math.round(left)}px`;
  panel.style.top = `${Math.round(top)}px`;
}

/**
 * Creates a floating cascading flyout anchored to `anchorBtn` (the `إضافات` row
 * in the composer `+` menu). Returns `{ el, position, destroy, contains }`.
 *
 * @param {HTMLElement} anchorBtn
 * @param {{
 *   onInvoke: (command: string) => void,
 *   onManage: (target?: object) => void,
 *   onAttachResource?: (attachment: object) => void,
 *   focusSearch?: boolean,
 * }} actions
 */
export function createPluginsFlyout(anchorBtn, {
  onInvoke,
  onManage,
  onAttachResource,
  focusSearch = false,
  pageTools = [],
} = {}) {
  const isCompact = () => window.innerWidth < 680;

  const root = el("div", "ai-agent-flyout ai-plug-panel ai-plug-panel--main");
  root.dir = "rtl";
  root.setAttribute("role", "menu");
  root.addEventListener("click", (e) => e.stopPropagation());

  let query = "";
  let drillView = null; // null | "connectors" | "files" | "skills" | "tool-access" (mobile drill-in only)
  const childFlyouts = new Map(); // level -> { el, anchor, timer }
  let destroyed = false;

  const closeFromLevel = (fromLevel) => {
    for (const [lvl, entry] of [...childFlyouts.entries()]) {
      if (lvl >= fromLevel) {
        clearTimeout(entry.timer);
        entry.el.remove();
        entry.anchor?.classList.remove("is-open");
        childFlyouts.delete(lvl);
      }
    }
  };

  const keepLevel = (level) => {
    for (let l = 2; l <= level; l += 1) {
      const entry = childFlyouts.get(l);
      if (entry) clearTimeout(entry.timer);
    }
  };

  const scheduleCloseFrom = (level) => {
    const entry = childFlyouts.get(level);
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => closeFromLevel(level), 170);
  };

  const openChildFlyout = (level, anchor, className, buildFn) => {
    if (destroyed) return;
    const existing = childFlyouts.get(level);
    if (existing && existing.anchor === anchor) {
      keepLevel(level);
      return;
    }
    closeFromLevel(level);

    const panel = el("div", `ai-agent-flyout ai-plug-panel ${className}`);
    panel.dir = "rtl";
    panel.setAttribute("role", "menu");
    panel.addEventListener("click", (e) => e.stopPropagation());
    panel.addEventListener("pointerenter", () => keepLevel(level));
    panel.addEventListener("pointerleave", () => scheduleCloseFrom(level));

    buildFn(panel, () => positionBeside(panel, anchor, { preferLeft: true, alignTop: true }));

    document.body.appendChild(panel);
    anchor.classList.add("is-open");
    positionBeside(panel, anchor, { preferLeft: true, alignTop: true });
    childFlyouts.set(level, { el: panel, anchor, timer: 0 });
  };

  const bindSubmenuRow = (rowBtn, level, className, buildFn, mobileView) => {
    rowBtn.addEventListener("pointerenter", () => {
      if (isCompact()) return;
      keepLevel(level - 1);
      openChildFlyout(level, rowBtn, className, buildFn);
    });
    rowBtn.addEventListener("pointerleave", () => {
      if (isCompact()) return;
      scheduleCloseFrom(level);
    });
    rowBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (isCompact()) {
        drillView = mobileView;
        renderMain();
        return;
      }
      const existing = childFlyouts.get(level);
      if (existing && existing.anchor === rowBtn) closeFromLevel(level);
      else openChildFlyout(level, rowBtn, className, buildFn);
    });
  };

  const buildBackRow = (label, onBack) => {
    const btn = el("button", "ai-plug-row ai-plug-row--back");
    btn.type = "button";
    btn.append(iconBox(ICON_CHEVRON_RIGHT), el("span", "ai-plug-row__label", label));
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      onBack();
    });
    return btn;
  };

  const buildToolAccessContent = (panel, onBackMobile) => {
    panel.replaceChildren();
    if (onBackMobile) {
      panel.append(buildBackRow("الموصلات", onBackMobile), divider());
    }
    const currentMode = getMcpToolAccessMode();
    const modes = [
      {
        id: "lazy",
        title: "تحميل الأدوات عند الحاجة",
        desc: "استهلاك أقل للرموز: تُحمَّل أدوات الموصلات عندما يحتاجها المساعد.",
      },
      {
        id: "eager",
        title: "الأدوات محمّلة مسبقاً",
        desc: "أسرع في أول استخدام، لكنها تستهلك رموزاً أكثر في كل رسالة.",
      },
    ];
    for (const m of modes) {
      const btn = el("button", "ai-plug-option");
      btn.type = "button";
      btn.setAttribute("role", "menuitemradio");
      btn.setAttribute("aria-checked", String(currentMode === m.id));
      const copy = el("div", "ai-plug-option__copy");
      copy.append(el("span", "ai-plug-option__title", m.title), el("span", "ai-plug-option__desc", m.desc));
      btn.append(copy);
      if (currentMode === m.id) btn.append(iconBox(ICON_CHECK, "ai-plug-option__check"));
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        setMcpToolAccessMode(m.id);
        buildToolAccessContent(panel, onBackMobile);
      });
      panel.appendChild(btn);
    }
  };

  /** On/off of an installed connector. The first "on" connects, which may open the sign-in window. */
  const connectorSwitch = (server) => {
    const sw = toggleSwitch(isMcpEnabled(server), `تفعيل ${server.name}`, (on) => {
      const current = listMcpServers().find((s) => s.id === server.id) || server;
      if (!on || isConnected(current)) {
        setMcpServerEnabled(server.id, on);
        updateMainLists();
        return;
      }
      sw.disabled = true;
      enableConnector(server.id)
        .then(() => { sw.disabled = false; updateMainLists(); })
        .catch((error) => onManage?.({ serverId: server.id, signIn: { needsKey: error?.needsKey, needsClientId: error?.needsClientId } }));
    });
    return sw;
  };

  const buildConnectorsContent = (panel, onBackMobile, onOpenToolAccessMobile) => {
    panel.replaceChildren();
    if (onBackMobile) {
      panel.append(buildBackRow("إضافات", onBackMobile), divider());
    }
    const servers = listMcpServers().filter(isMcpInstalled);
    const plugins = CODE_PLUGINS.filter((p) => isPluginInstalled(p.id));
    if (!servers.length && !plugins.length) {
      panel.appendChild(el("div", "ai-plug-empty", "لا توجد موصلات مثبّتة بعد."));
      const browse = el("button", "ai-plug-row ai-plug-row--accent");
      browse.type = "button";
      browse.append(iconBox(ICON_PLUS), el("span", "ai-plug-row__label", "تصفّح الإضافات"));
      browse.addEventListener("click", () => onManage?.({ section: "discover" }));
      panel.appendChild(browse);
    } else {
      const list = el("div", "ai-plug-scroll ai-plug-scroll--sm");
      for (const s of servers) {
        const line = el("div", "ai-plug-conn-row");
        const main = el("button", "ai-plug-conn-row__main");
        main.type = "button";
        const toolCount = (s.tools || []).length;
        main.title = `${s.name}${toolCount ? ` · ${toolCount} أداة` : ""}`;
        const label = el("span", "ai-plug-row__label", s.name);
        label.dir = "auto";
        main.append(serverBadge(s.name), label);
        main.addEventListener("click", () => onManage?.({ serverId: s.id }));

        line.append(main, connectorSwitch(s));
        list.appendChild(line);
      }
      for (const plugin of plugins) {
        const line = el("div", "ai-plug-conn-row");
        const main = el("button", "ai-plug-conn-row__main");
        main.type = "button";
        main.append(el("span", "", plugin.icon), el("span", "ai-plug-row__label", plugin.name));
        main.addEventListener("click", () => onManage?.({ pluginId: plugin.id }));
        const sw = toggleSwitch(isPluginEnabled(plugin.id), `تفعيل ${plugin.name}`, async (on) => {
          if (!on) setPluginEnabled(plugin.id, false);
          else if (!(await enableIfReady(plugin.id))) onManage?.({ pluginId: plugin.id, offer: true });
        });
        line.append(main, sw);
        list.appendChild(line);
      }
      panel.appendChild(list);
    }
    panel.appendChild(divider());

    const toolAccessBtn = el("button", "ai-plug-row ai-plug-row--sub");
    toolAccessBtn.type = "button";
    toolAccessBtn.append(
      iconBox(ICON_SLIDERS),
      el("span", "ai-plug-row__label", "وصول الأدوات"),
      iconBox(ICON_CHEVRON_LEFT, "ai-plug-row__end"),
    );
    if (onOpenToolAccessMobile) {
      toolAccessBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        onOpenToolAccessMobile();
      });
    } else {
      bindSubmenuRow(
        toolAccessBtn,
        3,
        "ai-plug-panel--access",
        (sub) => buildToolAccessContent(sub, null),
        "tool-access",
      );
    }
    panel.appendChild(toolAccessBtn);
  };

  // Placeholder rows while a connector answers. Setting textContent later replaces them.
  const showSkeleton = (status) => {
    const box = el("div", "ai-plug-skeleton");
    box.setAttribute("role", "status");
    box.setAttribute("aria-label", pick({ ar: "جاري التحميل…", en: "Loading…" }));
    for (let i = 0; i < 3; i += 1) {
      const row = el("div", "ai-plug-skeleton__row");
      row.append(el("span", "ai-plug-skeleton__dot"), el("span", "ai-plug-skeleton__bar"));
      box.appendChild(row);
    }
    status.replaceChildren(box);
  };

  // Resources are listed once per menu opening; every server loads and fails on its own.
  const resourceRequests = new Map();
  const buildFilesContent = (panel, onBackMobile) => {
    panel.replaceChildren();
    if (onBackMobile) {
      panel.append(buildBackRow(pick({ ar: "إضافات", en: "Add-ons" }), onBackMobile), divider());
    }
    const servers = listMcpServers().filter(isMcpEnabled);
    if (!servers.length) {
      panel.appendChild(el("div", "ai-plug-empty", pick({ ar: "لا توجد موصلات مفعّلة.", en: "No connectors enabled." })));
      return;
    }
    const list = el("div", "ai-plug-scroll");
    panel.appendChild(list);
    for (const server of servers) {
      const group = el("div", "ai-plug-res-group");
      const heading = el("div", "ai-plug-section-label ai-plug-res-head");
      const serverName = el("span", "", server.name);
      serverName.dir = "auto";
      heading.append(serverBadge(server.name, { small: true }), serverName);
      const status = el("div", "ai-plug-empty");
      showSkeleton(status);
      group.append(heading, status);
      list.appendChild(group);
      const load = () => {
        if (!resourceRequests.has(server.id)) resourceRequests.set(server.id, listMcpResources(server));
        resourceRequests.get(server.id).then((resources) => {
          if (!resources.length) {
            status.textContent = pick({ ar: "لا توجد ملفات.", en: "No files." });
            return;
          }
          status.remove();
          for (const resource of resources) {
            const btn = el("button", "ai-plug-row ai-plug-row--item");
            btn.type = "button";
            btn.title = resource.description || resource.uri;
            const label = el("span", "ai-plug-row__label", resource.title || resource.name || resource.uri);
            label.dir = "auto";
            btn.append(serverBadge(server.name), label);
            btn.addEventListener("click", async () => {
              btn.disabled = true;
              btn.classList.add("is-muted");
              try {
                await onAttachResource?.(await readMcpResource(server, resource));
              } catch (error) {
                btn.disabled = false;
                btn.classList.remove("is-muted");
                btn.title = error?.message || "";
                group.querySelector(".ai-plug-res-error")?.remove();
                group.appendChild(el("div", "ai-plug-empty ai-plug-res-error", pick({ ar: "تعذرت قراءة الملف.", en: "Could not read the file." })));
              }
            });
            group.appendChild(btn);
          }
          if (!isCompact() && panel !== root) childFlyouts.get(2)?.anchor && positionBeside(panel, childFlyouts.get(2).anchor, { preferLeft: true, alignTop: true });
        }).catch((error) => {
          resourceRequests.delete(server.id);
          status.textContent = pick({ ar: "تعذر تحميل الملفات.", en: "Could not load files." });
          status.title = error?.message || "";
          const retry = el("button", "ai-plug-res-retry", pick({ ar: "إعادة المحاولة", en: "Retry" }));
          retry.type = "button";
          retry.addEventListener("click", () => {
            retry.remove();
            showSkeleton(status);
            load();
          });
          status.appendChild(retry);
        });
      };
      load();
    }
  };

  const promptRow = (p) => {
    const btn = el("button", "ai-plug-row ai-plug-row--item");
    btn.type = "button";
    btn.title = `${p.badge || "MCP"} · ${p.description || p.command}`;
    const label = el("span", "ai-plug-row__label", p.label || p.promptName || p.command);
    label.dir = "auto";
    btn.append(serverBadge(p.badge || p.command), label);
    btn.addEventListener("click", () => onInvoke?.(p.command));
    return btn;
  };

  const buildSkillsContent = (panel, onBackMobile) => {
    panel.replaceChildren();
    if (onBackMobile) {
      panel.append(buildBackRow(pick({ ar: "إضافات", en: "Add-ons" }), onBackMobile), divider());
    }
    const prompts = getMcpPromptActions(); // enabled connectors only
    if (!prompts.length) {
      panel.appendChild(el("div", "ai-plug-empty", listMcpServers().some(isMcpEnabled)
        ? pick({ ar: "لا توجد مهارات من الموصلات المفعّلة.", en: "The enabled connectors have no skills." })
        : pick({ ar: "لا توجد موصلات مفعّلة.", en: "No connectors enabled." })));
      return;
    }
    const list = el("div", "ai-plug-scroll");
    for (const serverId of new Set(prompts.map((p) => p.serverId))) {
      const own = prompts.filter((p) => p.serverId === serverId);
      const group = el("div", "ai-plug-res-group");
      const heading = el("div", "ai-plug-section-label ai-plug-res-head");
      const serverName = el("span", "", own[0].badge);
      serverName.dir = "auto";
      heading.append(serverBadge(own[0].badge, { small: true }), serverName);
      group.append(heading, ...own.map(promptRow));
      list.appendChild(group);
    }
    panel.appendChild(list);
  };

  // Read-only list of what the agent can do on this page.
  const buildPageToolsContent = (panel, onBackMobile) => {
    panel.replaceChildren();
    if (onBackMobile) panel.append(buildBackRow("إضافات", onBackMobile), divider());
    const list = el("div", "ai-plug-scroll");
    for (const name of pageTools) {
      const row = el("div", "ai-plug-row ai-plug-row--item");
      row.title = name;
      row.append(iconBox(ICON_CHECK), el("span", "ai-plug-row__label", getToolMeta(name).label));
      list.appendChild(row);
    }
    panel.appendChild(list);
  };

  // Dynamic containers updated when search changes or a connector toggles
  let searchInput = null;
  let badgeStackEl = null;
  let listEl = null;

  const renderBadgeStack = () => {
    if (!badgeStackEl) return;
    badgeStackEl.replaceChildren();
    const servers = listMcpServers().filter(isMcpInstalled);
    const enabled = servers.filter(isMcpEnabled);
    const source = enabled.length ? enabled : servers;
    const shown = source.slice(0, 3);
    for (const s of shown) {
      const b = serverBadge(s.name, { small: true });
      if (!isMcpEnabled(s)) b.classList.add("is-off");
      badgeStackEl.appendChild(b);
    }
    if (source.length > 3) {
      badgeStackEl.appendChild(el("span", "ai-plug-badge ai-plug-badge--sm ai-plug-badge--more", `+${source.length - 3}`));
    }
  };

  const matches = (...values) => !query || values.join(" ").toLowerCase().includes(query);

  const renderItemsList = () => {
    if (!listEl) return;
    listEl.replaceChildren();

    const skills = getCachedSkillsSnapshot().filter((s) => matches(s.name, s.displayName, s.description));
    // Connector skills live in their own submenu; only a search lists them here.
    const prompts = query ? getMcpPromptActions().filter((p) => matches(p.command, p.label, p.description, p.badge)) : [];
    const matchingServers = query
      ? listMcpServers().filter((s) => isMcpInstalled(s) && matches(s.name, s.url))
      : [];

    const nodes = [];

    if (matchingServers.length) {
      nodes.push(el("div", "ai-plug-section-label", "الموصلات"));
      for (const s of matchingServers) {
        const line = el("div", "ai-plug-conn-row");
        const main = el("button", "ai-plug-conn-row__main");
        main.type = "button";
        const label = el("span", "ai-plug-row__label", s.name);
        label.dir = "auto";
        main.append(serverBadge(s.name), label);
        main.addEventListener("click", () => onManage?.({ serverId: s.id }));
        line.append(main, connectorSwitch(s));
        nodes.push(line);
      }
    }

    const skillRow = (s) => {
      const btn = el("button", "ai-plug-row ai-plug-row--item");
      btn.type = "button";
      btn.title = s.description ? `/${s.name} — ${s.description}` : `/${s.name}`;
      const label = el("span", "ai-plug-row__label", s.displayName || s.name);
      label.dir = "auto";
      btn.append(iconBox(ICON_SKILL), label);
      if (s.enabled === false) {
        btn.classList.add("is-muted");
        btn.append(el("span", "ai-plug-tag", "معطّلة"));
      }
      btn.addEventListener("click", async () => {
        if (s.enabled === false) await setSkillEnabled(s.name, true);
        onInvoke?.(s.name);
      });
      return btn;
    };

    const builtIn = skills.filter((s) => s.builtIn);
    const uploaded = skills.filter((s) => !s.builtIn);
    if (builtIn.length) {
      nodes.push(el("div", "ai-plug-section-label", "المهارات المدمجة"), ...builtIn.map(skillRow));
      if (uploaded.length) nodes.push(divider()); // uploaded skills are not under the label
    }
    nodes.push(...uploaded.map(skillRow), ...prompts.map(promptRow));

    if (nodes.length) listEl.append(...nodes);
    else listEl.appendChild(el("div", "ai-plug-empty", query ? "لا توجد نتائج مطابقة." : "لا توجد مهارات أو أوامر بعد."));
  };

  const updateMainLists = () => {
    renderBadgeStack();
    renderItemsList();
    if (!isCompact()) positionBeside(root, anchorBtn, { preferLeft: true, alignTop: false });
  };

  const renderMain = () => {
    closeFromLevel(2);
    root.replaceChildren();

    if (isCompact() && drillView === "connectors") {
      buildConnectorsContent(
        root,
        () => { drillView = null; renderMain(); },
        () => { drillView = "tool-access"; renderMain(); },
      );
      positionBeside(root, anchorBtn, { preferLeft: true, alignTop: false });
      return;
    }
    if (isCompact() && drillView === "page-tools") {
      buildPageToolsContent(root, () => { drillView = null; renderMain(); });
      positionBeside(root, anchorBtn, { preferLeft: true, alignTop: false });
      return;
    }
    if (isCompact() && drillView === "files") {
      buildFilesContent(root, () => { drillView = null; renderMain(); });
      positionBeside(root, anchorBtn, { preferLeft: true, alignTop: false });
      return;
    }
    if (isCompact() && drillView === "skills") {
      buildSkillsContent(root, () => { drillView = null; renderMain(); });
      positionBeside(root, anchorBtn, { preferLeft: true, alignTop: false });
      return;
    }
    if (isCompact() && drillView === "tool-access") {
      buildToolAccessContent(root, () => { drillView = "connectors"; renderMain(); });
      positionBeside(root, anchorBtn, { preferLeft: true, alignTop: false });
      return;
    }

    // Search header
    const searchWrap = el("div", "ai-plug-search");
    searchWrap.appendChild(iconBox(ICON_SEARCH, "ai-plug-search__icon"));
    searchInput = el("input", "ai-plug-search__input");
    searchInput.type = "search";
    searchInput.placeholder = "ابحث في الإضافات…";
    searchInput.value = query;
    searchInput.setAttribute("aria-label", "ابحث في الإضافات");
    searchInput.addEventListener("input", () => {
      query = searchInput.value.trim().toLowerCase();
      renderItemsList();
      if (!query) navGroup.hidden = false;
      else navGroup.hidden = true;
      positionBeside(root, anchorBtn, { preferLeft: true, alignTop: false });
    });
    searchWrap.appendChild(searchInput);

    // Top submenu entries (Connectors, connector files and skills)
    const navGroup = el("div", "ai-plug-nav");
    navGroup.hidden = Boolean(query);

    const connectorsBtn = el("button", "ai-plug-row ai-plug-row--sub");
    connectorsBtn.type = "button";
    badgeStackEl = el("span", "ai-plug-badge-stack");
    connectorsBtn.append(
      iconBox(ICON_CONNECTORS),
      el("span", "ai-plug-row__label", "الموصلات"),
      badgeStackEl,
      iconBox(ICON_CHEVRON_LEFT, "ai-plug-row__end"),
    );
    bindSubmenuRow(
      connectorsBtn,
      2,
      "ai-plug-panel--connectors",
      (sub) => buildConnectorsContent(sub, null, null),
      "connectors",
    );

    const filesBtn = el("button", "ai-plug-row ai-plug-row--sub");
    filesBtn.type = "button";
    filesBtn.append(
      iconBox(ICON_FILES),
      el("span", "ai-plug-row__label", "ملفات الموصلات"),
      iconBox(ICON_CHEVRON_LEFT, "ai-plug-row__end"),
    );
    bindSubmenuRow(
      filesBtn,
      2,
      "ai-plug-panel--files",
      (sub) => buildFilesContent(sub, null),
      "files",
    );

    const skillsBtn = el("button", "ai-plug-row ai-plug-row--sub");
    skillsBtn.type = "button";
    skillsBtn.append(
      iconBox(ICON_SKILL),
      el("span", "ai-plug-row__label", "مهارات الموصلات"),
      iconBox(ICON_CHEVRON_LEFT, "ai-plug-row__end"),
    );
    bindSubmenuRow(skillsBtn, 2, "ai-plug-panel--skills", (sub) => buildSkillsContent(sub, null), "skills");

    navGroup.append(connectorsBtn, filesBtn, skillsBtn);
    if (pageTools.length) {
      const toolsBtn = el("button", "ai-plug-row ai-plug-row--sub");
      toolsBtn.type = "button";
      toolsBtn.append(
        iconBox(ICON_SLIDERS),
        el("span", "ai-plug-row__label", `أدوات هذه الصفحة (${pageTools.length})`),
        iconBox(ICON_CHEVRON_LEFT, "ai-plug-row__end"),
      );
      bindSubmenuRow(toolsBtn, 2, "ai-plug-panel--page-tools", (sub) => buildPageToolsContent(sub, null), "page-tools");
      navGroup.append(toolsBtn);
    }
    navGroup.append(divider());

    // Scrollable skills & MCP prompts
    listEl = el("div", "ai-plug-scroll");

    // Hovering a plain item closes any open Level 2+ child flyout
    listEl.addEventListener("pointerenter", () => {
      if (!isCompact()) scheduleCloseFrom(2);
    });

    // Footer manage action
    const footer = el("div", "ai-plug-footer");
    footer.addEventListener("pointerenter", () => {
      if (!isCompact()) scheduleCloseFrom(2);
    });
    const manageBtn = el("button", "ai-plug-row ai-plug-row--manage");
    manageBtn.type = "button";
    manageBtn.append(
      iconBox(ICON_PLUG),
      el("span", "ai-plug-row__label", "إدارة الإضافات والمهارات"),
      iconBox(ICON_EXTERNAL, "ai-plug-row__end"),
    );
    manageBtn.addEventListener("click", () => onManage?.({}));
    footer.appendChild(manageBtn);

    root.append(searchWrap, navGroup, listEl, divider(), footer);
    renderBadgeStack();
    renderItemsList();
  };

  renderMain();
  document.body.appendChild(root);
  positionBeside(root, anchorBtn, { preferLeft: true, alignTop: false });
  if (focusSearch) searchInput?.focus?.();

  // Warm fresh skills from IndexedDB asynchronously without disturbing typing
  void listAllSkills().then(() => {
    if (!destroyed && !drillView) updateMainLists();
  });

  return {
    el: root,
    position: () => positionBeside(root, anchorBtn, { preferLeft: true, alignTop: false }),
    contains: (node) => {
      if (root.contains(node)) return true;
      for (const entry of childFlyouts.values()) {
        if (entry.el.contains(node)) return true;
      }
      return false;
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      closeFromLevel(2);
      root.remove();
    },
  };
}
