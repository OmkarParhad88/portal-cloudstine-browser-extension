// Shared helpers for the popup and the background worker.

export const PORTAL = "https://portal.cloudstine.com";
export const COMPANY_TZ = "Asia/Kolkata";
const INDIA_ZONES = new Set(["Asia/Kolkata", "Asia/Calcutta"]);
export const MAX_CLOCK_SKEW_SECONDS = 120;

/* ── Auth: reuse the browser's portal login (NextAuth cookie) ─────────────────────────────── */

/** Returns { user, accessToken } or null when the user isn't signed in to the portal. */
export async function getSession() {
  try {
    const res = await fetch(`${PORTAL}/api/auth/session`, { credentials: "include", cache: "no-store" });
    if (!res.ok) return null;
    const data = await res.json();
    return data && data.accessToken && data.user ? data : null;
  } catch {
    return null;
  }
}

/** Calls the portal API with the session's token. Throws Error(message) on failure. */
export async function api(path, session, { method = "GET", body } = {}) {
  const res = await fetch(`${PORTAL}/srv${path}`, {
    method,
    cache: "no-store",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.accessToken}` },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (res.status === 401) throw Object.assign(new Error("Session expired"), { code: 401 });
  if (!res.ok) throw new Error(data?.message || `HTTP ${res.status}`);
  return data;
}

/* ── India (company) date/time helpers ────────────────────────────────────────────────────── */

export function istParts(date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: COMPANY_TZ, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hour12: false, weekday: "short",
    }).formatToParts(date).map((p) => [p.type, p.value]),
  );
  return {
    ymd: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    weekday: parts.weekday, // Mon..Sun
  };
}

export const isWeekend = (weekday) => weekday === "Sat" || weekday === "Sun";

/* ── Data the popup / badge needs ─────────────────────────────────────────────────────────── */

export async function loadToday(session) {
  const [attendance, sheets] = await Promise.all([
    api("/attendance/today", session),
    api(`/timesheets?filter=userId||$eq||${session.user.id}&filter=date||$eq||${istParts().ymd}&limit=200`, session)
      .catch(() => []),
  ]);
  const rows = Array.isArray(sheets) ? sheets : sheets?.data ?? [];
  const timesheetHours = rows.reduce((sum, t) => sum + (Number(t.hours) || 0), 0);
  return { attendance, timesheetHours };
}

/* ── Time zone / clock guard (same rules as the portal's check-in card) ───────────────────── */

export async function measureSkewSeconds() {
  try {
    const t0 = Date.now();
    const res = await fetch(`${PORTAL}/srv/health`, { cache: "no-store" });
    const t1 = Date.now();
    const header = res.headers.get("date");
    if (!header) return null;
    const server = new Date(header).getTime();
    return Number.isNaN(server) ? null : Math.round(((t0 + t1) / 2 - server) / 1000);
  } catch {
    return null; // can't measure — don't block on a network blip
  }
}

export async function timeGuard() {
  let zone = "";
  try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { /* ignore */ }
  const skew = await measureSkewSeconds();
  const tzOk = !zone || INDIA_ZONES.has(zone);
  const clockOk = skew === null || Math.abs(skew) <= MAX_CLOCK_SKEW_SECONDS;
  return { zone, skew, tzOk, clockOk, ok: tzOk && clockOk };
}

export function describeSkew(seconds) {
  const s = Math.abs(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h} hour${h === 1 ? "" : "s"}${m ? ` ${m} min` : ""}`;
  if (m > 0) return `${m} minute${m === 1 ? "" : "s"}`;
  return `${s} seconds`;
}

/* ── Reminder settings (chrome.storage.sync, editable on the options page) ───────────────── */

export const DEFAULT_SETTINGS = {
  weekdaysOnly: true,
  soundEnabled: true,   // play a different chime for each reminder
  soundVolume: 100,     // 0–100 (full volume by default)
  badgeMode: "hours",   // what the toolbar badge shows: "hours" worked today, or pending "approvals"
  // forceReminder: true (default) = remind on schedule even if the portal is unreachable; false = remind only from portal data.
  // start/stop are India-time "HH:MM"; stop "" = no stop time (keep reminding until done, end of day); repeatMinutes 0 = remind once; maxReminders 0 = until done / stop time.
  checkin:   { enabled: true, start: "09:00", repeatMinutes: 5, maxReminders: 0, stop: "", forceReminder: true },
  timesheet: { enabled: true, start: "17:00", repeatMinutes: 10, maxReminders: 0, stop: "18:15", forceReminder: true },
  checkout:  { enabled: true, start: "18:00", repeatMinutes: 5, maxReminders: 0, stop: "20:00", forceReminder: true },
};

export async function loadSettings() {
  const { settings } = await chrome.storage.sync.get("settings");
  // earlier versions had one global flag (and its opposite, "liveCheck"); use it for rules that have no own value yet
  const legacyForce = settings?.forceReminder ?? (settings?.liveCheck !== undefined ? !settings.liveCheck : true);
  return {
    weekdaysOnly: settings?.weekdaysOnly ?? DEFAULT_SETTINGS.weekdaysOnly,
    badgeMode: settings?.badgeMode ?? DEFAULT_SETTINGS.badgeMode,
    soundEnabled: settings?.soundEnabled ?? DEFAULT_SETTINGS.soundEnabled,
    soundVolume: settings?.soundVolume ?? DEFAULT_SETTINGS.soundVolume,
    checkin:   { ...DEFAULT_SETTINGS.checkin,   ...settings?.checkin, forceReminder: settings?.checkin?.forceReminder ?? legacyForce },
    timesheet: { ...DEFAULT_SETTINGS.timesheet, ...settings?.timesheet, forceReminder: settings?.timesheet?.forceReminder ?? legacyForce },
    checkout:  { ...DEFAULT_SETTINGS.checkout,  ...settings?.checkout, forceReminder: settings?.checkout?.forceReminder ?? legacyForce },
  };
}

export const toMinutes = (hhmm) => {
  const [h, m] = String(hhmm).split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};

/* ── Pending My Inbox approvals (same rules as the portal's sidebar badge) ───────────────── */

const FLAGS_TTL_MS = 60 * 60 * 1000;        // who-can-approve flags change rarely
const APPROVALS_TTL_MS = 5 * 60 * 1000;     // background refresh cadence (popup always fetches fresh)

async function approverFlags(session) {
  const uid = Number(session.user.id);
  const role = session.user.role;
  const isAdmin = role === "ADMIN" || role === "SUPERADMIN";
  const { flags } = await chrome.storage.local.get("flags");
  if (flags && flags.uid === uid && Date.now() - flags.at < FLAGS_TTL_MS) return flags;

  const safe = (p) => p.catch(() => null);
  const [pm, reportees, settle, hr] = await Promise.all([
    isAdmin ? null : safe(api(`/projects?filter=projectManagerId||$eq||${uid}&limit=1`, session)),
    isAdmin ? null : safe(api("/reportees/mine", session)),
    safe(api("/expense-settlement-groups/mine", session)),
    safe(api("/hr-user-groups/mine", session)),
  ]);
  const pmList = Array.isArray(pm) ? pm : pm?.data ?? [];
  const next = {
    uid, at: Date.now(), isAdmin,
    isPM: pmList.length > 0,
    isReportingManager: Array.isArray(reportees) && reportees.length > 0,
    isTravelApprover: !!settle?.isMember,
    isHrGroupMember: !!hr?.isMember,
  };
  await chrome.storage.local.set({ flags: next });
  return next;
}

/** Monday and Sunday (YYYY-MM-DD) of the current week, in India time. */
function currentWeekIst() {
  const [y, m, d] = istParts().ymd.split("-").map(Number);
  const today = new Date(Date.UTC(y, m - 1, d));
  const dow = today.getUTCDay();                       // 0 = Sunday
  const monday = new Date(today); monday.setUTCDate(today.getUTCDate() + (dow === 0 ? -6 : 1 - dow));
  const sunday = new Date(monday); sunday.setUTCDate(monday.getUTCDate() + 6);
  const iso = (x) => x.toISOString().slice(0, 10);
  return { from: iso(monday), to: iso(sunday) };
}

/**
 * Returns { visible, count } — `visible` is false when this user can't approve anything
 * (so the popup hides the row). Cached for a few minutes unless `fresh` is true.
 */
export async function loadPendingApprovals(session, { fresh = false } = {}) {
  if (!fresh) {
    const { approvals } = await chrome.storage.local.get("approvals");
    if (approvals && approvals.uid === Number(session.user.id) && Date.now() - approvals.at < APPROVALS_TTL_MS) return approvals;
  }
  const uid = Number(session.user.id);
  const f = await approverFlags(session);
  const canLeave = f.isReportingManager || f.isPM || f.isHrGroupMember || f.isAdmin;
  const canTimesheet = f.isPM || f.isReportingManager || f.isAdmin;
  const canTravel = f.isReportingManager || f.isTravelApprover || f.isAdmin;
  const canExpense = canTravel;

  const run = async (enabled, fn) => { if (!enabled) return 0; try { return await fn(); } catch { return 0; } };

  const [leaves, timesheets, travels, expenses] = await Promise.all([
    run(canLeave, async () => {
      const hrIds = new Set(((await api("/leaves/hr-approver-ids", session).catch(() => [])) || []).map(Number));
      const isHrApproval = (a) => a.approver?.role?.toUpperCase() === "HR" || hrIds.has(a.approverId);
      const notNeeded = (leave, a) => {
        if (a.status !== "PENDING" || !isHrApproval(a)) return false;
        if (a.approverId === leave.user?.managerId) return false;
        if ((leave.projectManagerIds ?? []).includes(a.approverId)) return false;
        return (leave.approvals ?? []).some((o) => o.approverId !== a.approverId && o.status === "APPROVED" && isHrApproval(o));
      };
      const list = await api("/leaves", session);
      return (Array.isArray(list) ? list : []).filter((l) =>
        l.status === "PENDING" &&
        (f.isAdmin || l.approvals?.some((a) => a.approverId === uid && a.status === "PENDING" && !notNeeded(l, a)))).length;
    }),
    run(canTimesheet, async () => {
      const { from, to } = currentWeekIst();
      const res = await api(`/timesheets/manager/view?dateFrom=${from}&dateTo=${to}`, session);
      return (res?.timesheets ?? []).filter((e) => e.status === "PENDING").length;
    }),
    run(canTravel, async () => {
      const list = await api("/travels", session);
      return (Array.isArray(list) ? list : []).filter((t) =>
        (t.status === "PENDING_MANAGER" && t.assignedManagerId === uid) ||
        (t.status === "PENDING_FINANCE" && f.isTravelApprover)).length;
    }),
    run(canExpense, async () => {
      const list = await api("/expenses", session);
      return (Array.isArray(list) ? list : []).filter((r) =>
        (r.status === "PENDING_MANAGER" && r.assignedManagerId === uid) ||
        (r.status === "PENDING_SETTLEMENT" && f.isTravelApprover)).length;
    }),
  ]);

  const result = {
    uid, at: Date.now(),
    visible: canLeave || canTimesheet || canTravel || canExpense,
    count: leaves + timesheets + travels + expenses,
    parts: { leaves, timesheets, travels, expenses },
  };
  await chrome.storage.local.set({ approvals: result });
  return result;
}
