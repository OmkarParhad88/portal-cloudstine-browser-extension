# Cloudstine Portal Assistant (Chrome extension)

What it does
- **Toolbar popup:** quick Check in / Check out (needs location + India time zone/clock), hours worked today, hours in today's timesheet, shortcut links.
- **Badge:** hours worked today on the icon (green = checked in, black = checked out, red `!` = not signed in to the portal).
- **Reminders (India time, configurable):** check-in, timesheet and check-out reminders. Each has On/Off, a start time, a repeat interval (minutes, 0 = once) and a stop time; it keeps reminding until the task is done. Open the popup → "Reminder settings". Defaults: check-in 09:00–10:30 every 10 min until you check in; timesheet 17:00–18:15 every 20 min until you log hours; check-out 18:30–20:00, up to 3 reminders 10 min apart. Weekdays only by default.
- **Sounds:** each reminder plays its own chime (check-in rising, timesheet triple-tick, check-out descending). Volume and on/off are in Reminder settings; replace the files in `sounds/` to use your own.
- **Warnings:** wrong time zone or PC clock (> 2 min off the server) disables check-in/out, same as the portal.

Sign-in: it reuses the browser's existing portal login (no separate password). If the badge shows a red `!`, sign in at https://portal.cloudstine.com.

Install for testing
1. Chrome → `chrome://extensions` → turn on **Developer mode**.
2. **Load unpacked** → pick this folder.
3. Pin the icon to the toolbar.

Settings you may change
- Portal address: `PORTAL` in `lib.js` and `host_permissions` in `manifest.json`.
- Reminder times: top of `background.js`.

Roll out to everyone: publish privately on the Chrome Web Store, or have IT force-install it by policy.
