// =============================================================================
// api/_siteSettings.js
// Developer-only site settings and event counts for /control (routed through api/admin.js,
// so no new Vercel function).
//
//   site-settings-get   -> { countdown }
//   site-settings-save  -> { countdown: { show, date } }
//   site-events-list    -> { days, events: [{ name, count }] }   last 30 days, summed
// =============================================================================
import { recordAudit } from "./_audit.js";
import { COUNTDOWN_KEY, DEFAULT_COUNTDOWN, cleanCountdown } from "../public/src/shared/exam-countdown.js";

export const SITE_SETTINGS_ACTIONS = new Set(["site-settings-get", "site-settings-save", "site-events-list"]);
const EVENT_DAYS = 30;

export async function handleSiteSettingsAction(req, res, action, adminId, supabase, payload) {
  if (!payload?.isOwner) return res.status(403).json({ error: "هذه الصلاحية للمطوّر فقط." });
  try {
    if (action === "site-settings-get") {
      const { data, error } = await supabase.from("site_settings").select("value").eq("key", COUNTDOWN_KEY).maybeSingle();
      if (error) throw error;
      return res.status(200).json({ countdown: cleanCountdown(data?.value) || DEFAULT_COUNTDOWN });
    }

    if (action === "site-settings-save") {
      const countdown = cleanCountdown(req.body?.countdown);
      if (!countdown) return res.status(400).json({ error: "تاريخ الفاينال غير صالح." });
      const { error } = await supabase
        .from("site_settings")
        .upsert({ key: COUNTDOWN_KEY, value: countdown, updated_at: new Date().toISOString() });
      if (error) throw error;
      await recordAudit(supabase, { actorEmail: payload.email, actorAdminId: adminId, action: "site_settings_change", target: COUNTDOWN_KEY, meta: countdown });
      return res.status(200).json({ countdown });
    }

    const since = new Date(Date.now() - (EVENT_DAYS - 1) * 864e5).toISOString().slice(0, 10);
    const { data, error } = await supabase.from("analytics_events").select("name, count").gte("day", since).limit(5000);
    if (error) throw error;
    const totals = new Map();
    for (const row of data || []) totals.set(row.name, (totals.get(row.name) || 0) + Number(row.count || 0));
    const events = [...totals].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
    return res.status(200).json({ days: EVENT_DAYS, events });
  } catch (err) {
    console.error(`[site-settings] ${action} failed:`, err?.message || err);
    return res.status(500).json({ error: "تعذر تنفيذ العملية." });
  }
}
