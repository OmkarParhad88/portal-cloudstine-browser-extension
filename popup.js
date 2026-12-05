import { PORTAL, COMPANY_TZ, api, describeSkew, getSession, loadPendingApprovals, loadToday, timeGuard } from "./lib.js";

const $ = (id) => document.getElementById(id);
let session = null;
let today = null;          // { attendance, timesheetHours }
let fetchedAt = Date.now();
let guard = { ok: true };
let ticker = null;

const pad = (n) => String(n).padStart(2, "0");
const fmtDuration = (total) => {
  const s = Math.max(0, Math.floor(total));
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
};
const fmtTime = (iso) =>
  new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: true });

function openPortal(path) {
  chrome.tabs.create({ url: `${PORTAL}${path}` });
  window.close();
}

/** Portal session / API token expired: swap the popup for a clear "sign in again" screen. */
function showExpired() {
  clearInterval(ticker);
  $("signedIn").hidden = true;
  $("warn").hidden = true;
  $("signedOut").hidden = false;
  $("signedOutText").textContent = "Your portal session expired. Open the portal and sign in again — this popup will work again right after.";
  $("openLogin").textContent = "Open the portal to sign in";
  $("openLogin").onclick = () => openPortal("/me");   // the portal sends expired sessions to its login page
  $("sub").textContent = "Session expired";
}

function showError(msg) {
  const el = $("error");
  el.textContent = msg || "";
  el.hidden = !msg;
}

function renderWarning() {
  const el = $("warn");
  const lines = [];
  if (!guard.tzOk) lines.push(`Your computer's time zone is ${guard.zone.replace(/_/g, " ")}. Set it to India Standard Time (${COMPANY_TZ}).`);
  if (!guard.clockOk && guard.skew !== null) {
    lines.push(`Your computer's clock is ${describeSkew(guard.skew)} ${guard.skew > 0 ? "ahead of" : "behind"} the server.`);
  }
  el.hidden = lines.length === 0;
  el.innerHTML = lines.map((l) => `<div>${l}</div>`).join("") +
    (lines.length ? "<div><b>Check in / Check out is disabled</b> until this is fixed (Windows: Settings → Time &amp; language → Date &amp; time → set time and time zone automatically).</div>" : "");
}

function render() {
  if (!today) return;
  const { attendance, timesheetHours } = today;
  const checkedIn = !!attendance.isCheckedIn;

  $("dot").className = `dot${checkedIn ? " on" : ""}`;
  $("statusText").textContent = checkedIn ? "Checked in" : "Checked out";
  const worked = attendance.workedSeconds + (checkedIn ? (Date.now() - fetchedAt) / 1000 : 0);
  $("worked").textContent = fmtDuration(worked);
  $("since").textContent = checkedIn && attendance.openSince ? `Since ${fmtTime(attendance.openSince)}` : "";

  $("tsHours").textContent = `${Math.round(timesheetHours * 100) / 100}h`;
  $("tsHint").textContent = timesheetHours === 0 ? "Nothing logged yet today." : "";

  const btn = $("toggle");
  btn.textContent = checkedIn ? "Check out" : "Check in";
  btn.className = `btn ${checkedIn ? "checkout" : "checkin"}`;
  btn.disabled = !guard.ok;
}

function startTicker() {
  clearInterval(ticker);
  ticker = setInterval(render, 1000);
}

const getPosition = () =>
  new Promise((resolve, reject) => {
    if (!("geolocation" in navigator)) return reject(new Error("Your browser doesn't support location, which is required to check in or out."));
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ latitude: pos.coords.latitude, longitude: pos.coords.longitude }),
      () => reject(new Error("Location access is required to check in or out. Allow location for this extension and try again.")),
      { timeout: 10000, enableHighAccuracy: true, maximumAge: 0 },
    );
  });

async function toggle() {
  const btn = $("toggle");
  btn.disabled = true; showError("");
  const original = btn.textContent;
  btn.textContent = "Please wait…";
  try {
    guard = await timeGuard();               // re-check right now
    renderWarning();
    if (!guard.ok) throw new Error("Fix your computer's time zone / clock first, then try again.");
    const position = await getPosition();
    const path = today.attendance.isCheckedIn ? "check-out" : "check-in";
    const attendance = await api(`/attendance/${path}`, session, { method: "POST", body: position });
    today = { ...today, attendance };
    fetchedAt = Date.now();
    chrome.runtime.sendMessage({ type: "refresh" });   // update the toolbar badge now
  } catch (e) {
    if (e.code === 401) { showExpired(); return; }
    showError(e.message || "Action failed");
    btn.textContent = original;
  } finally {
    render();
  }
}

async function renderInbox() {
  try {
    const a = await loadPendingApprovals(session, { fresh: true });
    $("inbox").hidden = !a.visible;
    if (!a.visible) return;
    $("inboxCount").textContent = String(a.count);
    $("inboxCount").className = `pill${a.count > 0 ? " has" : ""}`;
    const p = a.parts;
    $("inboxHint").textContent = a.count === 0 ? "Nothing waiting for you."
      : [p.leaves && `${p.leaves} leave`, p.timesheets && `${p.timesheets} timesheet`, p.travels && `${p.travels} travel`, p.expenses && `${p.expenses} expense`]
          .filter(Boolean).join(" · ");
  } catch { /* leave the row hidden */ }
}

async function init() {
  $("openLogin").addEventListener("click", () => openPortal("/login"));
  $("toggle").addEventListener("click", toggle);
  $("settings").addEventListener("click", (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); });
  document.querySelectorAll(".links a, a.inbox").forEach((a) =>
    a.addEventListener("click", (e) => { e.preventDefault(); openPortal(a.dataset.path); }));

  session = await getSession();
  if (!session) {
    $("sub").textContent = "Not signed in";
    $("signedOut").hidden = false;
    return;
  }
  $("name").textContent = session.user.name || "Cloudstine Portal";
  $("sub").textContent = session.user.email || "Signed in";
  $("signedIn").hidden = false;

  try {
    [today, guard] = await Promise.all([loadToday(session), timeGuard()]);
    fetchedAt = Date.now();
    renderWarning();
    render();
    startTicker();
    renderInbox();
  } catch (e) {
    if (e.code === 401) showExpired();
    else showError("Couldn't reach the server.");
  }
}

init();
