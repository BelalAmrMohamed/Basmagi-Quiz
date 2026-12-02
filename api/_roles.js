// Single source of truth for "is this email a developer/owner" (DEVELOPERS_EMAILS).
// Used by admin.js, auth.js and render-profile.js so the parsing never drifts.
export function getDeveloperEmails() {
  return (process.env.DEVELOPERS_EMAILS || "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

export function isDeveloperEmail(email) {
  return !!email && getDeveloperEmails().includes(String(email).trim().toLowerCase());
}
