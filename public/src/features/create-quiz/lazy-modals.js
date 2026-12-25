// public/src/features/create-quiz/lazy-modals.js
// Lazily injects create-quiz.html's closed modal dialogs (#statsModal,
// #previewModal, #importModal) into the DOM only when first opened, keeping
// the initial HTML shell (~12 KB) and DOM node count smaller.

const MODAL_TEMPLATES = {
  statsModal: `
    <div id="statsModal" class="modal-overlay" style="display: none;" role="dialog" aria-labelledby="statsModalTitle"
        aria-modal="true">
        <div class="modal-card">
            <div class="modal-header">
                <h2 id="statsModalTitle"><svg xmlns="http://www.w3.org/2000/svg" class="page-data-lucide"
                        viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
                        stroke-linejoin="round"
                        class="lucide lucide-chart-no-axes-column-icon lucide-chart-no-axes-column">
                        <path d="M5 21v-6" />
                        <path d="M12 21V3" />
                        <path d="M19 21V9" />
                    </svg> إحصائيات الامتحان</h2>
                <button class="close-btn" onclick="closeStatsModal()" aria-label="إغلاق الإحصائيات"><svg
                        xmlns="http://www.w3.org/2000/svg" class="page-data-lucide" viewBox="0 0 24 24" fill="none"
                        stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
                        class="lucide lucide-x-icon lucide-x">
                        <path d="M18 6 6 18" />
                        <path d="m6 6 12 12" />
                    </svg></button>
            </div>
            <div class="modal-body">
                <div class="stats-grid">
                    <div class="stat-item">
                        <span class="stat-label">عدد الأسئلة</span>
                        <span class="stat-value" id="statQuestions">0</span>
                    </div>
                    <div class="stat-item">
                        <span class="stat-label">أسئلة مع صور</span>
                        <span class="stat-value" id="statImages">0</span>
                    </div>
                    <div class="stat-item">
                        <span class="stat-label">أسئلة مع شرح</span>
                        <span class="stat-value" id="statExplanations">0</span>
                    </div>
                    <div class="stat-item">
                        <span class="stat-label">متوسط الخيارات</span>
                        <span class="stat-value" id="statAvgOptions">0</span>
                    </div>
                </div>
            </div>
        </div>
    </div>`,

  previewModal: `
    <div id="previewModal" class="modal-overlay" style="display: none;" role="dialog" aria-labelledby="previewTitle"
        aria-modal="true">
        <div class="modal-card preview-modal">
            <div class="modal-header">
                <h2 id="previewTitle"><svg xmlns="http://www.w3.org/2000/svg" class="page-data-lucide"
                        viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
                        stroke-linejoin="round" class="lucide lucide-eye-icon lucide-eye">
                        <path
                            d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
                        <circle cx="12" cy="12" r="3" />
                    </svg> معاينة الامتحان</h2>
                <button class="close-btn" onclick="closePreview()" aria-label="إغلاق المعاينة"><svg
                        xmlns="http://www.w3.org/2000/svg" class="page-data-lucide" viewBox="0 0 24 24" fill="none"
                        stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
                        class="lucide lucide-x-icon lucide-x">
                        <path d="M18 6 6 18" />
                        <path d="m6 6 12 12" />
                    </svg></button>
            </div>
            <div id="previewContent" class="preview-content ltr"></div>
        </div>
    </div>`,

  importModal: `
    <div id="importModal" class="modal-overlay" style="display: none;" role="dialog" aria-labelledby="importTitle"
        aria-modal="true">
        <div class="modal-card">
            <div class="modal-header">
                <h2 id="importTitle"><svg xmlns="http://www.w3.org/2000/svg" class="page-data-lucide"
                        viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
                        stroke-linejoin="round" class="lucide lucide-upload-icon lucide-upload">
                        <path d="M12 3v12" />
                        <path d="m17 8-5-5-5 5" />
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                    </svg> استيراد أسئلة</h2>
                <button class="close-btn" onclick="closeImportModal()" aria-label="إغلاق"><svg
                        xmlns="http://www.w3.org/2000/svg" class="page-data-lucide" viewBox="0 0 24 24" fill="none"
                        stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
                        class="lucide lucide-x-icon lucide-x">
                        <path d="M18 6 6 18" />
                        <path d="m6 6 12 12" />
                    </svg></button>
            </div>
            <div class="modal-body">
                <div id="importDropzone" class="import-dropzone">
                    <svg xmlns="http://www.w3.org/2000/svg" style="width:32px;height:32px;opacity:0.5;"
                        viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
                        stroke-linejoin="round" class="lucide lucide-file-up-icon lucide-file-up">
                        <path
                            d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" />
                        <path d="M14 2v5a1 1 0 0 0 1 1h5" />
                        <path d="M12 12v6" />
                        <path d="m15 15-3-3-3 3" />
                    </svg>
                    <p>اسحب وأفلت ملفات JSON هنا</p>
                    <label for="importFileInput" class="btn btn-secondary" style="cursor:pointer;margin-top:8px;">
                        أو اختر ملفات
                    </label>
                    <input type="file" id="importFileInput" accept=".json,application/json" multiple
                        style="display:none;">
                    <p id="importFileLabel" class="import-file-label">لم يتم اختيار أي ملف</p>
                </div>

                <p style="font-weight:600;margin:16px 0 6px;">أو الصق المحتوى:</p>
                <p style="font-size:0.82rem;color:var(--color-text-secondary);margin-bottom:8px;">
                    يدعم: JSON فقط ({ "questions": [...] })
                </p>
                <textarea id="importTextarea" rows="7" placeholder='{
  "questions": [
    {
      "q": "«إنَّ مستشارِي الغدِ مُهيَّؤون لِحمْلِ الأمانةِ.»\\n\\nعند وضع الفعل (عسى) بدلاً من الحرف الناسخ (إنّ)، تصبح الجملة الصحيحة:",
      "explanation": "الفعل (عسى) من أفعال الرجاء يعمل عمل كان برفع الاسم ونصب الخبر، ويشترط في خبره أن يكون جملة فعلية فعلها مضارع ويكثر اقترانها بـ (أن). وبناءً عليه: اسم عسى مرفوع وعلامة رفعه الواو لأنه جمع مذكر سالم وحذفت النون للإضافة فيصبح (مستشارو)، والخبر المقترن بأن الناصبة يصبح الفعل المضارع بعده منصوبًا بحذف النون (أن يُهيَّؤوا).",
      "options": [
        "عسى مستشاري الغدِ أنْ يُهيَّؤوا لِحملِ الأمانةِ.",
        "عسى مستشارو الغدِ مُهيَّئين لِحملِ الأمانةِ.",
        "عسى مستشارو الغدِ أنْ يُهيَّؤوا لِحملِ الأمانةِ.",
        "عسى مستشارو الغدِ يُهيَّؤون لِحملِ الأمانةِ."
      ],
      "correct": 2
    },
    {
      "q": "«من أخلص في عمله، نال تقدير مجتمعه.»\\n\\nصُغ من الجملة السابقة أسلوب شرط مستخدمًا (مَنْ) الشرطية الجازمة، مع جعل فعل جواب الشرط مقترنًا بالفاء، واضبط الفعلين بالشكل.",
      "explanation": "عند تحويل أسلوب الشرط للمضارع الجازم، يُجزم فعل الشرط بالسكون لأنه صحيح الآخر. واقتران جواب الشرط بالفاء يستوجب وجود مسوغ (اسمية طلبية وبجامد وبما وقد وبلن وبالتنفيس)، وعند اختيار السين أو سوف يرتفع المضارع بعدها وتصبح الجملة في محل جزم.",
      "answer": "الصياغة الصحيحة للأسلوب هي:\\n**«مَنْ يُخْلِصْ في عمله، فَسَيَنَالُ تقدير مجتمعه.»** (أو: فَقَدْ يَنَالُ / فَسَوْفَ يَنَالُ)\\n\\n**ضبط الفعلين بالشكل:**\\n1. **يُخْلِصْ:** فعل مضارع مجزوم (فعل الشرط) وعلامة جزمه السكون.\\n2. **يَنَالُ:** فعل مضارع مرفوع وعلامة رفعه الضمة الظاهرة، لأن اقتران جواب الشرط بالفاء ودخول السين/سوف يمنع الجزم المباشر عن الفعل، وتصبح الجملة الفعلية بأكملها (فسينال...) في محل جزم جواب الشرط."
    }
  ]
}' aria-label="محتوى الأسئلة للاستيراد"></textarea>
            </div>
            <div class="modal-footer">
                <button class="btn btn-primary" onclick="processImport()"><svg xmlns="http://www.w3.org/2000/svg"
                        class="page-data-lucide" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
                        stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-upload-icon lucide-upload">
                        <path d="M12 3v12" />
                        <path d="m17 8-5-5-5 5" />
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                    </svg> استيراد</button>
                <button class="btn btn-secondary" onclick="closeImportModal()">إلغاء</button>
            </div>
        </div>
    </div>`,
};

export function ensureCreateQuizModal(id) {
  let modal = document.getElementById(id);
  if (modal) return modal;
  const tpl = MODAL_TEMPLATES[id];
  if (!tpl) return null;
  document.body.insertAdjacentHTML("beforeend", tpl);
  modal = document.getElementById(id);
  if (id === "importModal" && modal) {
    const fileInput = modal.querySelector("#importFileInput");
    const fileLabel = modal.querySelector("#importFileLabel");
    if (fileInput && fileLabel) {
      fileInput.addEventListener("change", () => {
        const names = Array.from(fileInput.files || []).map((f) => f.name).join(", ");
        fileLabel.textContent = names || "لم يتم اختيار أي ملف";
      });
    }
  }
  return modal;
}
