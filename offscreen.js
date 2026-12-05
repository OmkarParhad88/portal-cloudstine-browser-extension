// Plays reminder sounds for the background worker (service workers can't play audio themselves).
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.target !== "offscreen" || msg.type !== "play") return;
  const audio = new Audio(chrome.runtime.getURL(msg.src));
  audio.volume = Math.max(0, Math.min(1, msg.volume ?? 0.7));
  audio.play().catch(() => { /* autoplay blocked — notification still shows */ });
});
