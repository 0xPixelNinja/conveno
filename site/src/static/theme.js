// Loaded in <head> without defer, so it runs before the first paint. It marks the page as
// having JavaScript (CSS shows the controls that need it) and applies a saved theme choice.
// With no saved choice, or with JavaScript off, the page follows prefers-color-scheme.
(() => {
  const root = document.documentElement;
  root.classList.add("js");
  try {
    const saved = localStorage.getItem("cv-theme");
    if (saved === "light" || saved === "dark") root.dataset.theme = saved;
  } catch {
    // Storage can be blocked; the system theme still applies.
  }
})();
