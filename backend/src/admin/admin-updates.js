"use strict";

(() => {
    const $ = id => document.getElementById(id);
    const form = $("homepageUpdateForm");
    const list = $("homepageUpdatesAdminList");
    const mediaInput = $("homepageUpdateMedia");
    const mediaPreview = $("homepageUpdateMediaPreview");
    const response = $("homepageUpdateResponse");
    const safeMediaUrl =
        /^\/assets\/updates\/update-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:webp|mp4|webm)$/i;
    let activePreviewUrl = null;
    let loading = false;

    function element(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    function makeMedia(update, className) {
        if (
            typeof update.media_url !== "string" ||
            !safeMediaUrl.test(update.media_url) ||
            !["image", "video"].includes(update.media_type)
        ) {
            return null;
        }

        if (update.media_type === "image") {
            const image = element("img", className);
            image.src = update.media_url;
            image.alt = `Image for ${update.title}`;
            image.loading = "lazy";
            return image;
        }

        const video = element("video", className);
        video.src = update.media_url;
        video.controls = true;
        video.preload = "metadata";
        video.playsInline = true;
        video.setAttribute("aria-label", `Video for ${update.title}`);
        return video;
    }

    function setResponse(message, isError = false) {
        response.textContent = message;
        response.classList.toggle("is-error", isError);
    }

    function revokePreviewUrl() {
        if (activePreviewUrl) {
            URL.revokeObjectURL(activePreviewUrl);
            activePreviewUrl = null;
        }
    }

    function showMediaPreview(update) {
        revokePreviewUrl();
        mediaPreview.replaceChildren();
        const media = update && makeMedia(update, "homepage-update-media");
        mediaPreview.hidden = !media;
        if (media) mediaPreview.appendChild(media);
    }

    function resetForm() {
        form.reset();
        $("homepageUpdateId").value = "";
        $("homepageUpdateFormHeading").textContent = "Create an update";
        $("saveHomepageUpdateButton").textContent = "Publish update";
        $("homepageUpdateRemoveMediaLabel").hidden = true;
        $("homepageUpdateRemoveMedia").checked = false;
        showMediaPreview(null);
        setResponse("");
        form.hidden = true;
    }

    function formatDate(value) {
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return "Date unavailable";
        return new Intl.DateTimeFormat("en-KE", {
            dateStyle: "medium",
            timeStyle: "short"
        }).format(date);
    }

    function editUpdate(update) {
        $("homepageUpdateId").value = String(update.id);
        $("homepageUpdateTitle").value = update.title;
        $("homepageUpdateContent").value = update.content;
        $("homepageUpdatePublished").checked = Boolean(update.is_published);
        $("homepageUpdateFormHeading").textContent = "Edit update";
        $("saveHomepageUpdateButton").textContent = "Save changes";
        $("homepageUpdateRemoveMediaLabel").hidden = !update.media_url;
        $("homepageUpdateRemoveMedia").checked = false;
        showMediaPreview(update);
        setResponse("");
        form.hidden = false;
        $("homepageUpdateTitle").focus();
    }

    async function savePublication(update, published) {
        const body = new FormData();
        body.set("title", update.title);
        body.set("content", update.content);
        body.set("published", String(published));
        body.set("removeMedia", "false");

        await apiRequest(`/admin/updates/${encodeURIComponent(update.id)}`, {
            method: "PUT",
            body,
            timeoutMs: 120000
        });
        await loadUpdates();
        MSWUI.notify(published ? "Update published." : "Update unpublished.", "success");
    }

    function renderUpdates(updates) {
        list.replaceChildren();
        if (!updates.length) {
            list.appendChild(element("p", "homepage-updates-empty", "No updates yet. Create one to publish it on the homepage."));
            return;
        }

        updates.forEach(update => {
            const card = element("article", "homepage-update-admin-card");
            const header = element("div", "homepage-update-admin-header");
            const status = element(
                "span",
                `homepage-update-status ${update.is_published ? "is-published" : "is-draft"}`,
                update.is_published ? "Published" : "Draft"
            );
            const date = element("time", "homepage-update-admin-date", formatDate(update.updated_at));
            header.append(status, date);
            card.appendChild(header);

            const media = makeMedia(
                update,
                "homepage-update-media homepage-update-admin-media"
            );
            if (media) card.appendChild(media);

            card.appendChild(element("h4", "homepage-update-admin-title", update.title));
            card.appendChild(element("p", "homepage-update-admin-content", update.content));

            const actions = element("div", "homepage-update-admin-actions");
            const editButton = element("button", "updates-secondary-button", "Edit");
            editButton.type = "button";
            editButton.addEventListener("click", () => editUpdate(update));
            actions.appendChild(editButton);

            const publishButton = element(
                "button",
                "updates-secondary-button",
                update.is_published ? "Unpublish" : "Publish"
            );
            publishButton.type = "button";
            publishButton.addEventListener("click", async () => {
                publishButton.disabled = true;
                try {
                    await savePublication(update, !update.is_published);
                } catch (error) {
                    MSWUI.notify(error.message, "error");
                    publishButton.disabled = false;
                }
            });
            actions.appendChild(publishButton);

            const deleteButton = element("button", "updates-danger-button", "Delete");
            deleteButton.type = "button";
            deleteButton.addEventListener("click", async () => {
                const confirmed = await MSWUI.confirm(
                    "Permanently delete this update and its uploaded media?",
                    {
                        title: "Delete Homepage Update",
                        confirmText: "Delete",
                        danger: true
                    }
                );
                if (!confirmed) return;

                deleteButton.disabled = true;
                try {
                    await apiRequest(`/admin/updates/${encodeURIComponent(update.id)}`, {
                        method: "DELETE"
                    });
                    MSWUI.notify("Update deleted.", "success");
                    await loadUpdates();
                } catch (error) {
                    MSWUI.notify(error.message, "error");
                    deleteButton.disabled = false;
                }
            });
            actions.appendChild(deleteButton);
            card.appendChild(actions);
            list.appendChild(card);
        });
    }

    async function loadUpdates() {
        if (loading) return;
        loading = true;
        list.replaceChildren(element("p", "homepage-updates-empty", "Loading updates..."));
        try {
            const result = await apiRequest("/admin/updates");
            if (!result.success || !Array.isArray(result.updates)) {
                throw new Error("The updates list could not be loaded.");
            }
            renderUpdates(result.updates);
        } catch (error) {
            list.replaceChildren(element("p", "homepage-updates-error", error.message));
        } finally {
            loading = false;
        }
    }

    $("newHomepageUpdateButton").addEventListener("click", () => {
        resetForm();
        form.hidden = false;
        $("homepageUpdateTitle").focus();
    });

    $("cancelHomepageUpdateButton").addEventListener("click", resetForm);
    $("refreshHomepageUpdatesButton").addEventListener("click", loadUpdates);

    mediaInput.addEventListener("change", () => {
        const file = mediaInput.files[0];
        if (!file) return;
        revokePreviewUrl();
        activePreviewUrl = URL.createObjectURL(file);
        mediaPreview.replaceChildren();
        const preview = file.type.startsWith("image/")
            ? element("img", "homepage-update-media")
            : element("video", "homepage-update-media");
        preview.src = activePreviewUrl;
        if (preview instanceof HTMLImageElement) {
            preview.alt = "Selected update image preview";
        } else {
            preview.controls = true;
            preview.preload = "metadata";
            preview.playsInline = true;
        }
        mediaPreview.hidden = false;
        mediaPreview.appendChild(preview);
        $("homepageUpdateRemoveMedia").checked = false;
    });

    $("homepageUpdateRemoveMedia").addEventListener("change", event => {
        if (event.target.checked) {
            mediaInput.value = "";
            showMediaPreview(null);
        }
    });

    form.addEventListener("submit", async event => {
        event.preventDefault();
        const id = $("homepageUpdateId").value;
        const body = new FormData();
        body.set("title", $("homepageUpdateTitle").value);
        body.set("content", $("homepageUpdateContent").value);
        body.set("published", String($("homepageUpdatePublished").checked));
        body.set("removeMedia", String($("homepageUpdateRemoveMedia").checked));
        if (mediaInput.files[0]) body.set("media", mediaInput.files[0]);

        const saveButton = $("saveHomepageUpdateButton");
        saveButton.disabled = true;
        setResponse("Saving update...");
        try {
            const result = await apiRequest(
                id ? `/admin/updates/${encodeURIComponent(id)}` : "/admin/updates",
                {
                    method: id ? "PUT" : "POST",
                    body,
                    timeoutMs: 120000
                }
            );
            MSWUI.notify(result.message || "Update saved.", "success");
            resetForm();
            await loadUpdates();
        } catch (error) {
            setResponse(error.message, true);
        } finally {
            saveButton.disabled = false;
        }
    });

    window.AdminUpdates = {
        onView(view) {
            if (view === "updates") void loadUpdates();
        },
        refresh: loadUpdates
    };
})();
