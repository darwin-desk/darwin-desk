"use client";

// Two states: follow the system, or the opposite of it. A choice equal to the system setting is not stored,
// so undoing an override returns the page to following the system.
export function ThemeToggle() {
  const toggle = () => {
    const root = document.documentElement;
    const system = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    const target = (root.dataset.theme ?? system) === "dark" ? "light" : "dark";
    if (target === system) delete root.dataset.theme;
    else root.dataset.theme = target;
    try {
      if (target === system) localStorage.removeItem("dd-theme");
      else localStorage.setItem("dd-theme", target);
    } catch {
      // storage blocked: the theme still applies to this page
    }
  };
  return (
    <button type="button" className="dd-theme" aria-label="Switch between light and dark theme" onClick={toggle}>
      ◐
    </button>
  );
}

// Applies a stored override before first paint; without it the page follows the system setting.
export const THEME_SCRIPT = `try{var t=localStorage.getItem("dd-theme");if(t)document.documentElement.dataset.theme=t}catch(e){}`;
