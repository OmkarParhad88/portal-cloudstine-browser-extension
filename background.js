// Background worker: keeps the toolbar badge fresh and sends the reminders.

import { PORTAL, getSession, loadPendingApprovals, loadSettings, loadToday, istParts, isWeekend, toMinutes } from "./lib.js";

const REFRESH_ALARM = "refresh";

function setupAlarm() {
  chrome.alarms.create(REFRESH_ALARM, { periodInMinutes: 1 });
}
chrome.runtime.onInstalled.addListener(() => { setupAlarm(); refresh(); });
chrome.runtime.onStartup.addListener(() => { setupAlarm(); refresh(); });
chrome.alarms.onAlarm.addListener((a) => { if (a.name === REFRESH_ALARM) refresh(); });
chrome.runtime.onMessage.addListener((msg) => { if (msg?.type === "refresh") refresh(); });

// As soon as a portal tab finishes loading (e.g. right after signing in again), refresh the badge.
chrome.tabs.onUpdated.addListener((_id, info, tab) => {
  if (info.status === "complete" && tab.url?.startsWith(PORTAL)) refresh();
});

chrome.notifications.onClicked.addListener((id) => {
  const kind = id.split(":")[1];   // "<date>:<kind>:<slot>"
  const path = kind === "timesheet" ? "/my-timesheet" : "/me";
  chrome.tabs.create({ url: `${PORTAL}${path}` });
  chrome.notifications.clear(id);
});

function setBadge(text, color, title) {
  chrome.action.setBadgeText({ text });
  chrome.action.setBadgeBackgroundColor({ color });
  chrome.action.setTitle({ title });
}

async function playSound(src, volume) {
  try {
    if (!(await chrome.offscreen.hasDocument())) {
      await chrome.offscreen.createDocument({
        url: "offscreen.html", reasons: ["AUDIO_PLAYBACK"], justification: "Play the reminder chime",
      });
    }
    chrome.runtime.sendMessage({ target: "offscreen", type: "play", src, volume });
  } catch { /* sound is a nice-to-have; the notification still shows */ }
}

async function notifyOnce(key, title, message, sound) {
  const stored = await chrome.storage.local.get("sent");
  const sent = stored.sent ?? {};
  if (sent[key]) return;
  // keep only today's keys so storage never grows
  const today = istParts().ymd;
  const next = Object.fromEntries(Object.entries(sent).filter(([k]) => k.startsWith(today)));
  next[key] = true;
  await chrome.storage.local.set({ sent: next });
  const settings = await loadSettings();
  const custom = settings.soundEnabled && sound;
  chrome.notifications.create(key, {
    type: "basic", iconUrl: "icons/icon128.png", title, message, priority: 1,
    silent: !!custom,                      // our chime replaces the system sound
  });
  if (custom) await playSound(sound, settings.soundVolume / 100);
}

async function refresh() {
  const session = await getSession();
  if (!session) {
    setBadge("!", "#dc2626", "Cloudstine Portal — sign in to the portal");
    await runReminders(null, null, null);   // schedule-only reminders still work without the portal
    return;
  }

  let data;
  try {
    data = await loadToday(session);
  } catch (e) {
    if (e.code === 401) setBadge("!", "#dc2626", "Cloudstine Portal — session expired, open the portal to sign in again");
    else setBadge("?", "#71717a", "Cloudstine Portal — couldn't reach the server");
    await runReminders(null, null, session);   // portal unreachable: strict mode stays quiet, otherwise remind on schedule
    return;
  }

  const { attendance, timesheetHours } = data;
  const hours = (attendance.workedSeconds ?? 0) / 3600;
  const hoursLabel = (hours >= 10 ? String(Math.round(hours)) : hours.toFixed(1)).replace(/\.0$/, "");
  const settings = await loadSettings();
  const approvals = await loadPendingApprovals(session).catch(() => null);   // cached ~5 min
  const pending = approvals?.visible ? approvals.count : null;

  const tooltip =
    `${attendance.isCheckedIn ? "Checked in" : "Checked out"} · ${hours.toFixed(1)}h worked today · ${timesheetHours}h in timesheet` +
    (pending !== null ? ` · ${pending} pending approval${pending === 1 ? "" : "s"}` : "");

  if (settings.badgeMode === "approvals" && pending !== null) {
    setBadge(pending > 99 ? "99+" : String(pending), pending > 0 ? "#f59e0b" : "#0a0a0a", tooltip);
  } else {
    setBadge(hoursLabel, attendance.isCheckedIn ? "#16a34a" : "#0a0a0a", tooltip);
  }

  await runReminders(attendance, timesheetHours, session);
}

