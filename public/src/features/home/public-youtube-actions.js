// =============================================================================
// public/src/features/home/public-youtube-actions.js
// The ⋮ menu of a PUBLISHED YouTube video / playlist card:
//   نسخ إلى محتواي · اسأل الباشــمبصمج · إدارة (admins: نقل / حذف)
// Link / share / embed actions are intentionally absent for now.
// =============================================================================

import { LIBRARY_KEY } from "../../shared/library-key.js";
import { getFromStorage, setInStorage } from "../../shared/storage-helpers.js";
import { buildLocalYoutubeVideoEntry, findSameLevelVideoDuplicate } from "./local-youtube-video.js";
import { buildLocalYoutubePlaylistEntry, findSameLevelPlaylistDuplicate } from "./local-youtube-playlist.js";
import { openItemDropdownMenu, createActionGroupSubmenu } from "./item-dropdown-menu.js";
import { selectActions } from "./admin-select-bridge.js";
import { refreshYoutubeMetadata } from "./admin-bulk-move.js";
import { summarizeRefresh } from "./admin-bulk-model.js";
import { canManageItem, refreshSharedArea, openSharedMoveToDialog, deleteSharedItem, renameSharedItem, editSharedItemMetadata } from "./admin-item-actions.js";
import { DUPLICATE_ICON_SVG, SPARKLE_ICON_SVG, TRASH_ICON_SVG, MOVE_TO_ICON_SVG, RENAME_ICON_SVG, EDIT_ICON_SVG } from "./icons.js";
import { ensureSharedSupabaseClient } from "../../shared/supabaseClientRegistry.js";
import { showNotification } from "../../components/notifications/notifications.js";
import { youtubeLinkActions } from "./youtube-link-actions.js";
import { HOME_PAGE_SYSTEM_PROMPT } from "../../components/ai-agent/ai-agent-default-prompts.js";
import { openAIAgentWithAttachment, buildPlatformYoutubeAttachment } from "../../components/ai-agent/ai-agent-attach-launcher.js";

const isPlaylist = (item) => item.kind === "playlist";
const copying = new Set();

/** Copies the published item to the visitor's own «محتواي» (top level). */
export async function copyYoutubeToUserContent(item) {
  if (copying.has(item.id)) return false;
  copying.add(item.id);
  try {
    const list = JSON.parse(getFromStorage(LIBRARY_KEY, "[]"));
    const duplicate = isPlaylist(item)
      ? findSameLevelPlaylistDuplicate(list, item.playlistId, null)
      : findSameLevelVideoDuplicate(list, item.youtubeId, null);
    if (duplicate) {
      showNotification("موجود بالفعل", "هذا المحتوى موجود في محتواي بالفعل.", "warning");
      return false;
    }
    let entry;
    if (isPlaylist(item)) {
      const supabase = await ensureSharedSupabaseClient();
      const { data, error } = await supabase.from("youtube_public").select("items").eq("id", item.id).maybeSingle();
      if (error) throw error;
      entry = buildLocalYoutubePlaylistEntry({
        playlist: { id: item.playlistId, title: item.title, channelTitle: item.channelTitle, channelThumbnailUrl: item.channelThumbnailUrl, itemCount: item.totalCount || item.itemCount },
        items: Array.isArray(data?.items) ? data.items : [],
      });
    } else {
      entry = buildLocalYoutubeVideoEntry({
        videoId: item.youtubeId,
        meta: {
          title: item.title,
          description: item.description,
          channelTitle: item.channelTitle,
          channelThumbnailUrl: item.channelThumbnailUrl,
          publishedAt: item.publishedAt,
          thumbnailUrl: item.thumbnailUrl,
          durationSeconds: item.durationSeconds,
        },
      });
    }
    list.push(entry);
    setInStorage(LIBRARY_KEY, JSON.stringify(list));
    const { refreshUserContentCard } = await import("./course-count.js");
    refreshUserContentCard();
    showNotification("تم النسخ", `تم نسخ «${item.title}» إلى محتواي.`, "success");
    return true;
  } catch (err) {
    console.error("[youtube] copy to my content failed", err);
    showNotification("تعذّر النسخ", "تعذّر نسخ المحتوى. حاول مرة أخرى.", "error");
    return false;
  } finally {
    copying.delete(item.id);
  }
}

function addAction(menu, closeMenu, { label, icon, onClick }) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "exam-action-btn";
  button.innerHTML = `${icon}<span>${label}</span>`;
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    closeMenu();
    onClick();
  });
  menu.appendChild(button);
}

const REFRESH_ICON_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/></svg>';

/** Refreshes this one published item from YouTube (admin only; the server is the real gate). */
async function refreshOne(item) {
  try {
    const counts = await refreshYoutubeMetadata([item]);
    const summary = summarizeRefresh(counts);
    showNotification("اكتمل تحديث بيانات يوتيوب", summary, counts.failed ? "warning" : "success", 8);
    if (counts.updated + counts.unavailable + counts.restored > 0) await refreshSharedArea();
  } catch (err) {
    console.error("[youtube] refresh failed", err);
    showNotification("تعذّر التحديث", "حاول مرة أخرى.", "error");
  }
}

export function openPublishedYoutubeMenu(item, trigger) {
  const playlist = isPlaylist(item);
  const noun = playlist ? "القائمة" : "الفيديو";
  openItemDropdownMenu(trigger, (menu, closeMenu, reposition) => {
    addAction(menu, closeMenu, {
      label: "نسخ إلى محتواي", icon: DUPLICATE_ICON_SVG,
      onClick: () => { void copyYoutubeToUserContent(item); },
    });
    addAction(menu, closeMenu, {
      label: "اسأل الباشــمبصمج", icon: SPARKLE_ICON_SVG,
      onClick: () => { void openAIAgentWithAttachment(buildPlatformYoutubeAttachment(item), { defaultSystemPrompt: HOME_PAGE_SYSTEM_PROMPT }); },
    });
    for (const action of youtubeLinkActions(item)) addAction(menu, closeMenu, action);
    if (canManageItem(item)) {
      menu.appendChild(createActionGroupSubmenu([
        ...selectActions(item),
        { label: "تحديث بيانات يوتيوب", icon: REFRESH_ICON_SVG, onClick: () => { void refreshOne(item); } },
        { label: `نقل ${noun}`, icon: MOVE_TO_ICON_SVG, onClick: () => openSharedMoveToDialog(item) },
        { label: "تغيير العنوان", icon: RENAME_ICON_SVG, onClick: () => { void renameSharedItem(item); } },
        { label: "تعديل الوصف", icon: EDIT_ICON_SVG, onClick: () => editSharedItemMetadata(item) },
        { label: `حذف ${noun}`, icon: TRASH_ICON_SVG, danger: true, onClick: () => deleteSharedItem(item) },
      ], closeMenu, reposition));
    }
  });
}
