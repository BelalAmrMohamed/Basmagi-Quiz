// ============================================================================
// public/src/features/home/copy-to-my-content.js
// COPY TO MY CONTENT — "نسخ إلى محتواي": clones any manifest exam (static or
// database-backed) into the visitor's own localStorage "basmagi_library" list,
// exactly as if they'd re-imported its JSON via the create-quiz modal.
// ============================================================================
// Available on every quiz, every user, no auth required (see Phase 0 spec,
// Feature B). Unlike download, this never touches the network beyond the one
// fetch already needed to read the quiz's questions (loadFullQuizData) — the
// resulting entry is built with the same buildUserQuizEntry() the JSON-file
// import path uses, so the two ways of getting a quiz into "محتواي" stay
// schema-identical.
// ============================================================================

import { LIBRARY_KEY } from "../../shared/library-key.js";
import { getFromStorage, setInStorage } from "../../shared/storage-helpers.js";
import { buildUserQuizEntry } from "./quiz-schema.js";
import { loadFullQuizData } from "./quiz-data-loader.js";
import { showNotification } from "../../components/notifications/notifications.js";
import { hasSameLevelCollision } from "./user-content-folders.js";
import { ensureSharedSupabaseClient } from "../../shared/supabaseClientRegistry.js";
import { normalizeLessonJson } from "../lesson/lesson-json.js";
import { isLessonProtected, requestLessonPassword, unlockRemoteLesson } from "../lesson/lesson-access.js";
import { planYoutubeCopy, playlistRowIds, describeCopyCounts } from "./copy-youtube-tree.js";

const copiesInFlight = new Set();

function inFlightKey(type, parentId, title) {
  return `${type}:${parentId ?? "root"}:${title}`;
}

/**
 * Shared loading-state wrapper for every "نسخ إلى محتواي" button (root-view.js,
 * category-view.js, item-card.js). Copying a whole course tree can take a
 * while (one loadFullQuizData() fetch per quiz, sequentially — see
 * copyCategoryTreeToUserContent below), and the button previously only set
 * `.disabled = true` with no visible change, so a slow copy looked like a
 * dead click. This swaps the button to a spinner + "جاري النسخ..." for the
 * duration of `task` and always restores the original label/enabled state
 * afterward, success or failure, via try/finally.
 *
 * @param {HTMLButtonElement} button
 * @param {() => Promise<any>} task
 */
export async function withCopyButtonLoadingState(button, task) {
  const originalHtml = button.innerHTML;
  button.disabled = true;
  button.classList.add("is-copying");
  button.innerHTML = `<span class="copy-btn-spinner" aria-hidden="true"></span><span>جاري النسخ...</span>`;
  try {
    return await task();
  } finally {
    button.disabled = false;
    button.classList.remove("is-copying");
    button.innerHTML = originalHtml;
  }
}

/**
 * Copies a manifest exam (relative-path or DB-sourced) into the user's
 * local "محتواي" list.
 *
 * @param {object} exam - manifest exam entry (id, title, path, ...)
 * @returns {Promise<boolean>} true if a new copy was created
 */