/**
 * Reminders are configurable (options page). Each one repeats every `repeatMinutes` from its start time,
 * until the thing it's about is done or its stop time passes.
 *
 * Both modes check the portal first and skip a reminder that is already done. They differ when the portal
 * can't be reached: Force reminder OFF = strict, no reminder (only portal data counts);
 * Force reminder ON = remind on the schedule anyway.
 */
async function runReminders(attendance, timesheetHours, session) {
  const settings = await loadSettings();
  const now = istParts();
  if (settings.weekdaysOnly && isWeekend(now.weekday)) return;
  const nowMin = now.hour * 60 + now.minute;
  const day = now.ymd;

  const known = !!attendance;   // portal data available for this run
  const rules = [
    {
      id: "checkin", cfg: settings.checkin, title: "Time to check in",
      message: "You haven't checked in today. Click to open the portal.", path: "/me",
      isPending: (a) => a.attendance.isCheckedIn === false && (a.attendance.sessions?.length ?? 0) === 0,
    },
    {
      id: "timesheet", cfg: settings.timesheet, title: "Timesheet pending",
      message: "You haven't filled today's timesheet yet. Click to open it.", path: "/my-timesheet",
      isPending: (a) => a.timesheetHours === 0,
    },
    {
      id: "checkout", cfg: settings.checkout, title: "Still checked in",
      message: "You're still checked in. Don't forget to check out.", path: "/me",
      isPending: (a) => a.attendance.isCheckedIn === true,
    },
  ];

  for (const r of rules) {
    if (!r.cfg.enabled) continue;
    if (known && !r.isPending({ attendance, timesheetHours })) {   // portal says it's done — stop nagging
      await clearReminder(day, r.id);
      continue;
    }
    const strict = !r.cfg.forceReminder;        // strict: no portal data, no reminder
    if (!known && strict) continue;   // strict: no portal data, no reminder
    const start = toMinutes(r.cfg.start);
    const stop = r.cfg.stop ? toMinutes(r.cfg.stop) : 24 * 60;   // blank = until done
    if (nowMin < start || nowMin > stop) continue;
    const repeat = Number(r.cfg.repeatMinutes) || 0;
    const slot = repeat > 0 ? Math.floor((nowMin - start) / repeat) : 0;
    const max = Number(r.cfg.maxReminders) || 0;      // 0 = no limit
    if (max > 0 && slot >= max) continue;              // already sent the allowed number
    const key = `${day}:${r.id}:${slot}`;
    if (!(await confirmLive(session, r, key, strict))) continue;   // fresh portal check right before sending
    await notifyOnce(key, r.title, r.message, `sounds/${r.id}.wav`);
  }
}

/**
 * Fresh portal check right before sending, so a check-in made seconds ago never gets a reminder.
 * Returns true when the reminder should go out. If the portal can't be asked (offline, signed out, error):
 * strict (Force reminder off for that reminder) stays quiet; otherwise fall back to the schedule and remind.
 */
async function confirmLive(session, rule, key, strict) {
  const { sent } = await chrome.storage.local.get("sent");
  if (sent?.[key]) return false;                  // already sent this slot, no need to ask
  if (!session) return !strict;
  try {
    return rule.isPending(await loadToday(session));
  } catch {
    return !strict;
  }
}

/** Remove a reminder that's still on screen once its task is done. */
async function clearReminder(day, id) {
  const all = await chrome.notifications.getAll();
  for (const key of Object.keys(all)) {
    if (key.startsWith(`${day}:${id}:`)) chrome.notifications.clear(key);
  }
}
