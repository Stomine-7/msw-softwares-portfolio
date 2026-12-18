"use strict";

/*
 * Visitor dashboard extras: tabs, stats, email verification, profile editing,
 * testimonial management, message / contribution history and account security.
 * Everything is rendered with textContent / DOM APIs (never innerHTML).
 */
(() => {
    const API = window.MSW_API_ORIGIN + "/api";
    const $ = (id) => document.getElementById(id);

    const state = {
        summary: null,
        loaded: { messages: false, contributions: false }
    };

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    async function api(path, options = {}) {
        if (!navigator.onLine) {
            const error = new Error(
                "You appear to be offline. Check your internet connection and try again."
            );
            error.code = "NETWORK_OFFLINE";
            throw error;
        }

        const controller = new AbortController();
        let requestTimedOut = false;

        const timeoutMs = Number.isFinite(options.timeoutMs)
            ? Math.max(1000, options.timeoutMs)
            : 30000;

        const timeoutId = window.setTimeout(() => {
            requestTimedOut = true;
            controller.abort();
        }, timeoutMs);

        try {
            const requestOptions = { ...options };
            delete requestOptions.timeoutMs;

            const response = await fetch(`${API}${path}`, {
                credentials: "include",
                ...requestOptions,
                headers: {
                    ...(options.body ? { "Content-Type": "application/json" } : {}),
                    ...options.headers
                },
                signal: controller.signal
            });

            const responseText = await response.text();
            let data = {};

            if (responseText) {
                try {
                    data = JSON.parse(responseText);
                } catch {
                    if (response.ok) {
                        throw new Error(
                            "The server returned an unreadable response. Please refresh and check the result."
                        );
                    }
                }
            }

            if (response.status === 401) {
                window.MSWUI.notify(
    "You have logged out successfully.",
    "success",
    { duration: 2000 }
);

setTimeout(() => {
    window.location.replace("login.html");
}, 1500);

                const error = new Error("Your session has expired. Please log in again.");
                error.code = "SESSION_EXPIRED";
                error.status = 401;
                throw error;
            }

            if (!response.ok) {
                const error = new Error(
                    data.message ||
                    (response.status >= 500
                        ? "The server encountered a problem. Please try again shortly."
                        : `Request failed (HTTP ${response.status}).`)
                );

                error.code = data.code || "HTTP_ERROR";
                error.status = response.status;
                throw error;
            }

            return data;

        } catch (error) {
            if (requestTimedOut) {
                const timeoutError = new Error(
                    "The request timed out. The server may still have completed the operation. Refresh the relevant section and check its status before trying again."
                );
                timeoutError.code = "REQUEST_TIMEOUT";
                throw timeoutError;
            }

            if (error.name === "AbortError") {
                const abortError = new Error("The request was cancelled.");
                abortError.code = "REQUEST_ABORTED";
                throw abortError;
            }

            if (error instanceof TypeError) {
                const networkError = new Error(
                    "Unable to reach the server. Check your internet connection and try again."
                );
                networkError.code = "NETWORK_ERROR";
                throw networkError;
            }

            throw error;

        } finally {
            window.clearTimeout(timeoutId);
        }
    }

    function flash(box, message, type) {
        box.textContent = message;
        box.className = `dashboard-message ${type}`;
    }

    const money = (value) => `KES ${Number(value || 0).toLocaleString("en-KE")}`;

    const date = (value) =>
        value
            ? new Date(value).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })
            : "—";

    /* ---------- tabs ---------- */

    function showTab(name) {
        const valid = ["overview", "testimonials", "messages", "contributions", "security"];
        if (!valid.includes(name)) name = "overview";

        document.querySelectorAll("[data-panel]").forEach((panel) => {
            panel.hidden = panel.dataset.panel !== name;
        });

        document.querySelectorAll("#dxTabs button").forEach((button) => {
            button.classList.toggle("active", button.dataset.tab === name);
        });

        if (location.hash !== `#${name}`) {
            history.replaceState(null, "", `#${name}`);
        }

        if (name === "messages") loadMessages();
        if (name === "contributions") loadContributions();
    }

    /* ---------- summary / verification ---------- */

    function lockedBox(message) {
        const box = el("div", "dx-locked");
        box.appendChild(el("p", "", message));

        const button = el("button", "dx-secondary", "Send verification email");
        button.type = "button";
        button.addEventListener("click", sendVerification);
        box.appendChild(button);
        return box;
    }

    function renderStats() {
        const summary = state.summary;
        const container = $("dxStats");
        container.replaceChildren();

        const t = summary.testimonials;
        const cards = [
            {
                label: "Email status",
                value: summary.emailVerified ? "Verified ✓" : "Not verified",
                sub: summary.emailVerified ? "All features unlocked" : "Verify to unlock history",
                tab: "security"
            },
            {
                label: "Testimonials",
                value: String(t.approved + t.pending + t.rejected),
                sub: `${t.approved} published · ${t.pending} in review`,
                tab: "testimonials"
            },
            {
                label: "Messages sent",
                value: summary.messages === null ? "—" : String(summary.messages),
                sub: summary.emailVerified ? "via the contact form" : "verify email to view",
                tab: "messages"
            },
            {
                label: "Contributions",
                value: summary.contributions ? money(summary.contributions.total) : "—",
                sub: summary.contributions
                    ? `${summary.contributions.count} successful payment(s)`
                    : "verify email to view",
                tab: "contributions"
            }
        ];

        cards.forEach((card) => {
            const node = el("button", "dx-stat");
            node.type = "button";
            node.append(el("span", "", card.label), el("strong", "", card.value), el("small", "", card.sub));
            node.addEventListener("click", () => showTab(card.tab));
            container.appendChild(node);
        });

        const verifiedBadge = document.createElement("img");
verifiedBadge.src = summary.emailVerified
    ? "assets/badges/verified-blue.svg"
    : "assets/badges/unverified-green.svg";
verifiedBadge.alt = summary.emailVerified
    ? "Verified email"
    : "Email not verified";
verifiedBadge.title = verifiedBadge.alt;
verifiedBadge.width = 22;
verifiedBadge.height = 22;
verifiedBadge.style.verticalAlign = "middle";

const verificationLabel = document.createElement("span");
verificationLabel.textContent = summary.emailVerified
    ? "Verified"
    : "Not verified";

const verificationDisplay = $("accountVerified");
verificationDisplay.replaceChildren(verifiedBadge, document.createTextNode(" "), verificationLabel);
        $("verifyBanner").hidden = summary.emailVerified;
    }

    async function loadSummary() {
        try {
            const data = await api("/account/summary");
            state.summary = data.summary;
            renderStats();
        } catch (error) {
            console.error("Summary error:", error);
        }
    }

    let verifyCooldown = null;


    async function sendVerification() {
        const banner = $("verifyBanner");
        const buttons = [
            $("sendVerificationButton"),
            ...document.querySelectorAll(".dx-locked button")
        ];

        buttons.forEach((button) => {
            button.disabled = true;
        });

        try {
            const data = await api("/account/send-verification", {
                method: "POST",
                body: "{}"
            });

            if (
                data.message &&
                data.message.toLowerCase().includes("already verified")
            ) {
                banner.hidden = true;
                $("accountVerified").textContent = "Verified ✓";
                return;
            }

            banner.querySelector("span").textContent = data.message;

        } catch (error) {
            banner.querySelector("span").textContent = error.message;

        } finally {
            clearTimeout(verifyCooldown);

            verifyCooldown = setTimeout(() => {
                buttons.forEach((button) => {
                    button.disabled = false;
                });
            }, 60000);
        }
    }


    /* ---------- profile ---------- */


    async function loadProfile() {
        try {
            const data = await api("/account/me");

            if (!data.user) {
                throw new Error("Your account details could not be retrieved.");
            }

            const user = data.user;

            $("accountName").textContent = user.full_name || "Not available";
            $("accountEmail").textContent = user.email || "Not available";
            $("accountDate").textContent = date(user.created_at);

            $("welcomeMessage").textContent =
                `Welcome, ${user.full_name || "User"}!`;

            const badge = $("accountVerificationBadge");

            const badgeImages = {
                verified: "assets/badges/verified-blue.svg",
                unverified: "assets/badges/unverified-green.svg",
                admin: "assets/badges/admin-grey.svg",
                delegated_admin: "assets/badges/admin-yellow.svg"
            };

            const badgeType = user.verification_badge;
            const badgeImage = badgeImages[badgeType];

            if (badgeImage) {
                badge.src = badgeImage;
                badge.alt = badgeType === "verified"
                    ? "Verified account"
                    : badgeType === "unverified"
                        ? "Unverified account"
                        : "Administrator account";

                badge.title = badge.alt;
                badge.hidden = false;
            } else {
                badge.hidden = true;
            }

        } catch (error) {
            console.error("Account profile loading error:", error);

            $("accountName").textContent = "Unable to load";
            $("accountEmail").textContent = "Unable to load";
            $("accountDate").textContent = "Unable to load";
        }
    }

    function initProfile() {
        const form = $("profileForm");

        $("editProfileButton").addEventListener("click", () => {
            $("profileName").value = $("accountName").textContent.trim();
            form.hidden = false;
            $("profileName").focus();
        });

        $("profileCancel").addEventListener("click", () => { form.hidden = true; });

        form.addEventListener("submit", async (event) => {
            event.preventDefault();
            $("profileSave").disabled = true;

            try {
                const data = await api("/account/profile", {
                    method: "PATCH",
                    body: JSON.stringify({ full_name: $("profileName").value })
                });

                $("accountName").textContent = data.user.full_name;
                $("welcomeMessage").textContent = `Welcome, ${data.user.full_name}!`;
                form.hidden = true;
                flash($("profileMessage"), data.message, "success");
            } catch (error) {
                flash($("profileMessage"), error.message, "error");
            } finally {
                $("profileSave").disabled = false;
            }
        });
    }

    /* ---------- my testimonials ---------- */

    async function loadTestimonials() {
        const list = $("myTestimonials");

        try {
            const data = await api("/account/testimonials");
            list.replaceChildren();

            if (data.testimonials.length === 0) {
                list.appendChild(el("p", "", "You have not submitted a testimonial yet."));
                return;
            }

            data.testimonials.forEach((item) => list.appendChild(testimonialCard(item)));
        } catch (error) {
            list.textContent = error.message;
        }
    }

    function testimonialCard(item) {
        const card = el("article", "dx-item");

        const head = el("div", "dx-item-head");
        head.append(el("span", `dx-pill ${item.status}`, item.status), el("small", "", date(item.created_at)));
        card.appendChild(head);

        if (item.client_position) {
            card.appendChild(el("small", "", item.client_position));
        }

        card.appendChild(el("p", "", item.testimonial));

        const actions = el("div", "dx-item-actions");

        const edit = el("button", "dx-secondary", "Edit");
        edit.type = "button";
        edit.addEventListener("click", () => card.replaceWith(testimonialEditor(item)));

        const remove = el("button", "dx-danger", "Delete");
        remove.type = "button";
        remove.addEventListener("click", async () => {
            if (!(await MSWUI.confirm("Delete this testimonial? This cannot be undone.", { title: "Delete Testimonial", confirmText: "Delete", danger: true }))) return;

            remove.disabled = true;

            try {
                const data = await api(`/account/testimonials/${item.id}`, { method: "DELETE" });
                flash($("myTestimonialsMessage"), data.message, "success");
                await Promise.all([loadTestimonials(), loadSummary()]);
            } catch (error) {
                flash($("myTestimonialsMessage"), error.message, "error");
                remove.disabled = false;
            }
        });

        actions.append(edit, remove);
        card.appendChild(actions);
        return card;
    }

    function testimonialEditor(item) {
        const form = el("form", "dx-item testimonial-form");

        const position = el("input");
        position.type = "text";
        position.maxLength = 120;
        position.placeholder = "Position or organisation (optional)";
        position.value = item.client_position || "";
        position.setAttribute("aria-label", "Position or organisation");

        const text = el("textarea");
        text.minLength = 20;
        text.maxLength = 2000;
        text.required = true;
        text.value = item.testimonial;
        text.setAttribute("aria-label", "Testimonial");

        const actions = el("div", "dx-inline-actions");
        const save = el("button", "testimonial-submit", "Save changes");
        save.type = "submit";
        const cancel = el("button", "dx-secondary", "Cancel");
        cancel.type = "button";
        cancel.addEventListener("click", () => form.replaceWith(testimonialCard(item)));
        actions.append(save, cancel);

        form.append(position, text, actions);

        form.addEventListener("submit", async (event) => {
            event.preventDefault();
            save.disabled = true;

            try {
                const data = await api(`/account/testimonials/${item.id}`, {
                    method: "PUT",
                    body: JSON.stringify({
                        testimonial: text.value,
                        client_position: position.value
                    })
                });

                flash($("myTestimonialsMessage"), data.message, "success");
                await Promise.all([loadTestimonials(), loadSummary()]);
            } catch (error) {
                flash($("myTestimonialsMessage"), error.message, "error");
                save.disabled = false;
            }
        });

        return form;
    }

    /* ---------- messages ---------- */

    async function loadMessages(force = false) {
        if (state.loaded.messages && !force) return;

        const list = $("myMessages");

        try {
            const data = await api("/account/messages");
            list.replaceChildren();
            state.loaded.messages = true;

            if (data.messages.length === 0) {
                list.appendChild(el("p", "", "You have not sent any messages with this email address."));
                return;
            }

            data.messages.forEach((message) => {
                const card = el("article", "dx-item");
                const head = el("div", "dx-item-head");
                head.append(
                    el("strong", "", message.subject),
                    el("span", `dx-pill ${message.status}`, message.status)
                );

                card.append(head, el("small", "", date(message.created_at)), el("p", "", message.message));

                message.replies.forEach((reply) => {
                    const box = el("div", "dx-reply");
                    box.append(
                        el("strong", "", "Reply"),
                        el("small", "", ` · ${date(reply.sent_at)}`),
                        el("p", "", reply.body)
                    );
                    card.appendChild(box);
                });

                list.appendChild(card);
            });
        } catch (error) {
            list.replaceChildren();

            if (error.code === "EMAIL_NOT_VERIFIED") {
                list.appendChild(lockedBox("Verify your email address to see your messages and our replies."));
            } else {
                list.textContent = error.message;
            }
        }
    }

    /* ---------- contributions ---------- */

    async function loadContributions(force = false) {
        if (state.loaded.contributions && !force) return;

        const list = $("myContributions");

        try {
            const data = await api("/account/contributions");
            list.replaceChildren();
            state.loaded.contributions = true;

            if (data.contributions.length === 0) {
                list.appendChild(el("p", "", "No contributions found for this email address yet."));
                return;
            }

            const wrap = el("div", "dx-table-wrap");
            const table = el("table", "dx-table");
            const headRow = el("tr");

            ["Date", "Amount", "Method", "Status", "M-Pesa receipt", "Reference"].forEach((title) => {
                headRow.appendChild(el("th", "", title));
            });

            const thead = el("thead");
            thead.appendChild(headRow);
            const tbody = el("tbody");

            data.contributions.forEach((item) => {
                const row = el("tr");
                const status = el("td");
                status.appendChild(el("span", `dx-pill ${item.status}`, item.status));

                row.append(
                    el("td", "", date(item.paid_at || item.created_at)),
                    el("td", "", money(item.amount_kes)),
                    el("td", "", item.payment_provider === "daraja" ? "M-Pesa" : "Paystack"),
                    status,
                    el("td", "", item.mpesa_receipt_number || "—"),
                    el("td", "", item.reference)
                );

                tbody.appendChild(row);
            });

            table.append(thead, tbody);
            wrap.appendChild(table);
            list.appendChild(wrap);
        } catch (error) {
            list.replaceChildren();

            if (error.code === "EMAIL_NOT_VERIFIED") {
                list.appendChild(lockedBox("Verify your email address to see your contribution history."));
            } else {
                list.textContent = error.message;
            }
        }
    }

    /* ---------- security ---------- */

    function initSecurity() {
        $("logoutOthersButton").addEventListener("click", async () => {
            const button = $("logoutOthersButton");

            if (button.disabled) return;

            const originalText = button.textContent;
            button.disabled = true;
            button.textContent = "Signing out other sessions...";

            try {
                const data = await api("/account/logout-others", {
                    method: "POST",
                    body: "{}"
                });

                flash($("sessionsMessage"), data.message, "success");

            } catch (error) {
                const message = error.code === "REQUEST_TIMEOUT"
                    ? "The request timed out. Other sessions may already have been signed out. Refresh this section to check."
                    : error.message;

                flash($("sessionsMessage"), message, "error");

            } finally {
                button.disabled = false;
                button.textContent = originalText;
            }
        });

        const dialog = $("deleteDialog");

        $("deleteAccountButton").addEventListener("click", () => {
            $("deleteForm").reset();
            $("deleteError").hidden = true;
            dialog.showModal();
            $("deletePassword").focus();
        });

        $("deleteCancel").addEventListener("click", () => dialog.close());

        $("deleteForm").addEventListener("submit", async (event) => {
            event.preventDefault();

            const button = $("deleteConfirm");

            if (button.disabled) return;

            button.disabled = true;
            button.textContent = "Deleting account...";
            $("deleteError").hidden = true;

            try {
                await api("/account", {
                    method: "DELETE",
                    body: JSON.stringify({ password: $("deletePassword").value })
                });

                window.location.replace("index.html");

            } catch (error) {
                $("deleteError").textContent = error.code === "REQUEST_TIMEOUT"
                    ? "The request timed out. Your account may already have been deleted. Try signing in before attempting deletion again."
                    : error.message;

                $("deleteError").hidden = false;

                if (error.code === "REQUEST_TIMEOUT") {
                    button.disabled = true;
                    button.textContent = "Check account status";
                } else {
                    button.disabled = false;
                    button.textContent = "Delete my account";
                }
            }
        });
    }

    /* ---------- theme ---------- */

    function initTheme() {
        const button = $("themeToggle");

        const apply = () => {
            const dark = localStorage.getItem("theme") === "dark";
            document.body.classList.toggle("dark-mode", dark);
            button.textContent = dark ? "☀️" : "🌙";
            button.setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
        };

        button.addEventListener("click", () => {
            try {
                localStorage.setItem(
                    "theme",
                    localStorage.getItem("theme") === "dark" ? "light" : "dark"
                );
            } catch {
                // Storage can be unavailable (private mode); the toggle just won't persist.
            }
            apply();
        });

        apply();
    }


    async function logoutAccount() {
        const button = $("logoutButton");

        if (button.disabled) return;

        button.disabled = true;
        const originalText = button.textContent;
        button.textContent = "Logging out...";

        try {
            await api("/account/logout", {
                method: "POST",
                body: "{}"
            });

            window.MSWUI.notify(
    "You have logged out successfully.",
    "success",
    { duration: 4000 }
);

setTimeout(() => {
    window.location.replace("login.html");
}, 3000);

        } catch (error) {
            console.error("Account logout error:", error);

            button.disabled = false;
            button.textContent = originalText;

            window.MSWUI.notify(
    error.message || "Unable to log out. Please try again.",
    "error"
);
        }
    }

    /* ---------- start ---------- */

    document.addEventListener("DOMContentLoaded", () => {
        $("logoutButton").addEventListener("click", logoutAccount);
        document.querySelectorAll("#dxTabs button").forEach((button) => {
            button.addEventListener("click", () => showTab(button.dataset.tab));
        });

        $("sendVerificationButton").addEventListener("click", sendVerification);

        initProfile();
        loadProfile();
        initSecurity();
        initTheme();

        document.addEventListener("account:testimonial-saved", () => {
            loadTestimonials();
            loadSummary();
        });

        window.addEventListener("hashchange", () => showTab(location.hash.slice(1)));

        showTab(location.hash.slice(1) || "overview");
        loadSummary();
        loadTestimonials();
    });
})();
