"use strict";

document.querySelectorAll(".toggle-password").forEach(button => {
    button.addEventListener("click", function () {
        const passwordInput = document.getElementById(this.dataset.target);
        const visible = passwordInput.type === "password";

        passwordInput.type = visible ? "text" : "password";
        this.textContent = visible ? "Hide" : "Show";
        this.setAttribute(
            "aria-label",
            visible ? "Hide password" : "Show password"
        );
    });
});

const accountForm = document.querySelector(".account-form");

accountForm.addEventListener("submit", async function (event) {
    event.preventDefault();

    const fullName = document.getElementById("fullName").value.trim();
    const email = document.getElementById("email").value.trim();
    const password = document.getElementById("password").value;
    const confirmPassword = document.getElementById("confirmPassword").value;
    const submitButton = accountForm.querySelector(".create-account-button");

    if (password !== confirmPassword) {
        MSWUI.notify("Your passwords do not match. Please try again.", "warning");
        return;
    }

    const passwordBytes = new TextEncoder().encode(password).length;

    if (passwordBytes < 12 || passwordBytes > 72) {
        MSWUI.notify(
            "Your password must contain at least 12 characters and must not exceed 72 bytes.",
            "warning"
        );
        return;
    }

    const originalButtonText = submitButton.textContent;
    submitButton.disabled = true;
    submitButton.textContent = "Creating Account...";

    const controller = new AbortController();
    let registrationTimedOut = false;
    const timeoutId = window.setTimeout(() => {
        registrationTimedOut = true;
        controller.abort();
    }, 30000);

    try {
        if (!navigator.onLine) {
            throw new Error(
                "You appear to be offline. Check your internet connection and try again."
            );
        }

        const response = await fetch(
            window.MSW_API_ORIGIN + "/api/account/register",
            {
                method: "POST",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    full_name: fullName,
                    email,
                    password
                }),
                signal: controller.signal
            }
        );

        const responseText = await response.text();
        let result = {};

        if (responseText) {
            try {
                result = JSON.parse(responseText);
            } catch {
                throw new Error(
                    "The server returned an unreadable response. Please try again later."
                );
            }
        }

        if (!response.ok) {
            throw new Error(
                result.message ||
                (response.status >= 500
                    ? "The server encountered a problem. Please try again later."
                    : `Registration failed (HTTP ${response.status}).`)
            );
        }

        MSWUI.notify(
            result.message ||
                "Your account has been created successfully. You can now log in.",
            "success",
            { duration: 7000 }
        );
        accountForm.reset();
    } catch (error) {
        console.error("Registration error:", error);

        if (registrationTimedOut) {
            MSWUI.notify(
                "Registration timed out. Your account may still have been created. Check your email or try logging in before submitting again.",
                "warning",
                { duration: 9000 }
            );
        } else if (error.name === "AbortError") {
            MSWUI.notify("Registration request was cancelled.", "warning");
        } else if (error instanceof TypeError) {
            MSWUI.notify(
                "Unable to reach the server. Check your connection and try again.",
                "error"
            );
        } else {
            MSWUI.notify(
                error.message || "Registration could not be completed.",
                "error"
            );
        }
    } finally {
        window.clearTimeout(timeoutId);
        submitButton.disabled = false;
        submitButton.textContent = originalButtonText;
    }
});
