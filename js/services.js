
"use strict";

(async () => {
    const list = document.getElementById("services-list");
    const pricesBody = document.getElementById("prices-list");

    if (!list && !pricesBody) return;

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

        const response = await fetch(
            window.MSW_API_ORIGIN + "/api/services",
            { signal: controller.signal }
        );

        const responseText = await response.text();
        let data = {};

        if (responseText) {
            try {
                data = JSON.parse(responseText);
            } catch {
                throw new Error("The server returned an unreadable response.");
            }
        }

        if (!response.ok) {
            throw new Error(
                data.message || "Unable to load services."
            );
        }

        if (
            !data.success ||
            !Array.isArray(data.services) ||
            data.services.length === 0
        ) {
            return;
        }

        if (list) {
            list.replaceChildren();

            data.services.forEach(service => {
                const item = document.createElement("li");

                const title = document.createElement("strong");
                title.textContent =
                    `${service.icon ? `${service.icon} ` : ""}${service.title}`;

                item.appendChild(title);

                if (service.description) {
                    const description = document.createElement("span");
                    description.className = "service-description";
                    description.textContent = ` — ${service.description}`;
                    item.appendChild(description);
                }

                list.appendChild(item);
            });
        }

        if (pricesBody) {
            pricesBody.replaceChildren();

            const formatter = new Intl.NumberFormat("en-KE", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2
            });

            data.services.forEach(service => {
                const row = document.createElement("tr");

                const name = document.createElement("td");
                name.textContent = service.title || "";

                const description = document.createElement("td");
                description.textContent = service.description || "";

                const price = document.createElement("td");

                const hasPrice =
                    service.price !== null &&
                    service.price !== undefined &&
                    service.price !== "";

                price.textContent = hasPrice
                    ? `KES ${formatter.format(Number(service.price))}`
                    : "Request a quotation";

                row.append(name, description, price);
                pricesBody.appendChild(row);
            });
        }

    } catch (error) {
        console.warn(
            timedOut
                ? "Services request timed out; showing default services."
                : "Could not load services; showing default services.",
            error
        );

    } finally {
        window.clearTimeout(timeoutId);
    }
})();
