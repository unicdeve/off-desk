// Runs in <head>, before first paint. Resolves the saved choice (system | light | dark) to light or dark.
(() => {
  const dark = matchMedia("(prefers-color-scheme: dark)");
  window.applyTheme = () => {
    const pref = localStorage.getItem("theme") || "system";
    const theme = pref === "system" ? (dark.matches ? "dark" : "light") : pref;
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
  };
  applyTheme();
  dark.addEventListener("change", applyTheme);
})();
