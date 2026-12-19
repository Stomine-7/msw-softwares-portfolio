"use strict";

(() => {
    const apiOrigin = window.MSW_API_ORIGIN || "";
    const settingsUrl = `${apiOrigin}/api/site-settings`;
    const defaultMapLocation = "Uganda Road, Kisumu Street, Eldoret, Kenya";

    function safeLogoUrl(value) {
        return typeof value === "string" &&
            /^\/assets\/site-settings\/site-logo-[a-f0-9-]+\.webp$/.test(value)
            ? value
            : null;
    }

    function updateSiteFavicon(logoUrl) {
        let favicon = document.querySelector('link[rel="icon"]');

        if (!favicon) {
            favicon = document.createElement("link");
            favicon.rel = "icon";
            document.head.appendChild(favicon);
        }

        if (logoUrl) {
            favicon.type = "image/webp";
            favicon.href = logoUrl.href;
        } else {
            favicon.type = "image/svg+xml";
            favicon.href = window.location.pathname.startsWith("/admin")
                ? "/assets/favicon.svg"
                : "favicon.svg";
        }
    }

    function applySettings(settings) {
        window.MSWPublicSiteSettings = settings;
        const logoPath = safeLogoUrl(settings.logoUrl);
        const logoUrl = logoPath
            ? new URL(
                logoPath,
                apiOrigin ? `${apiOrigin}/` : window.location.href
            )
            : null;
        if (logoUrl) logoUrl.searchParams.set("v", "2");
        updateSiteFavicon(logoUrl);

        document.querySelectorAll("[data-site-logo-mark]").forEach(mark => {
            const fallback = mark.dataset.siteLogoMark || "MSW";
            mark.classList.toggle("site-logo-active", Boolean(logoUrl));
            mark.replaceChildren();

            if (logoUrl) {
                const image = document.createElement("img");
                image.src = logoUrl.href;
                image.alt = "";
                image.className = "site-uploaded-logo";
                image.setAttribute("aria-hidden", "true");
                image.addEventListener("error", () => {
                    if (!mark.contains(image)) return;
                    mark.classList.remove("site-logo-active");
                    mark.replaceChildren();
                    mark.textContent = fallback;
                    console.error("The uploaded site logo could not be loaded.");
                }, { once: true });
                mark.appendChild(image);
            } else {
                mark.textContent = fallback;
            }
        });

        const location = typeof settings.mapLocation === "string" &&
            settings.mapLocation.trim()
            ? settings.mapLocation.trim()
            : defaultMapLocation;
        document.querySelectorAll("[data-site-map-address]").forEach(address => {
            address.textContent = location;
        });

        const mapUrl = new URL("https://www.google.com/maps");
        mapUrl.searchParams.set("q", location);
        mapUrl.searchParams.set("output", "embed");
        document.querySelectorAll("[data-site-map-frame]").forEach(frame => {
            frame.src = mapUrl.href;
        });

        document.querySelectorAll("[data-site-social]").forEach(link => {
            const platform = link.dataset.siteSocial;
            const url = settings.socialLinks && settings.socialLinks[platform];
            const validUrl = typeof url === "string" &&
                /^https?:\/\//i.test(url.trim());
            link.hidden = !validUrl;
            if (validUrl) link.href = url.trim();
        });

        document.querySelectorAll("[data-homepage-section]").forEach(section => {
            const sectionKey = section.dataset.homepageSection;
            const visible = settings.homepageSections &&
                settings.homepageSections[sectionKey];
            if (sectionKey === "updates") {
                document.dispatchEvent(new CustomEvent("publicsitesettingsloaded", {
                    detail: settings
                }));
            } else {
                section.hidden = visible === false;
            }
        });
    }

    window.applyPublicSiteSettings = applySettings;

    async function loadSettings() {
        try {
            const response = await fetch(settingsUrl, { cache: "no-store" });
            if (!response.ok) {
                throw new Error(`Homepage settings returned HTTP ${response.status}.`);
            }

            const result = await response.json();
            if (!result.success || !result.settings) {
                throw new Error("Homepage settings response was incomplete.");
            }

            applySettings(result.settings);
        } catch (error) {
            console.error("Could not load homepage settings:", error);
        }
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", loadSettings, { once: true });
    } else {
        loadSettings();
    }
})();
