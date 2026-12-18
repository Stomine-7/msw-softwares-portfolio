"use strict";

(() => {
    if (window.MSWUI) return;

    let activeDialog = null;
    let toastContainer = null;

    function getToastContainer() {
        if (toastContainer?.isConnected) return toastContainer;

        toastContainer = document.createElement("div");
        toastContainer.className = "msw-toast-container";
        toastContainer.setAttribute("aria-live", "polite");
        toastContainer.setAttribute("aria-relevant", "additions");

        document.body.appendChild(toastContainer);
        return toastContainer;
    }

    function notify(message, type = "info", options = {}) {
        const allowedTypes = ["success", "error", "warning", "info"];

        if (!allowedTypes.includes(type)) type = "info";

        const toast = document.createElement("div");
        toast.className = `msw-toast msw-toast-${type}`;
        toast.setAttribute("role", type === "error" ? "alert" : "status");

        const content = document.createElement("span");
        content.className = "msw-toast-message";
        content.textContent = String(message || "Something happened.");

        const close = document.createElement("button");
        close.type = "button";
        close.className = "msw-toast-close";
        close.setAttribute("aria-label", "Dismiss notification");
        close.textContent = "×";

        close.addEventListener("click", () => toast.remove());

        toast.append(content, close);
        getToastContainer().appendChild(toast);

        const duration = Number.isFinite(options.duration)
            ? Math.max(0, options.duration)
            : 5000;

        if (duration > 0) {
            window.setTimeout(() => toast.remove(), duration);
        }

        return toast;
    }

    function confirmDialog(message, options = {}) {
        if (activeDialog) {
            return Promise.resolve(false);
        }

        if (!document.body) {
            return Promise.resolve(window.confirm(String(message)));
        }

        return new Promise(resolve => {
            const overlay = document.createElement("div");
            overlay.className = "msw-dialog-overlay";

            const dialog = document.createElement("section");
            dialog.className = "msw-dialog";
            dialog.setAttribute("role", "alertdialog");
            dialog.setAttribute("aria-modal", "true");
            dialog.setAttribute("aria-labelledby", "msw-dialog-title");
            dialog.setAttribute("aria-describedby", "msw-dialog-message");

            const title = document.createElement("h2");
            title.id = "msw-dialog-title";
            title.textContent = options.title || "Please confirm";

            const description = document.createElement("p");
            description.id = "msw-dialog-message";
            description.textContent = String(message);

            const actions = document.createElement("div");
            actions.className = "msw-dialog-actions";

            const cancel = document.createElement("button");
            cancel.type = "button";
            cancel.className = "msw-dialog-cancel";
            cancel.textContent = options.cancelText || "Cancel";

            const approve = document.createElement("button");
            approve.type = "button";
            approve.className = "msw-dialog-confirm";
            approve.textContent = options.confirmText || "Continue";

            if (options.danger) {
                approve.classList.add("msw-dialog-danger");
            }

            actions.append(cancel, approve);
            dialog.append(title, description, actions);
            overlay.appendChild(dialog);
            document.body.appendChild(overlay);

            activeDialog = overlay;

            const previousFocus = document.activeElement;

            function finish(result) {
                if (!activeDialog) return;

                activeDialog = null;
                overlay.remove();
                document.removeEventListener("keydown", onKeyDown);

                if (previousFocus?.isConnected) {
                    previousFocus.focus();
                }

                resolve(result);
            }

            function onKeyDown(event) {
                if (event.key === "Escape") {
                    event.preventDefault();
                    finish(false);
                    return;
                }

                if (event.key === "Tab") {
                    event.preventDefault();
                    (document.activeElement === approve ? cancel : approve).focus();
                }
            }

            cancel.addEventListener("click", () => finish(false));
            approve.addEventListener("click", () => finish(true));

            overlay.addEventListener("click", event => {
                if (event.target === overlay) finish(false);
            });

            document.addEventListener("keydown", onKeyDown);
            cancel.focus();
        });
    }

        function promptDialog(message, options = {}) {
        if (activeDialog) {
            return Promise.resolve(null);
        }

        if (!document.body) {
            return Promise.resolve(
                window.prompt(String(message), options.defaultValue || "")
            );
        }

        return new Promise(resolve => {
            const overlay = document.createElement("div");
            overlay.className = "msw-dialog-overlay";

            const dialog = document.createElement("section");
            dialog.className = "msw-dialog";
            dialog.setAttribute("role", "dialog");
            dialog.setAttribute("aria-modal", "true");
            dialog.setAttribute("aria-labelledby", "msw-prompt-title");
            dialog.setAttribute("aria-describedby", "msw-prompt-message");

            const title = document.createElement("h2");
            title.id = "msw-prompt-title";
            title.textContent = options.title || "Enter information";

            const description = document.createElement("p");
            description.id = "msw-prompt-message";
            description.textContent = String(message);

            const input = document.createElement("textarea");
            input.className = "msw-dialog-input";
            input.value = options.defaultValue || "";
            input.rows = options.rows || 5;
            input.maxLength = options.maxLength || 10000;
            input.setAttribute(
                "aria-label",
                options.inputLabel || "Your message"
            );

            const actions = document.createElement("div");
            actions.className = "msw-dialog-actions";

            const cancel = document.createElement("button");
            cancel.type = "button";
            cancel.className = "msw-dialog-cancel";
            cancel.textContent = options.cancelText || "Cancel";

            const approve = document.createElement("button");
            approve.type = "button";
            approve.className = "msw-dialog-confirm";
            approve.textContent = options.confirmText || "Save";

            actions.append(cancel, approve);
            dialog.append(title, description, input, actions);
            overlay.appendChild(dialog);
            document.body.appendChild(overlay);

            activeDialog = overlay;

            const previousFocus = document.activeElement;

            function finish(result) {
                if (activeDialog !== overlay) return;

                activeDialog = null;
                overlay.remove();
                document.removeEventListener("keydown", onKeyDown);

                if (previousFocus?.isConnected) {
                    previousFocus.focus();
                }

                resolve(result);
            }

            function onKeyDown(event) {
                if (event.key === "Escape") {
                    event.preventDefault();
                    finish(null);
                    return;
                }

                if (event.key === "Tab") {
                    const focusable = [input, cancel, approve];
                    const currentIndex = focusable.indexOf(
                        document.activeElement
                    );

                    if (event.shiftKey) {
                        event.preventDefault();
                        focusable[
                            currentIndex <= 0
                                ? focusable.length - 1
                                : currentIndex - 1
                        ].focus();
                    } else {
                        event.preventDefault();
                        focusable[
                            currentIndex >= focusable.length - 1
                                ? 0
                                : currentIndex + 1
                        ].focus();
                    }
                }

                if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                    event.preventDefault();
                    finish(input.value);
                }
            }

            cancel.addEventListener("click", () => finish(null));
            approve.addEventListener("click", () => finish(input.value));

            overlay.addEventListener("click", event => {
                if (event.target === overlay) finish(null);
            });

            document.addEventListener("keydown", onKeyDown);
            input.focus();
            input.setSelectionRange(input.value.length, input.value.length);
        });
    }
    window.MSWUI = Object.freeze({
        notify,
        confirm: confirmDialog,
        prompt: promptDialog
    });
})();
