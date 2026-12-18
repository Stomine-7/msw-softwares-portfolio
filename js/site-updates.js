"use strict";

(() => {
    const apiOrigin = window.MSW_API_ORIGIN || "";
    const section = document.getElementById("updates");
    const feed = document.getElementById("homepage-updates-feed");
    const isUpdatesPage = document.body.dataset.page === "updates";
    const mediaUrlPattern =
        /^\/assets\/updates\/update-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:webp|mp4|webm)$/i;
    let homepageEnabled = true;
    let hasUpdates = false;

    if (!section || !feed) return;

    function syncVisibility() {
        const visible = homepageEnabled && (hasUpdates || isUpdatesPage);
        section.hidden = !visible;
        document.querySelectorAll('a[href="#updates"]').forEach(link => {
            link.hidden = !visible;
        });
    }

    function makeElement(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    function mediaSource(path) {
        return window.location.protocol === "file:" && apiOrigin
            ? new URL(path, apiOrigin).href
            : path;
    }

    function formatDate(value) {
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return "";
        return new Intl.DateTimeFormat("en-KE", {
            dateStyle: "medium",
            timeZone: "Africa/Nairobi"
        }).format(date);
    }

    function addMedia(card, update) {
        if (
            typeof update.media_url !== "string" ||
            !mediaUrlPattern.test(update.media_url) ||
            !["image", "video"].includes(update.media_type)
        ) {
            return;
        }

        if (update.media_type === "image") {
            const image = makeElement("img", "homepage-update-media");
            image.src = mediaSource(update.media_url);
            image.alt = `Image for ${update.title}`;
            image.loading = "lazy";
            image.decoding = "async";
            card.appendChild(image);
            return;
        }

        const video = makeElement("video", "homepage-update-media");
        video.src = mediaSource(update.media_url);
        video.controls = true;
        video.preload = "metadata";
        video.playsInline = true;
        video.setAttribute("aria-label", `Video for ${update.title}`);
        card.appendChild(video);
    }

    function renderUpdates(updates) {
        feed.replaceChildren();
        hasUpdates = updates.length > 0;
        if (!hasUpdates && isUpdatesPage) {
            feed.appendChild(
                makeElement("p", "updates-loading", "No updates have been published yet.")
            );
        }
        syncVisibility();

        updates.forEach(update => {
            const card = makeElement("article", "homepage-update-card");
            const header = makeElement("div", "homepage-update-card-header");
            const date = formatDate(update.published_at);
            if (date) {
                const time = makeElement("time", "homepage-update-date", date);
                time.dateTime = update.published_at;
                header.appendChild(time);
            }

            addMedia(card, update);
            card.appendChild(header);
            card.appendChild(makeElement("h3", "homepage-update-title", update.title));
            card.appendChild(makeElement("p", "homepage-update-content", update.content));
            feed.appendChild(card);
        });
    }

    function applyHomepageSettings(settings) {
        homepageEnabled = !settings?.homepageSections ||
            settings.homepageSections.updates !== false;
        syncVisibility();
    }

    document.addEventListener("publicsitesettingsloaded", event => {
        applyHomepageSettings(event.detail);
    });
    if (window.MSWPublicSiteSettings) {
        applyHomepageSettings(window.MSWPublicSiteSettings);
    }

    async function loadUpdates() {
        try {
            const response = await fetch(`${apiOrigin}/api/updates`, {
                cache: "no-store"
            });
            if (!response.ok) {
                throw new Error(`Homepage updates returned HTTP ${response.status}.`);
            }

            const result = await response.json();
            if (!result.success || !Array.isArray(result.updates)) {
                throw new Error("Homepage updates response was incomplete.");
            }

            renderUpdates(result.updates);
        } catch (error) {
            console.error("Could not load homepage updates:", error);
            feed.replaceChildren(
                makeElement("p", "updates-loading", "Updates are temporarily unavailable.")
            );
            hasUpdates = true;
            syncVisibility();
        }
    }

    void loadUpdates();
})();
