import { DEFAULT_SETTINGS, getSession, loadPendingApprovals, loadSettings } from "./lib.js";

const RULES = ["checkin", "timesheet", "checkout"];
const $ = (sel) => document.querySelector(sel);
const msg = (t) => { $("#msg").textContent = t; if (t) setTimeout(() => { $("#msg").textContent = ""; }, 2500); };

function fill(settings) {
  $("#weekdaysOnly").checked = !!settings.weekdaysOnly;
  $("#badgeMode").value = settings.badgeMode;
  $("#soundEnabled").checked = !!settings.soundEnabled;
  $("#soundVolume").value = settings.soundVolume;
  for (const rule of RULES) {
    const card = $(`[data-rule="${rule}"]`);
    for (const input of card.querySelectorAll("[data-field]")) {
      const v = settings[rule][input.dataset.field];
      if (input.type === "checkbox") input.checked = !!v; else input.value = v;
    }
  }
}

function read() {
  const out = { weekdaysOnly: $("#weekdaysOnly").checked, badgeMode: $("#badgeMode").value, soundEnabled: $("#soundEnabled").checked, soundVolume: Number($("#soundVolume").value) };
  for (const rule of RULES) {
    const card = $(`[data-rule="${rule}"]`);
    out[rule] = {};
    for (const input of card.querySelectorAll("[data-field]")) {
      const f = input.dataset.field;
      out[rule][f] = input.type === "checkbox" ? input.checked
        : f === "repeatMinutes" ? Math.max(0, Math.min(240, Number(input.value) || 0))
        : f === "maxReminders" ? Math.max(0, Math.min(50, Number(input.value) || 0))
        : f === "stop" ? input.value : input.value || DEFAULT_SETTINGS[rule][f];
    }
  }
  return out;
}

async function save() {
  await chrome.storage.sync.set({ settings: read() });
  chrome.runtime.sendMessage({ type: "refresh" });
  msg("Saved ✓");
}
// Autosave: every change is stored shortly after you stop typing.
let saveTimer = null;
const autosave = () => { clearTimeout(saveTimer); saveTimer = setTimeout(save, 400); };
document.querySelector("main").addEventListener("input", autosave);
document.querySelector("main").addEventListener("change", autosave);
$("#save").addEventListener("click", () => { clearTimeout(saveTimer); save(); });
$("#reset").addEventListener("click", async () => {
  clearTimeout(saveTimer);
  await chrome.storage.sync.remove("settings");
  fill(await loadSettings());
  msg("Defaults restored");
});
document.querySelectorAll("[data-sound]").forEach((b) => b.addEventListener("click", () => {
  const audio = new Audio(chrome.runtime.getURL(`sounds/${b.dataset.sound}.wav`));
  audio.volume = Number($("#soundVolume").value) / 100;
  audio.play();
}));
$("#test").addEventListener("click", () => {
  chrome.notifications.create({ type: "basic", iconUrl: "icons/icon128.png", title: "Test reminder", message: "Notifications are working.", priority: 1 });
});

fill(await loadSettings());

// The approvals badge only makes sense for people who can approve leave / timesheets / travel / expenses
// (same rule as the portal's My Inbox). Hide that choice for everyone else.
try {
  const session = await getSession();
  const a = session ? await loadPendingApprovals(session) : null;
  if (a && !a.visible) {
    const opt = $('#badgeMode option[value="approvals"]');
    if (opt) { opt.disabled = true; opt.hidden = true; }
    if ($("#badgeMode").value === "approvals") $("#badgeMode").value = "hours";
  }
} catch { /* leave both choices if we can't tell */ }
