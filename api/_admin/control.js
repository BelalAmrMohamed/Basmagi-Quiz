// Developer-only admin/college/request management handlers (formerly admin-control).
import { applyCors, requireAdminLive, handleAuthError } from "../_middleware.js";
import { removeAdminAndSessions } from "../_sessions.js";
import { makeClient, envGuard } from "../_supabase.js";
import { pushNotification } from "../_notifications.js";
import { auditAs, getOwnerEmails, normalizeCollegeName } from "./shared.js";

export async function handleControlGet(req, res, payload, supabase) {
  const { data: admins, error: adminsError } = await supabase
    .from("admin_users")
    .select("id, email, created_at, added_by, allowed_scopes")
    .order("created_at", { ascending: false });

  if (adminsError) {
    return res.status(500).json({ error: "Failed to fetch data" });
  }

  // Latest activity per admin: ONE grouped read of admin_sessions.last_seen_at (maintained by
  // touchSession, at most one write per device every 5 minutes), no per-admin queries and no
  // new write on any request. `null` = the lookup failed, so the UI shows nothing instead of
  // claiming "never signed in".
  let lastSeen = null;
  try {
    const { data: seenRows, error: seenError } = await supabase.rpc("admin_last_seen");
    if (seenError) throw seenError;
    lastSeen = new Map((seenRows || []).map((r) => [String(r.admin_email || "").toLowerCase(), r.last_seen_at]));
  } catch (err) {
    console.error("[admin] last-seen lookup failed (ignored):", err?.message || err);
  }

  // Platform stats — quiz & category counts from the quizzes table.
  const { count: quizCount } = await supabase
    .from("quizzes")
    .select("id", { count: "exact", head: true });

  const { data: catData } = await supabase.from("quizzes").select("category");

  const uniqueCategories = new Set((catData || []).map((r) => r.category));

  const { data: colleges, error: collegesError } = await supabase
    .from("colleges")
    .select("id, education_type, name, normalized_name, year_count, terms, is_active")
    .order("education_type", { ascending: true })
    .order("name", { ascending: true });

  if (collegesError) {
    return res.status(500).json({ error: "Failed to fetch colleges" });
  }

  const { data: adminRequests, error: requestsError } = await supabase
    .from("admin_requests")
    .select("id, email, full_name, college, reason, notes, status, created_at, reviewed_by, reviewed_at")
    .order("created_at", { ascending: false });

  if (requestsError) console.error("[admin] Failed to fetch admin requests:", requestsError.message);

  return res.status(200).json({
    admins: (admins || []).map((a) => ({
      ...a,
      last_active_at: lastSeen ? lastSeen.get(String(a.email || "").toLowerCase()) || null : null,
    })),
    lastActiveAvailable: lastSeen !== null,
    colleges: colleges || [],
    adminRequests: adminRequests || [],
    platformStats: {
      totalQuizzes: quizCount ?? 0,
      totalCategories: uniqueCategories.size,
      totalAdmins: (admins || []).length,
      ownerEmail: payload.email,
    },
  });
}

