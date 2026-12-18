"use strict";

(() => {
    const apiOrigin = window.MSW_API_ORIGIN || "";
    const endpoint = `${apiOrigin}/api/admin/site-settings`;
    const socialFields = {
        facebook: "siteFacebookUrl",
        x: "siteXUrl",
        tiktok: "siteTikTokUrl",
        linkedin: "siteLinkedInUrl"
    };

    function showResponse(id, message, isError = false) {
        const response = document.getElementById(id);
        if (!response) return;
        response.textContent = message;
        response.classList.toggle("is-error", isError);
        response.classList.toggle("is-success", !isError && Boolean(message));
    }

    async function request(url, options = {}) {
        const response = await fetch(url, {
            credentials: "include",
            ...options
        });
        const result = await response.json().catch(() => null);
        if (!response.ok || !result || result.success !== true) {
            throw new Error(
                result && result.message
                    ? result.message
                    : `Request failed with HTTP ${response.status}.`
            );
        }
        return result;
    }

    function renderLogo(settings) {
        const image = document.getElementById("siteLogoPreview");
        const placeholder = document.getElementById("siteLogoPlaceholder");
        const removeButton = document.getElementById("removeSiteLogoButton");
        if (!image || !placeholder || !removeButton) return;

        if (settings.logoUrl) {
            image.src = settings.logoUrl;
            image.hidden = false;
            placeholder.hidden = true;
            removeButton.hidden = false;
        } else {
            image.removeAttribute("src");
            image.hidden = true;
            placeholder.hidden = false;
            removeButton.hidden = true;
        }
    }

    function fillForm(settings) {
        Object.entries(socialFields).forEach(([platform, id]) => {
            const field = document.getElementById(id);
            if (field) field.value = settings.socialLinks[platform] || "";
        });

        const location = document.getElementById("siteMapLocation");
        if (location) location.value = settings.mapLocation || "";

        document.querySelectorAll(
            '#adminSiteVisibilityForm input[name="homepageSection"]'
        ).forEach(input => {
            input.checked = settings.homepageSections[input.value] !== false;
        });

        renderLogo(settings);
    }

    function applySettings(settings) {
        fillForm(settings);
        if (typeof window.applyPublicSiteSettings === "function") {
            window.applyPublicSiteSettings(settings);
        }
    }

    async function savePatch(patch) {
        const result = await request(endpoint, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(patch)
        });
        applySettings(result.settings);
        return result.message;
    }

    function bindSocialForm() {
        const form = document.getElementById("adminSiteSocialForm");
        if (!form) return;
        form.addEventListener("submit", async event => {
            event.preventDefault();
            const socialLinks = {};
            Object.entries(socialFields).forEach(([platform, id]) => {
                socialLinks[platform] = document.getElementById(id).value.trim();
            });

            const button = form.querySelector('button[type="submit"]');
            button.disabled = true;
            try {
                showResponse("adminSiteSocialResponse", await savePatch({ socialLinks }));
            } catch (error) {
                showResponse("adminSiteSocialResponse", error.message, true);
            } finally {
                button.disabled = false;
            }
        });
    }

    function bindMapForm() {
        const form = document.getElementById("adminSiteMapForm");
        if (!form) return;
        form.addEventListener("submit", async event => {
            event.preventDefault();
            const button = form.querySelector('button[type="submit"]');
            button.disabled = true;
            try {
                const mapLocation = document.getElementById("siteMapLocation").value.trim();
                showResponse("adminSiteMapResponse", await savePatch({ mapLocation }));
            } catch (error) {
                showResponse("adminSiteMapResponse", error.message, true);
            } finally {
                button.disabled = false;
            }
        });
    }

    function bindVisibilityForm() {
        const form = document.getElementById("adminSiteVisibilityForm");
        if (!form) return;
        form.addEventListener("submit", async event => {
            event.preventDefault();
            const button = form.querySelector('button[type="submit"]');
            button.disabled = true;
            try {
                const homepageSections = {};
                form.querySelectorAll('input[name="homepageSection"]').forEach(input => {
                    homepageSections[input.value] = input.checked;
                });
                showResponse(
                    "adminSiteVisibilityResponse",
                    await savePatch({ homepageSections })
                );
            } catch (error) {
                showResponse("adminSiteVisibilityResponse", error.message, true);
            } finally {
                button.disabled = false;
            }
        });
    }

    function bindLogoActions() {
        const form = document.getElementById("adminSiteLogoForm");
        const removeButton = document.getElementById("removeSiteLogoButton");
        const fileInput = document.getElementById("siteLogoFile");

        if (form && fileInput) {
            form.addEventListener("submit", async event => {
                event.preventDefault();
                const file = fileInput.files && fileInput.files[0];
                if (!file) {
                    showResponse("adminSiteLogoResponse", "Choose a logo image first.", true);
                    return;
                }

                const button = form.querySelector('button[type="submit"]');
                button.disabled = true;
                const body = new FormData();
                body.append("logo", file);
                try {
                    const result = await request(`${endpoint}/logo`, {
                        method: "POST",
                        body
                    });
                    applySettings(result.settings);
                    fileInput.value = "";
                    showResponse("adminSiteLogoResponse", result.message);
                } catch (error) {
                    showResponse("adminSiteLogoResponse", error.message, true);
                } finally {
                    button.disabled = false;
                }
            });
        }

        if (removeButton) {
            removeButton.addEventListener("click", async () => {
                removeButton.disabled = true;
                try {
                    const result = await request(`${endpoint}/logo`, { method: "DELETE" });
                    applySettings(result.settings);
                    showResponse("adminSiteLogoResponse", result.message);
                } catch (error) {
                    showResponse("adminSiteLogoResponse", error.message, true);
                } finally {
                    removeButton.disabled = false;
                }
            });
        }
    }

    async function loadAdminSettings() {
        try {
            const result = await request(endpoint, { cache: "no-store" });
            applySettings(result.settings);
        } catch (error) {
            const message = `Could not load website settings: ${error.message}`;
            [
                "adminSiteSocialResponse",
                "adminSiteLogoResponse",
                "adminSiteMapResponse",
                "adminSiteVisibilityResponse"
            ].forEach(id => showResponse(id, message, true));
        }
    }

    function initialize() {
        bindSocialForm();
        bindMapForm();
        bindVisibilityForm();
        bindLogoActions();
        loadAdminSettings();
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", initialize, { once: true });
    } else {
        initialize();
    }
})();