export async function copyQuizToUserContent(exam) {
  const title = exam.title || exam.id || "";

  const key = inFlightKey("quiz", null, title);
  if (copiesInFlight.has(key)) {
    return false;
  }
  copiesInFlight.add(key);

  try {
    const userContent = JSON.parse(getFromStorage(LIBRARY_KEY, "[]"));

    if (hasSameLevelCollision(userContent, { type: "quiz", title, parentId: null })) {
      showNotification(
        "موجود بالفعل",
        "يوجد امتحان بنفس الاسم في المستوى الرئيسي من محتواي بالفعل",
        "warning",
      );
      return false;
    }

    let loaded;
    try {
      loaded = await loadFullQuizData(exam);
    } catch (e) {
      console.error("Copy failed — could not load quiz data:", e);
      showNotification("خطأ", "تعذّر نسخ الامتحان. حاول مرة أخرى.", "error");
      return false;
    }

    // Build the meta/stats shape buildUserQuizEntry() expects, deliberately
    // dropping creator-identifying and access-control fields: a personal copy
    // shouldn't carry the original admin's author/author_email, nor inherit
    // its download password (the copy lives in the copier's own localStorage —
    // gating it against its own owner makes no sense).
    const sourceMeta = loaded.meta || {};
    const parsed = {
      meta: {
        title: exam.title || sourceMeta.title || "",
        description: exam.description || sourceMeta.description || "",
        source: exam.source || sourceMeta.source || "",
        // copiedFrom no longer powers any dedupe check (see above) — kept
        // purely as provenance, e.g. for a future "نسخة من" indicator.
        copiedFrom: exam.id,
      },
      stats: loaded.stats || undefined,
      questions: loaded.questions,
    };

    const entry = buildUserQuizEntry(
      crypto.randomUUID(),
      parsed,
      exam.title || "Quiz",
    );
    // buildUserQuizEntry() only fills meta.createdAt if missing — force it to
    // "now" (copy time), never the original quiz's createdAt.
    entry.meta.createdAt = new Date().toLocaleString("en-US");
    // Schema consistency (see hasSameLevelCollision's doc comment in
    // user-content-folders.js): keep meta.id in sync with the top-level id
    // buildUserQuizEntry() already sets, so every `q.id || q.meta?.id`
    // fallback reader gets the same answer regardless of which function
    // created this row.
    entry.meta.id = entry.id;
    entry.meta.parentId = null;

    const latestUserContent = JSON.parse(getFromStorage(LIBRARY_KEY, "[]"));
    latestUserContent.push(entry);
    setInStorage(LIBRARY_KEY, JSON.stringify(latestUserContent));

    showNotification(
      "تم النسخ",
      `تم نسخ "${exam.title || exam.id}" إلى محتواي`,
      "success",
    );
    return true;
  } finally {
    copiesInFlight.delete(key);
  }
}

/** Copies a published lesson into the local lessons area in «محتواي». */
export async function copyLessonToUserContent(lesson) {
  const title = lesson?.title || lesson?.id || "درس";
  const key = inFlightKey("lesson", null, title);
  if (copiesInFlight.has(key)) return false;
  copiesInFlight.add(key);
  try {
    const current = JSON.parse(getFromStorage(LIBRARY_KEY, "[]"));
    if (hasSameLevelCollision(current, { type: "lesson", title, parentId: null })) {
      showNotification("موجود بالفعل", "يوجد درس بهذا الاسم في المستوى الرئيسي من محتواي بالفعل.", "warning");
      return false;
    }

    let loaded = lesson?.content?.sections ? lesson : null;
    if (!loaded && isLessonProtected(lesson)) {
      let unlocked = null;
      const password = await requestLessonPassword({
        title,
        submitLabel: "نسخ الدرس",
        verify: async (candidate) => {
          unlocked = await unlockRemoteLesson(lesson.id || lesson.slug, candidate);
          return Boolean(unlocked);
        },
      });
      if (!password || !unlocked) return false;
      loaded = unlocked;
    }

    if (!loaded) {
      const supabase = await ensureSharedSupabaseClient();
      if (!supabase) throw new Error("تعذّر الاتصال بقاعدة البيانات.");
      let query = supabase.from("lesson_public").select("id, slug, title, description, source, content, reader_prefs_default");
      query = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(String(lesson.id || ""))
        ? query.eq("id", lesson.id)
        : query.eq("slug", lesson.slug || lesson.id);
      const { data, error } = await query.maybeSingle();
      if (error) throw error;
      if (!data?.content) throw new Error("تعذّر تحميل محتوى الدرس للنسخ.");
      loaded = data;
    }

    const content = loaded.content || loaded.lesson || lesson.content || {};
    const normalized = normalizeLessonJson({
      title: loaded.title || title,
      description: loaded.description ?? lesson.description ?? "",
      source: loaded.source ?? lesson.source ?? "",
      content,
    });
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const entry = {
      id,
      meta: {
        id,
        type: "lesson",
        title: normalized.title,
        description: normalized.description,
        source: normalized.source,
        parentId: null,
        createdAt: new Date().toLocaleString("en-US"),
        updatedAt: now,
        readerPrefs: loaded.reader_prefs_default || {},
        passwordProtected: false,
        copiedFrom: lesson.id || lesson.slug || null,
      },
      stats: { questionCount: normalized.questionCount, sectionCount: normalized.sections.length },
      lesson: { sections: normalized.sections },
      questions: [],
    };
    current.push(entry);
    if (!setInStorage(LIBRARY_KEY, JSON.stringify(current))) {
      throw new Error("تعذّر حفظ الدرس في محتواي. تحقق من مساحة التخزين.");
    }
    // Refresh the root card's count without rendering either home view:
    // renderUserContentView() pushes /my-content and would take the user
    // away from the lesson/course where they started the copy.
    const { refreshUserContentCard } = await import("./course-count.js");
    refreshUserContentCard();
    showNotification("تم النسخ", `تم نسخ «${normalized.title}» إلى محتواي.`, "success");
    return true;
  } catch (error) {
    console.error("[copy-to-my-content] lesson copy failed:", error);
    showNotification("تعذّر النسخ", error?.message || "تعذّر نسخ الدرس. حاول مرة أخرى.", "error");
    return false;
  } finally {
    copiesInFlight.delete(key);
  }
}