export async function handleControlPost(req, res, payload, supabase) {
  const { action } = req.body;

  if (action === "add_admin") {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: "Email is required" });

    const { data, error } = await supabase
      .from("admin_users")
      .insert([{ email: email.toLowerCase(), added_by: payload.email }])
      .select()
      .single();

    if (error) {
      if (error.code === "23505") {
        return res.status(400).json({ error: "Admin already exists" });
      }
      return res.status(500).json({ error: "Failed to add admin" });
    }

    await auditAs(supabase, payload, { action: "admin_add", target: data?.email || email.toLowerCase() });
    return res.status(200).json({ admin: data });
  }

  if (action === "remove_admin") {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: "Email is required" });

    // Ends the admin's sessions BEFORE deleting the row (their JWT keeps role "admin" until it
    // expires; withFreshScopes only drops scopes). See removeAdminAndSessions in _sessions.js.
    const removed = await removeAdminAndSessions(supabase, email);
    if (!removed.ok) {
      console.error("[admin] remove_admin failed at", removed.stage, removed.error?.message || removed.error);
      return res.status(500).json({
        error: removed.stage === "revoke" ? "Failed to end the admin's sessions" : "Failed to remove admin",
      });
    }

    await auditAs(supabase, payload, { action: "admin_remove", target: String(email).toLowerCase() });
    return res.status(200).json({ success: true });
  }

  if (action === "update_scopes") {
    const { email, scopes } = req.body;
    if (!email || !Array.isArray(scopes)) {
      return res
        .status(400)
        .json({ error: "Email and valid scopes array are required" });
    }

    // The value before the change, for the audit log (a failed read only loses the "before").
    let before;
    try {
      const { data: prev } = await supabase
        .from("admin_users")
        .select("allowed_scopes")
        .eq("email", email.toLowerCase())
        .maybeSingle();
      before = prev ? prev.allowed_scopes ?? null : undefined;
    } catch {
      before = undefined;
    }

    const { data, error } = await supabase
      .from("admin_users")
      .update({ allowed_scopes: scopes })
      .eq("email", email.toLowerCase())
      .select("allowed_scopes")
      .single();

    if (error) {
      return res.status(500).json({ error: "Failed to update admin scopes" });
    }

    await auditAs(supabase, payload, {
      action: "admin_scopes_change",
      target: email.toLowerCase(),
      // null = "every scope" (the column default); undefined (unknown) is dropped from the JSON.
      meta: { before, after: data.allowed_scopes ?? null },
    });
    return res.status(200).json({ success: true, allowed_scopes: data.allowed_scopes });
  }

  if (action === "save_college") {
    const { id, name, education_type = "University", year_count, terms, is_active = true } = req.body;
    const cleanName = String(name || "").trim().replace(/\s+/g, " ");
    const years = Number(year_count);
    const cleanTerms = Array.isArray(terms) ? terms.map(Number).filter(Number.isInteger) : [];

    if (!cleanName || !/^(University|Primary|Middle|High)$/.test(education_type)) {
      return res.status(400).json({ error: "Invalid college data" });
    }
    if (!Number.isInteger(years) || years < 1 || years > 12) {
      return res.status(400).json({ error: "Year count must be between 1 and 12" });
    }
    if (!cleanTerms.length || cleanTerms.some((term) => term < 1 || term > 4)) {
      return res.status(400).json({ error: "Select at least one valid term" });
    }

    const values = {
      name: cleanName,
      normalized_name: normalizeCollegeName(cleanName),
      education_type,
      year_count: years,
      terms: [...new Set(cleanTerms)].sort((a, b) => a - b),
      is_active: Boolean(is_active),
      updated_at: new Date().toISOString(),
    };
    const query = id
      ? supabase.from("colleges").update(values).eq("id", id)
      // payload.sub was never a real JWT claim (see api/auth.js's jwt.sign()
      // call — no `sub` field is ever set), so this always inserted
      // created_by: null. payload.id (admin_users.id, added to the JWT
      // alongside the college-management actions above) is the field that
      // actually carries this.
      : supabase.from("colleges").insert({ ...values, created_by: payload.id || null });
    const { data, error } = await query
      .select("id, education_type, name, normalized_name, year_count, terms, is_active")
      .single();

    if (error) {
      if (error.code === "23505") return res.status(400).json({ error: "A college with this name already exists" });
      return res.status(500).json({ error: "Failed to save college" });
    }
    return res.status(200).json({ college: data });
  }

  if (action === "delete_college") {
    const { id } = req.body;
    if (!id) return res.status(400).json({ error: "College ID is required" });
    const { error } = await supabase
      .from("colleges")
      .update({ is_active: false, updated_at: new Date().toISOString() })
      .eq("id", id);
    if (error) return res.status(500).json({ error: "Failed to deactivate college" });
    return res.status(200).json({ success: true });
  }

  if (action === "approve_admin_request") {
    const { requestId, scopes } = req.body;
    if (!requestId) return res.status(400).json({ error: "Request ID is required" });

    const { data: request } = await supabase
      .from("admin_requests")
      .select("email, full_name, status")
      .eq("id", requestId)
      .maybeSingle();
    if (!request) return res.status(404).json({ error: "Request not found" });
    if (request.status !== "pending") return res.status(400).json({ error: "Request already reviewed" });

    const { error: insertErr } = await supabase
      .from("admin_users")
      .insert([{
        email: request.email,
        added_by: payload.email,
        display_name: request.full_name,
        allowed_scopes: scopes || ["Primary", "Middle", "High", "University", "Featured"],
      }]);
    if (insertErr) {
      if (insertErr.code === "23505") {
        return res.status(400).json({ error: "Admin already exists" });
      }
      return res.status(500).json({ error: "Failed to add admin" });
    }

    await supabase.from("admin_requests").update({
      status: "approved",
      reviewed_by: payload.email,
      reviewed_at: new Date().toISOString(),
    }).eq("id", requestId);

    return res.status(200).json({ success: true });
  }

  if (action === "reject_admin_request") {
    const { requestId } = req.body;
    if (!requestId) return res.status(400).json({ error: "Request ID is required" });

    const { error } = await supabase.from("admin_requests").update({
      status: "rejected",
      reviewed_by: payload.email,
      reviewed_at: new Date().toISOString(),
    }).eq("id", requestId);
    if (error) return res.status(500).json({ error: "Failed to reject request" });

    return res.status(200).json({ success: true });
  }

  if (action === "delete_admin_request") {
    const { requestId } = req.body;
    if (!requestId) return res.status(400).json({ error: "Request ID is required" });

    const { error } = await supabase.from("admin_requests").delete().eq("id", requestId);
    if (error) return res.status(500).json({ error: "Failed to delete request" });

    return res.status(200).json({ success: true });
  }

  return res.status(400).json({ error: "Invalid action" });
}

