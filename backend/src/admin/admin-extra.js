"use strict";

/* =========================================
   MSW ADMIN – ANALYTICS & SERVICES
   Loaded after admin.js; uses its apiRequest(),
   API_BASE and switchView() helpers.
   All charts are plain SVG (no external libraries,
   which the page's Content-Security-Policy blocks).
========================================= */

(() => {
    const SVG_NS = "http://www.w3.org/2000/svg";

    const analytics = {
        days: 30,
        revenueMetric: "revenue",
        growthMetric: "users",
        data: null,
        timer: null,
        loading: false
    };

    const $ = (id) => document.getElementById(id);

    const money = (value) => `KES ${Number(value || 0).toLocaleString("en-KE")}`;
    const number = (value) => Number(value || 0).toLocaleString("en-KE");

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    function svgEl(tag, attributes = {}, className) {
        const node = document.createElementNS(SVG_NS, tag);
        for (const [key, value] of Object.entries(attributes)) {
            node.setAttribute(key, String(value));
        }
        if (className) node.setAttribute("class", className);
        return node;
    }

    function niceMax(value) {
        if (value <= 0) return 4;
        const power = Math.pow(10, Math.floor(Math.log10(value)));
        const fraction = value / power;
        const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10;
        return Math.max(4, nice * power);
    }

    function shortDate(iso) {
        const [y, m, d] = iso.split("-").map(Number);
        return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-GB", {
            day: "numeric",
            month: "short",
            timeZone: "UTC"
        });
    }

    function compact(value) {
        return Intl.NumberFormat("en", { notation: "compact" }).format(value);
    }

    function relativeTime(isoString) {
        const seconds = Math.round((new Date(isoString).getTime() - Date.now()) / 1000);
        const formatter = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
        const steps = [
            ["year", 31536000], ["month", 2592000], ["day", 86400],
            ["hour", 3600], ["minute", 60]
        ];

        for (const [unit, size] of steps) {
            if (Math.abs(seconds) >= size) {
                return formatter.format(Math.round(seconds / size), unit);
            }
        }

        return "just now";
    }

    /* ---------- generic XY chart (line/area or bars) ---------- */

    function drawXYChart(container, points, options) {
        container.replaceChildren();

        const width = Math.max(300, container.clientWidth || 600);
        const height = options.height || 260;
        const pad = { top: 14, right: 14, bottom: 28, left: 46 };
        const innerW = width - pad.left - pad.right;
        const innerH = height - pad.top - pad.bottom;

        const maxValue = niceMax(Math.max(0, ...points.map((p) => p.value)));
        const x = (i) =>
            points.length === 1
                ? pad.left + innerW / 2
                : pad.left + (i / (points.length - 1)) * innerW;
        const y = (v) => pad.top + innerH - (v / maxValue) * innerH;

        const total = points.reduce((sum, p) => sum + p.value, 0);

        const svg = svgEl("svg", {
            viewBox: `0 0 ${width} ${height}`,
            width,
            height,
            role: "img",
            "aria-label": `${options.label}: total ${options.format(total)} over ${points.length} days`
        }, "an-svg");

        // grid + y labels
        for (let i = 0; i <= 4; i++) {
            const value = (maxValue / 4) * i;
            const yy = y(value);
            svg.appendChild(svgEl("line", {
                x1: pad.left, x2: width - pad.right, y1: yy, y2: yy
            }, "an-grid-line"));

            const label = svgEl("text", {
                x: pad.left - 8, y: yy + 4, "text-anchor": "end"
            }, "an-axis-text");
            label.textContent = compact(value);
            svg.appendChild(label);
        }

        // x labels
        const tickCount = Math.min(points.length, width < 480 ? 4 : 7);
        for (let t = 0; t < tickCount; t++) {
            const i = tickCount === 1 ? 0 : Math.round((t / (tickCount - 1)) * (points.length - 1));
            const label = svgEl("text", {
                x: x(i), y: height - 8, "text-anchor": "middle"
            }, "an-axis-text");
            label.textContent = shortDate(points[i].day);
            svg.appendChild(label);
        }

        // data marks
        if (options.type === "bar") {
            const slot = innerW / points.length;
            const barWidth = Math.max(2, Math.min(28, slot * 0.7));

            points.forEach((p, i) => {
                const cx = pad.left + slot * i + slot / 2;
                const barHeight = innerH - (y(p.value) - pad.top);
                svg.appendChild(svgEl("rect", {
                    x: cx - barWidth / 2,
                    y: y(p.value),
                    width: barWidth,
                    height: Math.max(0, barHeight),
                    rx: 2
                }, `an-bar ${options.colorClass}`));
            });
        } else {
            const line = points
                .map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`)
                .join(" ");

            if (points.length > 1) {
                svg.appendChild(svgEl("path", {
                    d: `${line} L${x(points.length - 1)},${y(0)} L${x(0)},${y(0)} Z`
                }, `an-area ${options.colorClass}`));
            }

            svg.appendChild(svgEl("path", { d: line, fill: "none" }, `an-line ${options.colorClass}`));
        }

        // interaction layer
        const crosshair = svgEl("line", {
            y1: pad.top, y2: pad.top + innerH, x1: 0, x2: 0
        }, "an-crosshair");
        crosshair.style.display = "none";

        const dot = svgEl("circle", { r: 5 }, `an-dot ${options.colorClass}`);
        dot.style.display = "none";

        svg.append(crosshair, dot);

        const overlay = svgEl("rect", {
            x: pad.left, y: pad.top, width: innerW, height: innerH, fill: "transparent"
        });
        svg.appendChild(overlay);

        const tooltip = el("div", "an-tooltip");
        tooltip.hidden = true;

        const wrap = el("div", "an-chart-inner");
        wrap.append(svg, tooltip);
        container.appendChild(wrap);

        const show = (clientX) => {
            const rect = svg.getBoundingClientRect();
            const scale = width / rect.width;
            const px = (clientX - rect.left) * scale;

            let index;
            if (options.type === "bar") {
                index = Math.floor((px - pad.left) / (innerW / points.length));
            } else {
                index = Math.round(((px - pad.left) / innerW) * (points.length - 1));
            }

            index = Math.max(0, Math.min(points.length - 1, index));

            const point = points[index];
            const cx = options.type === "bar"
                ? pad.left + (innerW / points.length) * index + innerW / points.length / 2
                : x(index);

            crosshair.setAttribute("x1", cx);
            crosshair.setAttribute("x2", cx);
            crosshair.style.display = "";
            dot.setAttribute("cx", cx);
            dot.setAttribute("cy", y(point.value));
            dot.style.display = "";

            tooltip.replaceChildren(
                el("strong", "", shortDate(point.day)),
                el("span", "", `${options.label}: ${options.format(point.value)}`)
            );
            tooltip.hidden = false;

            const tipX = (cx / scale);
            tooltip.style.left = `${Math.min(Math.max(tipX, 70), rect.width - 70)}px`;
            tooltip.style.top = `${Math.max(0, y(point.value) / scale - 52)}px`;
        };

        const hide = () => {
            crosshair.style.display = "none";
            dot.style.display = "none";
            tooltip.hidden = true;
        };

        overlay.addEventListener("mousemove", (e) => show(e.clientX));
        overlay.addEventListener("mouseleave", hide);
        overlay.addEventListener("touchstart", (e) => show(e.touches[0].clientX), { passive: true });
        overlay.addEventListener("touchmove", (e) => show(e.touches[0].clientX), { passive: true });
        overlay.addEventListener("touchend", hide);
    }

    /* ---------- donut ---------- */

    const STATUS_LABELS = {
        success: "Successful",
        pending: "Pending",
        failed: "Failed",
        abandoned: "Abandoned"
    };

    function drawDonut(container, items) {
        container.replaceChildren();

        const total = items.reduce((sum, item) => sum + item.count, 0);

        if (total === 0) {
            container.appendChild(el("p", "an-empty", "No payments in this period."));
            return;
        }

        const radius = 54;
        const circumference = 2 * Math.PI * radius;

        const svg = svgEl("svg", {
            viewBox: "0 0 140 140", role: "img",
            "aria-label": `${number(total)} payments by status`
        }, "an-donut");

        const centerValue = svgEl("text", { x: 70, y: 70, "text-anchor": "middle" }, "an-donut-value");
        const centerLabel = svgEl("text", { x: 70, y: 88, "text-anchor": "middle" }, "an-donut-label");

        const setCenter = (value, label) => {
            centerValue.textContent = value;
            centerLabel.textContent = label;
        };

        setCenter(number(total), "payments");

        const legend = el("ul", "an-legend");
        const segments = [];
        let offset = 0;

        items.forEach((item) => {
            const length = (item.count / total) * circumference;

            const circle = svgEl("circle", {
                cx: 70, cy: 70, r: radius, fill: "none", "stroke-width": 20,
                "stroke-dasharray": `${Math.max(0, length - 1)} ${circumference}`,
                "stroke-dashoffset": -offset,
                transform: "rotate(-90 70 70)"
            }, `an-seg an-status-${item.status}`);

            offset += length;
            svg.appendChild(circle);

            const row = el("li", "an-legend-item");
            row.tabIndex = 0;
            row.append(
                el("span", `an-swatch an-status-${item.status}`),
                el("span", "an-legend-name", STATUS_LABELS[item.status] || item.status),
                el("strong", "", number(item.count))
            );

            const activate = () => {
                segments.forEach((s) => s.classList.remove("dim"));
                segments.filter((s) => s !== circle).forEach((s) => s.classList.add("dim"));
                setCenter(
                    `${Math.round((item.count / total) * 100)}%`,
                    STATUS_LABELS[item.status] || item.status
                );
            };

            const deactivate = () => {
                segments.forEach((s) => s.classList.remove("dim"));
                setCenter(number(total), "payments");
            };

            [circle, row].forEach((node) => {
                node.addEventListener("mouseenter", activate);
                node.addEventListener("mouseleave", deactivate);
            });
            row.addEventListener("focus", activate);
            row.addEventListener("blur", deactivate);

            segments.push(circle);
            legend.appendChild(row);
        });

        svg.append(centerValue, centerLabel);
        container.append(svg, legend);
    }

    /* ---------- KPI cards ---------- */

    function delta(current, previous) {
        if (!previous) return current > 0 ? { text: "new", cls: "up" } : null;
        const change = Math.round(((current - previous) / previous) * 100);
        if (change === 0) return { text: "0%", cls: "flat" };
        return { text: `${change > 0 ? "▲" : "▼"} ${Math.abs(change)}%`, cls: change > 0 ? "up" : "down" };
    }

    function renderKpis(data) {
        const k = data.kpis;
        const periodLabel = data.days === 365 ? "last year" : `last ${data.days} days`;

        const cards = [
            { label: "Revenue", value: money(k.periodRevenue), sub: periodLabel,
              delta: delta(k.periodRevenue, k.previousRevenue), view: "contributions" },
            { label: "All-time revenue", value: money(k.totalRevenue), sub: "successful payments" },
            { label: "Contributions", value: number(k.periodContributions),
              sub: k.averageContribution ? `avg ${money(k.averageContribution)}` : periodLabel,
              view: "contributions" },
            { label: "Payment success rate",
              value: k.successRate === null ? "—" : `${k.successRate}%`,
              sub: k.pendingPayments ? `${number(k.pendingPayments)} pending` : "none pending",
              warn: k.pendingPayments > 0, view: "contributions" },
            { label: "New users", value: number(k.newUsers),
              sub: `${number(k.totalUsers)} total`, delta: delta(k.newUsers, k.previousUsers), view: "users" },
            { label: "Messages", value: number(k.newMessages),
              sub: `${number(k.totalMessages)} total`, delta: delta(k.newMessages, k.previousMessages),
              view: "messages" },
            { label: "Unread messages", value: number(k.unreadMessages),
              sub: "need a reply", warn: k.unreadMessages > 0, view: "messages" },
            { label: "Testimonials to review", value: number(k.pendingTestimonials),
              sub: "awaiting approval", warn: k.pendingTestimonials > 0, view: "testimonials" }
        ];

        const container = $("anKpis");
        container.replaceChildren();

        cards.forEach((card) => {
            const node = el(card.view ? "button" : "div", `an-kpi${card.warn ? " warn" : ""}`);
            if (card.view) {
                node.type = "button";
                node.addEventListener("click", () => switchView(card.view));
            }

            const top = el("div", "an-kpi-top");
            top.appendChild(el("span", "an-kpi-label", card.label));

            if (card.delta) {
                top.appendChild(el("span", `an-delta ${card.delta.cls}`, card.delta.text));
            }

            node.append(top, el("strong", "an-kpi-value", card.value), el("small", "", card.sub));
            container.appendChild(node);
        });
    }

    /* ---------- lists ---------- */

    function renderTop(data) {
        const container = $("anTop");
        container.replaceChildren();

        const { topContributors, providerRevenue } = data.breakdowns;

        if (topContributors.length === 0) {
            container.appendChild(el("p", "an-empty", "No successful contributions in this period."));
        } else {
            const max = Math.max(...topContributors.map((c) => c.amount));
            const list = el("ul", "an-bars");

            topContributors.forEach((contributor) => {
                const row = el("li");
                const head = el("div", "an-bar-head");
                head.append(el("span", "", contributor.email), el("strong", "", money(contributor.amount)));

                const track = el("div", "an-track");
                const fill = el("div", "an-fill an-c-blue");
                fill.style.width = `${Math.max(4, (contributor.amount / max) * 100)}%`;
                track.appendChild(fill);

                row.append(head, track);
                list.appendChild(row);
            });

            container.appendChild(list);
        }

        if (providerRevenue.length > 0) {
            container.appendChild(el("h4", "an-sub", "By provider"));
            const list = el("ul", "an-legend");

            providerRevenue.forEach((provider) => {
                const row = el("li", "an-legend-item");
                row.append(
                    el("span", "an-legend-name", provider.provider === "daraja" ? "M-Pesa (Daraja)" : "Paystack"),
                    el("strong", "", `${money(provider.amount)} · ${number(provider.count)}`)
                );
                list.appendChild(row);
            });

            container.appendChild(list);
        }
    }

    function renderPipeline(data) {
        const container = $("anPipeline");
        container.replaceChildren();

        const groups = [
            { title: "Contact messages", values: data.breakdowns.messageStatus,
              order: ["unread", "read", "replied", "archived"], view: "messages" },
            { title: "Testimonials", values: data.breakdowns.testimonialStatus,
              order: ["pending", "approved", "rejected"], view: "testimonials" }
        ];

        groups.forEach((group) => {
            const total = group.order.reduce((sum, key) => sum + (group.values[key] || 0), 0);
            container.appendChild(el("h4", "an-sub", `${group.title} (${number(total)})`));

            const list = el("ul", "an-bars");

            group.order.forEach((key) => {
                const count = group.values[key] || 0;
                const row = el("li");
                const head = el("div", "an-bar-head");
                head.append(el("span", "", key[0].toUpperCase() + key.slice(1)), el("strong", "", number(count)));

                const track = el("div", "an-track");
                const fill = el("div", `an-fill an-s-${key}`);
                fill.style.width = total ? `${(count / total) * 100}%` : "0%";
                track.appendChild(fill);

                row.append(head, track);
                row.addEventListener("click", () => switchView(group.view));
                list.appendChild(row);
            });

            container.appendChild(list);
        });
    }

    const FEED_ICONS = { contribution: "💳", message: "✉", user: "👤", testimonial: "⭐" };
    const FEED_VIEWS = { contribution: "contributions", message: "messages", user: "users", testimonial: "testimonials" };

    function renderFeed(data) {
        const list = $("anFeed");
        list.replaceChildren();

        if (data.activity.length === 0) {
            list.appendChild(el("li", "an-empty", "No activity yet."));
            return;
        }

        data.activity.forEach((item) => {
            const row = el("li", "an-feed-item");
            row.tabIndex = 0;

            const text = el("div", "an-feed-text");
            text.append(el("strong", "", item.label), el("small", "", item.actor || ""));

            const time = el("time", "", relativeTime(item.occurred_at));
            time.dateTime = item.occurred_at;
            time.title = new Date(item.occurred_at).toLocaleString("en-KE");

            row.append(el("span", "an-feed-icon", FEED_ICONS[item.type] || "•"), text, time);

            const open = () => switchView(FEED_VIEWS[item.type]);
            row.addEventListener("click", open);
            row.addEventListener("keydown", (e) => { if (e.key === "Enter") open(); });
            list.appendChild(row);
        });
    }

    /* ---------- charts that depend on toggles ---------- */

    function renderCharts() {
        const data = analytics.data;
        if (!data) return;

        const revenueIsMoney = analytics.revenueMetric === "revenue";
        drawXYChart(
            $("anRevenueChart"),
            data.series.revenue.map((row) => ({
                day: row.day,
                value: revenueIsMoney ? row.revenue : row.count
            })),
            {
                type: "line",
                colorClass: "an-c-blue",
                label: revenueIsMoney ? "Revenue" : "Contributions",
                format: revenueIsMoney ? money : number
            }
        );

        const growthIsUsers = analytics.growthMetric === "users";
        drawXYChart(
            $("anGrowthChart"),
            data.series[growthIsUsers ? "users" : "messages"].map((row) => ({
                day: row.day,
                value: row.count
            })),
            {
                type: "bar",
                height: 200,
                colorClass: growthIsUsers ? "an-c-green" : "an-c-amber",
                label: growthIsUsers ? "New users" : "Messages",
                format: number
            }
        );
    }

    function renderAll() {
        const data = analytics.data;
        if (!data) return;

        renderKpis(data);
        renderCharts();
        drawDonut($("anStatusChart"), data.breakdowns.paymentStatus);
        renderTop(data);
        renderPipeline(data);
        renderFeed(data);

        $("anUpdated").textContent =
            `Updated ${new Date(data.generatedAt).toLocaleTimeString("en-KE", { hour: "2-digit", minute: "2-digit" })}`;
    }

    async function loadAnalytics() {
        if (analytics.loading) return;
        analytics.loading = true;

        const error = $("anError");
        const view = $("analyticsView");
        view.setAttribute("aria-busy", "true");

        try {
            analytics.data = await apiRequest(`/admin/analytics?days=${analytics.days}`);
            error.hidden = true;
            renderAll();
        } catch (e) {
            error.textContent = `Unable to load analytics: ${e.message}`;
            error.hidden = false;
        } finally {
            analytics.loading = false;
            view.removeAttribute("aria-busy");
        }
    }

    function setActive(group, attribute, value) {
        group.querySelectorAll("button").forEach((button) => {
            button.classList.toggle("active", button.dataset[attribute] === String(value));
        });
    }

    function startAutoRefresh() {
        stopAutoRefresh();

        analytics.timer = setInterval(() => {
            if (document.hidden) return;
            if (state.currentView !== "analytics") return;
            loadAnalytics();
        }, 60000);
    }

    function stopAutoRefresh() {
        if (analytics.timer) {
            clearInterval(analytics.timer);
            analytics.timer = null;
        }
    }

    async function downloadCsv() {
        const type = $("anExportType").value;
        const button = $("anExportBtn");

        if (button.disabled) return;

        button.disabled = true;

        const controller = new AbortController();
        let timedOut = false;

        const timeoutId = window.setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, 30000);

        try {
            if (!navigator.onLine) {
                throw new Error("You appear to be offline. Check your connection and try again.");
            }

            const response = await fetch(
                `${API_BASE}/admin/export/${encodeURIComponent(type)}`,
                {
                    credentials: "include",
                    signal: controller.signal
                }
            );

            if (!response.ok) {
                let message = "Export failed.";

                try {
                    message = (await response.json()).message || message;
                } catch {
                    // The server did not return JSON.
                }

                throw new Error(message);
            }

            const blob = await response.blob();
            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");

            link.href = url;
            link.download = `${type}-${new Date().toISOString().slice(0, 10)}.csv`;

            document.body.appendChild(link);
            link.click();
            link.remove();

            URL.revokeObjectURL(url);

        } catch (error) {
            const message = timedOut
                ? "The export request timed out. Please check your connection and try again."
                : error.name === "AbortError"
                    ? "The export request was cancelled."
                    : error instanceof TypeError
                        ? "Unable to reach the server. Check your connection and try again."
                        : error.message;

            MSWUI.notify(`Unable to export: ${message}`, "error");

        } finally {
            window.clearTimeout(timeoutId);
            button.disabled = false;
        }
    }

    async function reconcileNow() {
        const button = $("anReconcileBtn");
        button.disabled = true;
        button.textContent = "Reconciling…";

        try {
            const result = await apiRequest("/admin/reconcile", { method: "POST", body: JSON.stringify({}) });
            MSWUI.notify(result.message || "Payment reconciliation completed.", "success");
            await loadAnalytics();
        } catch (e) {
            MSWUI.notify(`Reconciliation failed: ${e.message}`, "error");
        } finally {
            button.disabled = false;
            button.textContent = "⟳ Reconcile payments";
        }
    }

    function initAnalytics() {
        $("analyticsView").querySelector(".an-range").addEventListener("click", (event) => {
            const button = event.target.closest("button[data-days]");
            if (!button) return;

            analytics.days = Number(button.dataset.days);
            setActive(button.parentElement, "days", analytics.days);
            loadAnalytics();
        });

        $("anRevenueToggle").addEventListener("click", (event) => {
            const button = event.target.closest("button[data-metric]");
            if (!button) return;
            analytics.revenueMetric = button.dataset.metric;
            setActive($("anRevenueToggle"), "metric", analytics.revenueMetric);
            renderCharts();
        });

        $("anGrowthToggle").addEventListener("click", (event) => {
            const button = event.target.closest("button[data-metric]");
            if (!button) return;
            analytics.growthMetric = button.dataset.metric;
            setActive($("anGrowthToggle"), "metric", analytics.growthMetric);
            renderCharts();
        });

        $("anAutoRefresh").addEventListener("change", (event) => {
            event.target.checked ? startAutoRefresh() : stopAutoRefresh();
        });

        $("anExportBtn").addEventListener("click", downloadCsv);
        $("anReconcileBtn").addEventListener("click", reconcileNow);

        // Redraw charts when the window (or sidebar layout) changes size.
        let resizeTimer;
        window.addEventListener("resize", () => {
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => {
                if (!$("analyticsView").hidden) renderCharts();
            }, 150);
        });
    }

    /* =========================================
       SERVICES MANAGEMENT
    ========================================= */

    const services = { list: [], editingId: null };

    function showServiceMessage(text) {
        const box = $("svcMessage");
        box.textContent = text || "";
        box.hidden = !text;
    }

    async function loadServices() {
        const body = $("svcTableBody");

        try {
            const result = await apiRequest("/admin/services");
            services.list = result.services;
            showServiceMessage("");
            renderServices();
        } catch (e) {
            body.replaceChildren();
            showServiceMessage(`Unable to load services: ${e.message}`);
        }
    }

    function renderServices() {
        const body = $("svcTableBody");
        body.replaceChildren();

        if (services.list.length === 0) {
            const row = el("tr");
            const cell = el("td", "an-empty", "No services yet. Click “Add service” to create the first one.");
            cell.colSpan = 6;
            row.appendChild(cell);
            body.appendChild(row);
            return;
        }

        services.list.forEach((service) => {
            const row = el("tr");

            const description = String(service.description || "");

            row.append(
                el("td", "", service.icon || "—"),
                el("td", "", service.title),
                el("td", "", description.length > 120 ? `${description.slice(0, 117)}…` : description),
                el("td", "", service.price !== null && service.price !== undefined && service.price !== ""
    ? `KES ${Number(service.price).toLocaleString("en-KE", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      })}`
    : "Quotation"),
                (() => {
                    const cell = el("td");
                    cell.appendChild(el("span", `an-pill ${service.status}`, service.status));
                    return cell;
                })()
            );

            const actions = el("td", "an-row-actions");

            const edit = el("button", "", "Edit");
            edit.type = "button";
            edit.addEventListener("click", () => openServiceDialog(service));

            const toggle = el("button", "", service.status === "active" ? "Hide" : "Show");
            toggle.type = "button";
            toggle.addEventListener("click", () => toggleService(service, toggle));

            const remove = el("button", "an-danger", "Delete");
            remove.type = "button";
            remove.addEventListener("click", () => deleteService(service));

            actions.append(edit, toggle, remove);
            row.appendChild(actions);
            body.appendChild(row);
        });
    }

    function servicePayload(service, overrides = {}) {
        return JSON.stringify({
            title: service.title,
            description: service.description,
            icon: service.icon || null,
            status: service.status,
            price: service.price === "" || service.price === undefined ? null : service.price,
            ...overrides
        });
    }

    async function toggleService(service, button) {
        button.disabled = true;

        try {
            await apiRequest(`/services/${service.id}`, {
                method: "PUT",
                body: servicePayload(service, {
                    status: service.status === "active" ? "inactive" : "active"
                })
            });
            await loadServices();
        } catch (e) {
            showServiceMessage(e.message);
            button.disabled = false;
        }
    }

    async function deleteService(service) {
        if (!(await MSWUI.confirm(`Delete the service “${service.title}”? This cannot be undone.`, { title: "Delete Service", confirmText: "Delete Service", danger: true }))) return;

        try {
            await apiRequest(`/services/${service.id}`, { method: "DELETE" });
            await loadServices();
        } catch (e) {
            showServiceMessage(e.message);
        }
    }

    function openServiceDialog(service) {
        services.editingId = service ? service.id : null;

        $("svcDialogTitle").textContent = service ? "Edit service" : "Add service";
        $("svcTitle").value = service ? service.title : "";
        $("svcDescription").value = service ? service.description : "";
        $("svcIcon").value = service && service.icon ? service.icon : "";
        $("svcPrice").value = service && service.price !== null && service.price !== undefined
    ? service.price
    : "";
        $("svcStatus").value = service ? service.status : "active";
        $("svcFormError").hidden = true;

        $("svcDialog").showModal();
        $("svcTitle").focus();
    }

    function initServices() {
        $("svcAddBtn").addEventListener("click", () => openServiceDialog(null));
        $("svcCancel").addEventListener("click", () => $("svcDialog").close());

        $("svcForm").addEventListener("submit", async (event) => {
            event.preventDefault();

            const saveButton = $("svcSave");
            const errorBox = $("svcFormError");
            saveButton.disabled = true;
            errorBox.hidden = true;

            const payload = JSON.stringify({
    title: $("svcTitle").value.trim(),
    description: $("svcDescription").value.trim(),
    icon: $("svcIcon").value.trim() || null,
    status: $("svcStatus").value,
    price: $("svcPrice").value.trim() === "" ? null : $("svcPrice").value.trim()
});

            try {
                if (services.editingId) {
                    await apiRequest(`/services/${services.editingId}`, { method: "PUT", body: payload });
                } else {
                    await apiRequest("/services", { method: "POST", body: payload });
                }

                $("svcDialog").close();
                await loadServices();
            } catch (e) {
                errorBox.textContent = e.message;
                errorBox.hidden = false;
            } finally {
                saveButton.disabled = false;
            }
        });
    }

    /* =========================================
       PUBLIC HOOKS (called from admin.js)
    ========================================= */

    window.AdminExtra = {
        onView(view) {
            if (view === "analytics") {
                loadAnalytics();
            }

            if (view === "services") {
                loadServices();
            }
        },

        async refresh(view) {
            if (view === "analytics") await loadAnalytics();
            if (view === "services") await loadServices();
        }
    };

    initAnalytics();
    initServices();
})();
