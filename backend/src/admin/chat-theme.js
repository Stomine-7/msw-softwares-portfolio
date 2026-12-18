/* MSW shared theme bootstrap */
(function () {
    try {
        const theme = localStorage.getItem("adminTheme") || "light";
        document.documentElement.setAttribute(
            "data-theme",
            theme === "dark" ? "dark" : "light"
        );
    } catch (error) {
        document.documentElement.setAttribute("data-theme", "light");
    }
})();