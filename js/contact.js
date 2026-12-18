
"use strict";

const contactForm = document.getElementById("contactForm");
const contactResponse = document.getElementById("contactResponse");

if (contactForm && contactResponse) {
    contactForm.addEventListener("submit", async (event) => {
        event.preventDefault();

        const submitButton = contactForm.querySelector(
            'button[type="submit"], input[type="submit"]'
        );

        if (submitButton?.disabled) return;

        const formData = new FormData(contactForm);

        const body = {
            name: formData.get("name"),
            email: formData.get("email"),
            subject: formData.get("subject"),
            message: formData.get("message")
        };

        const originalButtonText = submitButton
            ? (submitButton.textContent || submitButton.value)
            : "";

        if (submitButton) {
            submitButton.disabled = true;

            if (submitButton.tagName === "INPUT") {
                submitButton.value = "Sending...";
            } else {
                submitButton.textContent = "Sending...";
            }
        }

        contactResponse.textContent = "Sending your message...";
        contactResponse.className = "contact-loading";

        const controller = new AbortController();
        let timedOut = false;

        const timeoutId = window.setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, 30000);

        try {
            if (!navigator.onLine) {
                throw new Error(
                    "You appear to be offline. Check your connection and try again."
                );
            }

            const response = await fetch(
                window.MSW_API_ORIGIN + "/api/contact-messages",
                {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify(body),
                    signal: controller.signal
                }
            );

            const responseText = await response.text();
            let result = {};

            if (responseText) {
                try {
                    result = JSON.parse(responseText);
                } catch {
                    if (response.ok) {
                        throw new Error(
                            "The server returned an unreadable response. Please try again."
                        );
                    }
                }
            }

            if (!response.ok) {
                throw new Error(
                    result.message ||
                    (response.status >= 500
                        ? "The server encountered a problem. Please try again later."
                        : `Message submission failed (HTTP ${response.status}).`)
                );
            }

            contactResponse.textContent =
                result.message || "Your message was sent successfully.";

            contactResponse.className = "contact-success";

            contactForm.reset();

        } catch (error) {
            console.error("Contact form error:", error);

            let message;

            if (timedOut) {
                message =
                    "The request timed out. Your message may already have been received. Please check before submitting again.";
            } else if (error.name === "AbortError") {
                message = "The request was cancelled.";
            } else if (error instanceof TypeError) {
                message =
                    "Unable to reach the server. Check your internet connection and try again.";
            } else {
                message =
                    error.message || "Something went wrong. Please try again.";
            }

            contactResponse.textContent = message;
            contactResponse.className = "contact-error";

        } finally {
            window.clearTimeout(timeoutId);

            if (submitButton) {
                submitButton.disabled = false;

                if (submitButton.tagName === "INPUT") {
                    submitButton.value = originalButtonText;
                } else {
                    submitButton.textContent = originalButtonText;
                }
            }
        }
    });
}
