"use strict";

/*
 * Single place that decides where the backend API lives.
 *  - Local development: the API runs on port 3000 of the same host.
 *  - Production: same origin (reverse proxy), or set a meta tag in <head>:
 *        <meta name="api-origin" content="https://api.example.com">
 */
window.MSW_API_ORIGIN = (() => {
    const meta = document.querySelector('meta[name="api-origin"]');

    if (meta && meta.content) {
        return meta.content.replace(/\/+$/, "");
    }

    if (window.location.protocol === "file:") {
        return "http://127.0.0.1:3000";
    }

    const host = window.location.hostname;
    const isLocal = host === "localhost" || host === "127.0.0.1" || host === "[::1]";

    if (isLocal && window.location.port !== "3000") {
        return `${window.location.protocol}//${host}:3000`;
    }

    return "https://msw-softwares-api.onrender.com";
})();