/**
 * Copies a platform notebook (summary from the home manifest, or a full
 * notebook_public row) into the visitor's own «محتواي», including its workspace
 * files / images (copyNotebookToLocal does the file copy). Title collisions are
 * resolved by copyNotebookToLocal ("… (copy)"), so a repeat copy never fails.
 *
 * @returns {Promise<boolean>} true if a new copy was created
 */
export async function copyNotebookToUserContent(notebook) {
  const key = inFlightKey("notebook", null, notebook?.title || notebook?.id || "notebook");
  if (copiesInFlight.has(key)) return false;
  copiesInFlight.add(key);
  try {
    const [{ fetchPlatformNotebookRow }, { rowToNotebook }, { copyNotebookToLocal }] = await Promise.all([
      import("./notebook-actions.js"),
      import("../../shared/notebook-export.js"),
      import("../notebook/notebook-copy.js"),
    ]);
    const row = await fetchPlatformNotebookRow(notebook);
    const nb = rowToNotebook(row);
    await copyNotebookToLocal({ ...nb, sourceKey: `pub_${nb.id}` });
    const { refreshUserContentCard } = await import("./course-count.js");
    refreshUserContentCard();
    showNotification("تم النسخ", `تم نسخ «${nb.title}» إلى محتواي.`, "success");
    return true;
  } catch (error) {
    console.error("[copy-to-my-content] notebook copy failed:", error);
    showNotification("تعذّر النسخ", "تعذّر نسخ الدفتر. تحقق من اتصالك ومن مساحة التخزين ثم حاول مرة أخرى.", "error");
    return false;
  } finally {
    copiesInFlight.delete(key);
  }
}

/**
 * Copies a complete manifest course/folder tree while preserving parentId
 * relationships. Unlike copying leaves individually, this keeps the same
 * hierarchy in the user's local collection.
 */
