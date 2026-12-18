"use strict";

(() => {
    const themeToggle = document.getElementById("darkModeToggle");
    const themeStorageKey = "theme";

    function applyTheme(theme) {
        const isDark = theme === "dark";
        document.body.classList.toggle("dark-mode", isDark);

        if (themeToggle) {
            themeToggle.textContent = isDark ? "\u2600\uFE0F" : "\u{1F319}";
            themeToggle.setAttribute(
                "aria-label",
                isDark ? "Enable light mode" : "Enable dark mode"
            );
            themeToggle.title = isDark ? "Switch to light mode" : "Switch to dark mode";
        }
    }

    applyTheme(localStorage.getItem(themeStorageKey) === "dark" ? "dark" : "light");

    if (themeToggle) {
        themeToggle.addEventListener("click", () => {
            const nextTheme = document.body.classList.contains("dark-mode")
                ? "light"
                : "dark";
            localStorage.setItem(themeStorageKey, nextTheme);
            applyTheme(nextTheme);
        });
    }

    window.addEventListener("storage", event => {
        if (event.key === themeStorageKey) {
            applyTheme(event.newValue === "dark" ? "dark" : "light");
        }
    });
})();