export async function handleControl(req, res) {
  applyCors(req, res);

  if (req.method === "OPTIONS") return res.status(200).end();

  let payload;
  try {
    payload = await requireAdminLive(req);
  } catch (err) {
    if (handleAuthError(err, res)) return;
    return res.status(500).json({ error: "Internal server error" });
  }

  // Only developers can access this API.
  if (!payload.isOwner) {
    return res.status(403).json({ error: "You do not have owner privileges" });
  }

  if (envGuard(res)) return;
  const supabase = makeClient("service");

  if (req.method === "GET") return handleControlGet(req, res, payload, supabase);
  if (req.method === "POST") return handleControlPost(req, res, payload, supabase);

  return res.status(405).json({ error: "Method not allowed" });
}

async function notifyDevelopersOfAdminRequest(supabase, fullName, college) {
  try {
    const owners = getOwnerEmails();
    if (!owners.length) return;
    const { data } = await supabase.from("admin_users").select("id, email");
    const devs = (data || []).filter((r) => r.email && owners.includes(r.email.trim().toLowerCase()));
    await Promise.all(
      devs.map((d) =>
        pushNotification(supabase, d.id, {
          type: "admin_request",
          title: "طلب انضمام جديد كمشرف",
          body: college ? `${fullName} — ${college}` : fullName,
          href: "/control",
          meta: { name: fullName, college },
          groupKey: "admin_request",
        }),
      ),
    );
  } catch (e) {
    console.error("[admin] request notification failed:", e?.message || e);
  }
}

export async function handleAdminRequest(req, res) {
  applyCors(req, res);
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const { email, fullName, college, reason, notes } = req.body || {};

  if (!email || typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    return res.status(400).json({ error: "يرجى إدخال بريد إلكتروني صالح" });
  }
  if (!fullName || typeof fullName !== "string" || fullName.trim().length < 1 || fullName.trim().length > 100) {
    return res.status(400).json({ error: "يرجى إدخال الاسم الكامل (1-100 حرف)" });
  }
  if (!reason || typeof reason !== "string" || reason.trim().length < 10 || reason.trim().length > 1000) {
    return res.status(400).json({ error: "يرجى كتابة سبب الطلب (10-1000 حرف)" });
  }
  if (college && (typeof college !== "string" || college.trim().length > 200)) {
    return res.status(400).json({ error: "اسم الكلية/المرحلة طويل جداً (الحد الأقصى 200 حرف)" });
  }
  if (notes && (typeof notes !== "string" || notes.trim().length > 500)) {
    return res.status(400).json({ error: "الملاحظات طويلة جداً (الحد الأقصى 500 حرف)" });
  }

  const normalizedEmail = email.trim().toLowerCase();

  if (envGuard(res)) return;
  const supabase = makeClient("service");

  // Check if already an admin
  const { data: existingAdmin } = await supabase
    .from("admin_users")
    .select("id")
    .eq("email", normalizedEmail)
    .maybeSingle();
  if (existingAdmin) {
    return res.status(400).json({ error: "هذا البريد الإلكتروني مسجل بالفعل كمشرف" });
  }

  // Check for existing pending request
  const { data: existingRequest } = await supabase
    .from("admin_requests")
    .select("id")
    .eq("email", normalizedEmail)
    .eq("status", "pending")
    .maybeSingle();
  if (existingRequest) {
    return res.status(400).json({ error: "يوجد طلب انضمام معلّق بالفعل لهذا البريد الإلكتروني" });
  }

  const { error } = await supabase.from("admin_requests").insert({
    email: normalizedEmail,
    full_name: fullName.trim(),
    college: college ? college.trim() : null,
    reason: reason.trim(),
    notes: notes ? notes.trim() : null,
  });

  if (error) {
    console.error("[admin] Failed to insert admin request:", error.message);
    return res.status(500).json({ error: "فشل في تقديم الطلب. حاول مرة أخرى لاحقاً." });
  }

  await notifyDevelopersOfAdminRequest(supabase, fullName.trim(), college ? college.trim() : "");

  return res.status(200).json({ success: true });
}

