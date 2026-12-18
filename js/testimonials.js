
"use strict";

const TESTIMONIALS_API = window.MSW_API_ORIGIN + "/api/testimonials";

async function loadApprovedTestimonials() {
    const container = document.getElementById("approved-testimonials");

    if (!container) return;

    container.replaceChildren();

    const loading = document.createElement("p");
    loading.textContent = "Loading testimonials...";
    container.appendChild(loading);

    const controller = new AbortController();
    let timedOut = false;

    const timeoutId = window.setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, 30000);

    try {
        if (!navigator.onLine) {
            throw new Error("You appear to be offline.");
        }

        const response = await fetch(TESTIMONIALS_API, {
            signal: controller.signal
        });

        const responseText = await response.text();
        let data = {};

        if (responseText) {
            try {
                data = JSON.parse(responseText);
            } catch {
                throw new Error("The server returned an unreadable response.");
            }
        }

        if (!response.ok || !data.success) {
            throw new Error(
                data.message || "Unable to load testimonials."
            );
        }

        container.replaceChildren();

        if (!Array.isArray(data.testimonials) || data.testimonials.length === 0) {
            const emptyMessage = document.createElement("p");
            emptyMessage.textContent =
                "No approved testimonials are available yet.";

            container.appendChild(emptyMessage);
            return;
        }

        data.testimonials.forEach(item => {
            const card = document.createElement("article");
            card.className = "testimonial-card";

            if (item.client_image) {
                try {
                    const imageUrl = new URL(
                        item.client_image,
                        window.location.href
                    );

                    if (["http:", "https:"].includes(imageUrl.protocol)) {
                        const image = document.createElement("img");
                        image.src = imageUrl.href;
                        image.alt = item.client_name
                            ? `Photo of ${item.client_name}`
                            : "Client photo";
                        image.loading = "lazy";
                        image.className = "testimonial-image";

                        card.appendChild(image);
                    }
                } catch {
                    // Ignore invalid image URLs.
                }
            }

            const quote = document.createElement("blockquote");
            quote.textContent = item.testimonial || "";

            const name = document.createElement("h3");
            name.className = "testimonial-name";
            name.textContent = item.client_name || "Anonymous";

            card.append(quote, name);

            if (item.client_position) {
                const position = document.createElement("p");
                position.className = "testimonial-position";
                position.textContent = item.client_position;

                card.appendChild(position);
            }

            container.appendChild(card);
        });

    } catch (error) {
        console.error("Testimonials loading error:", error);

        container.replaceChildren();

        const errorMessage = document.createElement("p");

        errorMessage.textContent = timedOut
            ? "Loading testimonials timed out. Please refresh the page to try again."
            : error.message || "Testimonials are temporarily unavailable. Please try again later.";

        container.appendChild(errorMessage);

    } finally {
        window.clearTimeout(timeoutId);
    }
}

document.addEventListener("DOMContentLoaded", loadApprovedTestimonials);