export async function copyCategoryTreeToUserContent(rootNode, categoryTree, rootKind = "folder") {
  const rootTitle = rootNode?.name || rootNode?.title || "بدون عنوان";
  const key = inFlightKey(rootKind === "course" ? "course" : "folder", null, rootTitle);
  if (copiesInFlight.has(key)) {
    return false;
  }
  copiesInFlight.add(key);

  const userContent = JSON.parse(getFromStorage(LIBRARY_KEY, "[]"));
  const copiedIds = new Map();
  const newEntries = [];
  let rootBlocked = false;
  let anySkipped = false;
  let quizCount = 0;
  // Published YouTube items found per copied folder; resolved after the walk so
  // every playlist's `items` comes from ONE query (see below).
  const youtubeJobs = [];
  const lessonJobs = [];
  const notebookJobs = [];

  async function copyNode(node, parentId = null, forcedKind = null, isQuizNode = false, isRoot = false) {
    const sourceNode = node?.key && categoryTree?.[node.key]
      ? categoryTree[node.key]
      : node;
    const nodeId = sourceNode?.key || sourceNode?.id || sourceNode?.name;
    const title = sourceNode?.name || sourceNode?.title || "بدون عنوان";
    const isQuiz = isQuizNode || (
      Boolean(sourceNode?.dbId || sourceNode?.questionCount != null) &&
      !Array.isArray(sourceNode?.subcategories)
    );

    if (isQuiz) {
      if (hasSameLevelCollision(userContent, { type: "quiz", title, parentId })) {
        anySkipped = true;
        if (isRoot) rootBlocked = true;
        return null;
      }
      let loaded;
      try {
        loaded = await loadFullQuizData({ dbId: sourceNode.dbId || sourceNode.id }, { whenLocked: "cached" });
      } catch (error) {
        console.error("Copy tree failed — could not load quiz data:", error);
        return null;
      }
      const parsed = {
        meta: {
          title: title || loaded.meta?.title || "",
          description: loaded.meta?.description || "",
          source: loaded.meta?.source || "",
          copiedFrom: sourceNode.id,
          parentId,
        },
        stats: loaded.stats || undefined,
        questions: loaded.questions || [],
      };
      const entry = buildUserQuizEntry(crypto.randomUUID(), parsed, title);
      entry.meta.parentId = parentId;
      entry.meta.createdAt = new Date().toLocaleString("en-US");
      // Schema consistency (see hasSameLevelCollision's doc comment in
      // user-content-folders.js) — keep meta.id synced with the top-level
      // id so every `q.id || q.meta?.id` fallback reader agrees.
      entry.meta.id = entry.id;
      userContent.push(entry);
      newEntries.push(entry);
      quizCount += 1;
      return entry.id;
    }

    const nodeType = forcedKind || (node?.kind === "course" ? "course" : "folder");
    if (hasSameLevelCollision(userContent, { type: nodeType, title, parentId })) {
      anySkipped = true;
      if (isRoot) rootBlocked = true;
      return null;
    }

    const copyId = crypto.randomUUID();
    const folderEntry = {
      id: copyId,
      meta: {
        id: copyId,
        title,
        type: nodeType,
        parentId,
        createdAt: new Date().toLocaleString("en-US"),
        copiedFrom: nodeId,
      },
      stats: { questionCount: 0, questionTypes: [] },
      questions: [],
    };
    userContent.push(folderEntry);
    newEntries.push(folderEntry);
    copiedIds.set(nodeId, copyId);

    const childKeys = sourceNode?.subcategories || [];
    for (const childKey of childKeys) {
      const child = typeof childKey === "string" ? categoryTree?.[childKey] : childKey;
      if (child) await copyNode(child, copyId);
    }
    const exams = sourceNode?.exams || sourceNode?.quizzes || [];
    for (const exam of exams) {
      await copyNode({ ...exam, dbId: exam.dbId }, copyId, null, true);
    }
    // Lessons and notebooks also live in their own arrays on the node.
    if (Array.isArray(sourceNode?.lessons) && sourceNode.lessons.length) lessonJobs.push({ items: sourceNode.lessons, parentId: copyId });
    if (Array.isArray(sourceNode?.notebooks) && sourceNode.notebooks.length) notebookJobs.push({ items: sourceNode.notebooks, parentId: copyId });
    // YouTube items live in their own array on the node, not in subcategories/exams.
    if (Array.isArray(sourceNode?.youtube) && sourceNode.youtube.length) {
      youtubeJobs.push({ items: sourceNode.youtube, parentId: copyId });
    }
    return copyId;
  }

  try {
    await copyNode(rootNode, null, rootKind, false, true);

    let videoCount = 0;
    let playlistCount = 0;
    let youtubeFailed = 0;
    if (youtubeJobs.length && !rootBlocked) {
      const playlistItemsById = new Map();
      const ids = playlistRowIds(youtubeJobs.flatMap((job) => job.items));
      if (ids.length) {
        try {
          const supabase = await ensureSharedSupabaseClient();
          const { data, error } = await supabase.from("youtube_public").select("id, items").in("id", ids);
          if (error) throw error;
          for (const row of data || []) playlistItemsById.set(row.id, Array.isArray(row.items) ? row.items : []);
        } catch (error) {
          // Videos still copy; playlists without items are counted as failed below.
          console.error("Copy tree — could not load playlist items:", error);
        }
      }
      for (const job of youtubeJobs) {
        const plan = planYoutubeCopy({ items: job.items, parentId: job.parentId, existing: userContent, playlistItemsById });
        for (const entry of plan.entries) {
          userContent.push(entry);
          newEntries.push(entry);
        }
        videoCount += plan.videos;
        playlistCount += plan.playlists;
        youtubeFailed += plan.failed;
        if (plan.skipped) anySkipped = true;
      }
    }

    let lessonCount = 0;
    let lessonFailed = 0;
    if (lessonJobs.length && !rootBlocked) {
      const loadedById = new Map();
      const allLessons = lessonJobs.flatMap((job) => job.items).filter((l) => !l.passwordProtected);
      const ids = [...new Set(allLessons.map((l) => l.id).filter(Boolean))];
      if (ids.length) {
        try {
          const supabase = await ensureSharedSupabaseClient();
          const { data, error } = await supabase
            .from("lesson_public")
            .select("id, slug, title, description, source, content, reader_prefs_default")
            .in("id", ids);
          if (error) throw error;
          for (const row of data || []) loadedById.set(row.id, row);
        } catch (error) {
          console.error("Copy tree — could not load lessons:", error);
        }
      }
      for (const job of lessonJobs) {
        for (const lesson of job.items) {
          const title = lesson.title || "درس";
          if (hasSameLevelCollision(userContent, { type: "lesson", title, parentId: job.parentId })) { anySkipped = true; continue; }
          const loaded = loadedById.get(lesson.id);
          if (lesson.passwordProtected || !loaded?.content) { lessonFailed += 1; continue; } // protected lessons need their own password prompt
          try {
            const normalized = normalizeLessonJson({
              title: loaded.title || title,
              description: loaded.description ?? lesson.description ?? "",
              source: loaded.source ?? lesson.source ?? "",
              content: loaded.content,
            });
            const id = crypto.randomUUID();
            const entry = {
              id,
              meta: {
                id, type: "lesson", title: normalized.title, description: normalized.description, source: normalized.source,
                parentId: job.parentId, createdAt: new Date().toLocaleString("en-US"), updatedAt: new Date().toISOString(),
                readerPrefs: loaded.reader_prefs_default || {}, passwordProtected: false, copiedFrom: lesson.id || null,
              },
              stats: { questionCount: normalized.questionCount, sectionCount: normalized.sections.length },
              lesson: { sections: normalized.sections },
              questions: [],
            };
            userContent.push(entry);
            newEntries.push(entry);
            lessonCount += 1;
          } catch (error) {
            console.warn("Copy tree — lesson skipped:", lesson.id, error?.message);
            lessonFailed += 1;
          }
        }
      }
    }

    const latestUserContent = JSON.parse(getFromStorage(LIBRARY_KEY, "[]"));
    setInStorage(
      LIBRARY_KEY,
      JSON.stringify(latestUserContent.concat(newEntries)),
    );

    // Notebooks go in after the folders are saved: copyNotebookToLocal writes
    // localStorage itself (and also copies the workspace files).
    let notebookCount = 0;
    let notebookFailed = 0;
    if (notebookJobs.length && !rootBlocked) {
      const [{ fetchPlatformNotebookRow }, { rowToNotebook }, { copyNotebookToLocal }] = await Promise.all([
        import("./notebook-actions.js"),
        import("../../shared/notebook-export.js"),
        import("../notebook/notebook-copy.js"),
      ]);
      for (const job of notebookJobs) {
        for (const notebook of job.items) {
          try {
            const nb = rowToNotebook(await fetchPlatformNotebookRow(notebook));
            await copyNotebookToLocal({ ...nb, sourceKey: `pub_${nb.id}`, parentId: job.parentId });
            notebookCount += 1;
          } catch (error) {
            console.warn("Copy tree — notebook skipped:", notebook?.id, error?.message);
            notebookFailed += 1;
          }
        }
      }
    }

    if (rootBlocked) {
      showNotification(
        "موجود بالفعل",
        "يوجد عنصر بنفس الاسم والنوع في هذا المستوى من محتواي بالفعل.",
        "warning",
      );
      return false;
    }
    if (videoCount || playlistCount || lessonCount || notebookCount) {
      const { refreshUserContentCard } = await import("./course-count.js");
      refreshUserContentCard();
    }
    const counts = describeCopyCounts({ quizzes: quizCount, lessons: lessonCount, notebooks: notebookCount, videos: videoCount, playlists: playlistCount });
    const countsLine = counts ? ` (${counts})` : "";
    const otherFailed = youtubeFailed + lessonFailed + notebookFailed;
    if (otherFailed) {
      showNotification(
        "تم النسخ جزئياً",
        `تم نسخ الشجرة${countsLine}، لكن تعذّر نسخ ${otherFailed} عنصر (دروس محمية بكلمة مرور أو تعذّر التحميل). انسخها منفردة.`,
        "warning",
      );
      return true;
    }
    if (anySkipped) {
      showNotification(
        "تم النسخ جزئياً",
        `تم نسخ الشجرة${countsLine}، لكن بعض العناصر تم تخطيها لوجود عنصر مطابق في نفس المستوى بالفعل.`,
        "warning",
      );
      return true;
    }
    showNotification("تم النسخ", `تم نسخ الشجرة كاملة مع الحفاظ على ترتيب المجلدات${countsLine}.`, "success");
    return true;
  } finally {
    copiesInFlight.delete(key);
  }
}
