// "الأجهزة المتصلة": the admin's signed-in devices, with sign-out for one device or
// all the others. Admins only; the card is not created for anyone else.
import { getToken, getAdminRoleInfo, fullSignOut } from "../../shared/adminAuth.js";
import { ensureSharedSupabaseClient } from "../../shared/supabaseClientRegistry.js";
import { showNotification } from "../../components/notifications/notifications.js";

async function api(body) {
  const res = await fetch("/api/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${getToken()}` },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

const fmt = (iso) => (iso ? new Date(iso).toLocaleString("ar", { dateStyle: "medium", timeStyle: "short" }) : "—");

// /settings#devices (the "new device" notification link): the card is created after the page
// loads, so the browser's own anchor scroll finds nothing. Scroll to it here, now and on
// later hash changes. Only the plain "#devices" hash is recognised.
function scrollToDevicesIfRequested() {
  if (location.hash !== "#devices") return;
  const card = document.getElementById("devicesCard");
  if (!card) return;
  const reduced = document.documentElement.getAttribute("data-motion") === "reduced";
  card.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
  const heading = card.querySelector("#devices-heading");
  if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
}
window.addEventListener("hashchange", scrollToDevicesIfRequested);

export function initDevicesCard(parent) {
  if (!parent || !getAdminRoleInfo() || document.getElementById("devicesCard")) return;
  const card = document.createElement("section");
  card.id = "devicesCard";
  card.className = "settings-card";
  card.setAttribute("aria-labelledby", "devices-heading");
  card.innerHTML = '<h2 id="devices-heading">الأجهزة المتصلة</h2><div class="devices-list" id="devicesList"></div><button type="button" class="devices-others" id="devicesOthers">تسجيل الخروج من كل الأجهزة الأخرى</button>';
  parent.append(card);
  scrollToDevicesIfRequested();
  const list = card.querySelector("#devicesList");
  const othersBtn = card.querySelector("#devicesOthers");

  async function load() {
    try {
      const { sessions } = await api({ action: "sessions" });
      list.replaceChildren(...sessions.map((s) => {
        const row = document.createElement("div");
        row.className = "devices-row";
        const info = document.createElement("div");
        const name = document.createElement("strong");
        name.textContent = s.label + (s.current ? " (هذا الجهاز)" : "");
        const meta = document.createElement("div");
        meta.className = "devices-meta";
        meta.textContent = `تسجيل الدخول: ${fmt(s.createdAt)} · آخر نشاط: ${fmt(s.lastSeenAt)}`;
        info.append(name, meta);
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "devices-signout";
        btn.textContent = s.current ? "تسجيل الخروج" : "إنهاء الجلسة";
        btn.addEventListener("click", async () => {
          btn.disabled = true;
          try {
            if (s.current) {
              await fullSignOut(await ensureSharedSupabaseClient());
              window.location.reload();
              return;
            }
            await api({ action: "revoke", jti: s.id });
            await load();
          } catch (err) {
            showNotification("تعذّر تنفيذ العملية", err.message, "error", 5);
            btn.disabled = false;
          }
        });
        row.append(info, btn);
        return row;
      }));
      othersBtn.hidden = sessions.length < 2;
    } catch (err) {
      list.textContent = "تعذّر تحميل الأجهزة.";
    }
  }

  othersBtn.addEventListener("click", async () => {
    othersBtn.disabled = true;
    try {
      const client = await ensureSharedSupabaseClient();
      const supabaseToken = (await client?.auth.getSession())?.data?.session?.access_token;
      await api({ action: "revokeOthers", supabaseToken });
      showNotification("تم", "تم تسجيل الخروج من الأجهزة الأخرى.", "success", 4);
      await load();
    } catch (err) {
      showNotification("تعذّر تنفيذ العملية", err.message, "error", 5);
    } finally {
      othersBtn.disabled = false;
    }
  });
  load();
}
