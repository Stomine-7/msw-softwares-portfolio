
"use strict";

/* =========================================
   MSW ADMIN DASHBOARD
========================================= */

// Backend API address
const API_BASE = (() => {
    const host = window.location.hostname;
    const isLocal = host === "localhost" || host === "127.0.0.1";

    // Served by the backend (or any production host): same origin.
    // Opened through a dev server on another port: talk to the API on :3000.
    if (isLocal && window.location.port !== "3000") {
        return `${window.location.protocol}//${host}:3000/api`;
    }

    return `${window.location.origin}/api`;
})();

// Application state
const state = {
    currentAdmin: null,

    currentPage: 1,
    totalPages: 1,
    currentMessageId: null,
    currentView: "overview",
    search: "",
    status: "",

    usersPage: 1,
    usersTotalPages: 1,
    usersSearch: "",
    usersStatus: "all",

    contributionsPage: 1,
    contributionsTotalPages: 1,
    contributionsSearch: "",
    contributionsStatus: "all",
    contributionsProvider: "all"
};

// =========================================
// ADMINISTRATOR ACCESS CONTROL (UI)
// =========================================

function isSuperAdmin() {
    return state.currentAdmin?.admin_type === "super_admin";
}

function hasPermission(permission) {
    if (!state.currentAdmin) {
        return false;
    }

    if (isSuperAdmin()) {
        return true;
    }

    return Array.isArray(state.currentAdmin.permissions) &&
        state.currentAdmin.permissions.includes(permission);
}


   function canAccessView(view) {

    // MSW Chat is available to every authenticated administrator.
    // It is independent of website-management permissions.
    if (view === "chat") {
        return true;
    }

    // These sections remain Super Admin-only.
    if (view === "administrators" || view === "settings") {
        return isSuperAdmin();
    }

    const viewPermissions = {
        messages: "manage_messages",
        users: "manage_users",
        testimonials: "manage_testimonials",
        contributions: "manage_contributions",
        analytics: "view_analytics",
        services: "manage_services",
        updates: "manage_updates"
    };

    const permission = viewPermissions[view];

    return !permission || hasPermission(permission);
}
function applyAdminPermissions() {

    document.querySelectorAll("[data-permission]").forEach(element => {
        element.hidden = !hasPermission(element.dataset.permission);
    });

    document.querySelectorAll("[data-super-admin]").forEach(element => {
        element.hidden = !isSuperAdmin();
    });

    document.querySelectorAll(".nav-link[data-view]").forEach(link => {
        link.hidden = !canAccessView(link.dataset.view);
    });
}

// =========================================
// DOM ELEMENTS
// =========================================

const loginSection = document.getElementById("loginSection");
const dashboardSection = document.getElementById("dashboardSection");

const loginForm = document.getElementById("loginForm");
const loginButton = document.getElementById("loginButton");
const loginResponse = document.getElementById("loginResponse");

const logoutButton = document.getElementById("logoutButton");
const refreshButton = document.getElementById("refreshButton");

const adminName = document.getElementById("adminName");
const adminEmail = document.getElementById("adminEmail");
const adminVerificationBadge =
    document.getElementById("adminVerificationBadge");

const overviewView = document.getElementById("overviewView");

const messagesView = document.getElementById("messagesView");
const usersView = document.getElementById("usersView");
const testimonialsView = document.getElementById("testimonialsView");
const contributionsView = document.getElementById("contributionsView");

const contributionsTableBody =
    document.getElementById("contributionsTableBody");
const searchContributionsInput =
    document.getElementById("searchContributions");
const contributionStatusFilter =
    document.getElementById("contributionStatusFilter");
const contributionProviderFilter =
    document.getElementById("contributionProviderFilter");
const previousContributionsPageButton =
    document.getElementById("previousContributionsPage");
const nextContributionsPageButton =
    document.getElementById("nextContributionsPage");
const contributionsPageInformation =
    document.getElementById("contributionsPageInformation");

const usersTableBody = document.getElementById("usersTableBody");
const testimonialsTableBody = document.getElementById("testimonialsTableBody");

const searchUsersInput = document.getElementById("searchUsers");
const userStatusFilter = document.getElementById("userStatusFilter");

const previousUsersPageButton =
    document.getElementById("previousUsersPage");

const nextUsersPageButton =
    document.getElementById("nextUsersPage");

const usersPageInformation =
    document.getElementById("usersPageInformation");

const messagesTableBody = document.getElementById("messagesTableBody");
const recentMessagesContainer = document.getElementById("recentMessagesContainer");

const searchInput = document.getElementById("searchMessages");
const statusFilter = document.getElementById("statusFilter");

const previousPageButton = document.getElementById("previousPage");
const nextPageButton = document.getElementById("nextPage");
const pageInformation = document.getElementById("pageInformation");

const messageModal = document.getElementById("messageModal");
const messageDetails = document.getElementById("messageDetails");

const contributionDetailsModal =
    document.getElementById("contributionDetailsModal");

const contributionDetailsBody =
    document.getElementById("contributionDetailsBody");

const closeContributionDetails =
    document.getElementById("closeContributionDetails");

const closeContributionDetailsFooter =
    document.getElementById("closeContributionDetailsFooter");

function hideContributionDetails() {
    contributionDetailsModal.hidden = true;
}

closeContributionDetails?.addEventListener("click", hideContributionDetails);

closeContributionDetailsFooter?.addEventListener(
    "click",
    hideContributionDetails
);

contributionDetailsModal?.addEventListener("click", event => {
    if (event.target === contributionDetailsModal) {
        hideContributionDetails();
    }
});

document.addEventListener("keydown", event => {
    if (
        event.key === "Escape" &&
        contributionDetailsModal &&
        !contributionDetailsModal.hidden
    ) {
        hideContributionDetails();
    }
});

// Email reply elements
const replyForm = document.getElementById("replyForm");
const replyRecipient = document.getElementById("replyRecipient");
const replySubject = document.getElementById("replySubject");
const replyBody = document.getElementById("replyBody");
const replyHistory = document.getElementById("replyHistory");
const sendReplyButton = document.getElementById("sendReplyButton");
// =========================================
// API REQUEST HELPER
// =========================================

async function apiRequest(endpoint, options = {}) {
    const controller = new AbortController();
    const timeoutMs = options.timeoutMs || 30000;
    let timedOut = false;

    const timeoutId = window.setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, timeoutMs);

    try {
        const requestOptions = { ...options };
        delete requestOptions.timeoutMs;

        const response = await fetch(`${API_BASE}${endpoint}`, {
            ...requestOptions,
            credentials: "include",
            signal: controller.signal,
            headers: {
                ...(options.body &&
                    !(typeof FormData !== "undefined" && options.body instanceof FormData) ? {
                    "Content-Type": "application/json"
                } : {}),
                ...options.headers
            }
        });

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

                result = {};
            }
        }

        if (!response.ok) {
            const message = result.message ||
                (response.status >= 500
                    ? "The server encountered a problem. Please try again shortly."
                    : `Request failed (HTTP ${response.status}).`);

            if (
                response.status === 401 &&
                state.currentAdmin &&
                endpoint !== "/auth/login"
            ) {
                showLogin("Your administrator session has expired. Please sign in again.");
            }

            const error = new Error(message);
            error.status = response.status;
            error.response = result;
            throw error;
        }

        return result;

    } catch (error) {
        if (timedOut) {
            const timeoutError = new Error(
                "The server is taking too long to respond. Check your connection and try again."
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

// =========================================
// SUPER ADMIN PASSWORD MANAGEMENT
// =========================================

const adminChangePasswordForm = document.getElementById("adminChangePasswordForm");

adminChangePasswordForm?.addEventListener("submit", async (event) => {
    event.preventDefault();

    if (!isSuperAdmin()) {
        return;
    }

    const currentPassword = document.getElementById("adminCurrentPassword").value;
    const newPassword = document.getElementById("adminNewPassword").value;
    const confirmPassword = document.getElementById("adminConfirmPassword").value;
    const responseElement = document.getElementById("adminChangePasswordResponse");
    const submitButton = adminChangePasswordForm.querySelector('button[type="submit"]');

    responseElement.textContent = "";

    if (newPassword !== confirmPassword) {
        responseElement.textContent = "The new passwords do not match.";
        return;
    }

    if (currentPassword === newPassword) {
        responseElement.textContent = "Your new password must be different from your current password.";
        return;
    }

    submitButton.disabled = true;

    try {
        const result = await apiRequest("/admin/auth/change-password", {
            method: "POST",
            body: JSON.stringify({
                currentPassword,
                newPassword
            })
        });

        responseElement.textContent = result.message || "Password changed successfully.";
        adminChangePasswordForm.reset();

    } catch (error) {
        responseElement.textContent = error.message || "Unable to change your password.";

    } finally {
        submitButton.disabled = false;
    }
});

const adminForgotPasswordForm = document.getElementById("adminForgotPasswordForm");

adminForgotPasswordForm?.addEventListener("submit", async (event) => {
    event.preventDefault();

    if (!isSuperAdmin()) {
        return;
    }

    const email = document.getElementById("adminRecoveryEmail").value.trim();
    const responseElement = document.getElementById("adminForgotPasswordResponse");
    const submitButton = adminForgotPasswordForm.querySelector('button[type="submit"]');

    responseElement.textContent = "";
    submitButton.disabled = true;

    try {
        const result = await apiRequest("/admin/auth/forgot-password", {
            method: "POST",
            body: JSON.stringify({ email })
        });

        responseElement.textContent = result.message ||
            "If the administrator account exists, a password reset link will be sent.";

    } catch (error) {
        responseElement.textContent =
            error.message || "Unable to process the password recovery request.";

    } finally {
        submitButton.disabled = false;
    }
});
// =========================================
// ADMINISTRATOR MANAGEMENT
// =========================================

async function loadAdministrators() {
    const container = document.getElementById("administratorsTableContainer");
    if (!container) return;

    container.textContent = "Loading administrators...";

    try {
        const result = await apiRequest("/admin/administrators");
        const administrators = result.administrators || [];

        container.replaceChildren();

        const table = document.createElement("table");
        const header = document.createElement("tr");

        ["Name", "Email", "Type", "Status", "Permissions", "Actions"]
            .forEach(label => {
                const th = document.createElement("th");
                th.textContent = label;
                header.appendChild(th);
            });

        const thead = document.createElement("thead");
        thead.appendChild(header);
        table.appendChild(thead);

        const tbody = document.createElement("tbody");

        administrators.forEach(admin => {
            const row = document.createElement("tr");

            const addCell = value => {
                const cell = document.createElement("td");
                cell.textContent = value ?? "";
                row.appendChild(cell);
                return cell;
            };

            addCell(admin.full_name);
            addCell(admin.email);
            addCell(admin.admin_type === "super_admin" ? "Super Admin" : "Delegated");
            addCell(admin.status);

            const permissionCell = addCell("");

            const permissionLabels = {
                manage_messages: "Messages",
                manage_users: "Users",
                manage_testimonials: "Testimonials",
                manage_contributions: "Contributions",
                manage_services: "Services",
                manage_updates: "Updates",
                view_analytics: "Analytics"
            };

            if (admin.admin_type === "delegated") {
                Object.entries(permissionLabels).forEach(([key, label]) => {
                    const wrapper = document.createElement("label");
                    const checkbox = document.createElement("input");

                    checkbox.type = "checkbox";
                    checkbox.value = key;
                    checkbox.checked = (admin.permissions || []).includes(key);

                    wrapper.appendChild(checkbox);
                    wrapper.appendChild(document.createTextNode(" " + label + " "));
                    permissionCell.appendChild(wrapper);
                });
            } else {
                permissionCell.textContent = "Full access";
            }

            const actionsCell = addCell("");

            if (admin.admin_type === "delegated") {
                const savePermissions = document.createElement("button");
                savePermissions.textContent = "Save Permissions";
                savePermissions.addEventListener("click", async () => {
                    const permissions = Array.from(
                        permissionCell.querySelectorAll('input[type="checkbox"]:checked')
                    ).map(input => input.value);

                    try {
                        await apiRequest(`/admin/administrators/${admin.id}/permissions`, {
                            method: "PATCH",
                            body: JSON.stringify({ permissions })
                        });
                        MSWUI.notify("Permissions updated successfully.", "success");
                        loadAdministrators();
                    } catch (error) {
                        MSWUI.notify(error.message, "error");
                    }
                });
                actionsCell.appendChild(savePermissions);

                const statusButton = document.createElement("button");
                statusButton.textContent = admin.status === "active" ? "Suspend" : "Reactivate";
                statusButton.addEventListener("click", async () => {
                    const status = admin.status === "active" ? "suspended" : "active";

                    if (!(await MSWUI.confirm(`Change this administrator's status to ${status}?`, { title: "Confirm Status Change", confirmText: "Continue" }))) return;

                    try {
                        await apiRequest(`/admin/administrators/${admin.id}/status`, {
                            method: "PATCH",
                            body: JSON.stringify({ status })
                        });
                        MSWUI.notify("Administrator status updated.", "success");
                        loadAdministrators();
                    } catch (error) {
                        MSWUI.notify(error.message, "error");
                    }
                });
                actionsCell.appendChild(statusButton);

                if (admin.status !== "active") {
                    const resendButton = document.createElement("button");
                    resendButton.textContent = "Resend Invitation";
                    resendButton.addEventListener("click", async () => {
                        try {
                            await apiRequest(`/admin/administrators/${admin.id}/resend-invitation`, {
                                method: "POST"
                            });
                            MSWUI.notify("Invitation sent successfully.", "success");
                            loadAdministrators();
                        } catch (error) {
                            MSWUI.notify(error.message, "error");
                        }
                    });
                    actionsCell.appendChild(resendButton);
                }

                const revokeButton = document.createElement("button");
                revokeButton.textContent = "Revoke";
                revokeButton.addEventListener("click", async () => {
                    if (!(await MSWUI.confirm("Permanently revoke this delegated administrator?", { title: "Revoke Administrator Access", confirmText: "Revoke Access", danger: true }))) return;

                    try {
                        await apiRequest(`/admin/administrators/${admin.id}`, {
                            method: "DELETE"
                        });
                        MSWUI.notify("Administrator access revoked.", "success");
                        loadAdministrators();
                    } catch (error) {
                        MSWUI.notify(error.message, "error");
                    }
                });
                actionsCell.appendChild(revokeButton);
            }

            tbody.appendChild(row);
        });

        table.appendChild(tbody);
        container.appendChild(table);

        let auditContainer = document.getElementById("adminAuditContainer");

        if (!auditContainer) {
            auditContainer = document.createElement("div");
            auditContainer.id = "adminAuditContainer";
            container.parentElement.appendChild(auditContainer);
        }

        const auditButton = document.createElement("button");
        auditButton.textContent = "View Administrator Audit History";
        auditButton.addEventListener("click", loadAdminAudit);
        auditContainer.replaceChildren(auditButton);

    } catch (error) {
        container.textContent = `Unable to load administrators: ${error.message}`;
    }
}


async function createAdministrator(event) {
    event.preventDefault();

    const form = document.getElementById("createAdminForm");
    const responseElement = document.getElementById("createAdminResponse");

    const permissions = Array.from(
        form.querySelectorAll('input[name="adminPermission"]:checked')
    ).map(input => input.value);

    const body = {
        full_name: document.getElementById("newAdminName").value.trim(),
        email: document.getElementById("newAdminEmail").value.trim(),
        permissions
    };

    responseElement.textContent = "Creating administrator...";

    try {
        const result = await apiRequest("/admin/administrators", {
            method: "POST",
            body: JSON.stringify(body)
        });

        responseElement.textContent = result.message || "Administrator created and invitation processed.";
form.reset();
await loadAdministrators();

const createAdminPanel = document.getElementById("createAdminPanel");
const toggleCreateAdminButton = document.getElementById("toggleCreateAdminButton");

if (createAdminPanel && toggleCreateAdminButton) {
    createAdminPanel.hidden = true;
    toggleCreateAdminButton.hidden = false;
    toggleCreateAdminButton.setAttribute("aria-expanded", "false");
}
    } catch (error) {
        responseElement.textContent = error.message;
    }
}


async function loadAdminAudit() {
    const container = document.getElementById("adminAuditContainer");
    if (!container) return;

    container.textContent = "Loading audit history...";

    try {
        const result = await apiRequest("/admin/administrators/audit");
        const logs = result.audit_logs || [];

        const list = document.createElement("ul");

        logs.forEach(log => {
            const item = document.createElement("li");
            item.textContent =
                `${log.created_at} | ${log.actor_name || "System"} | ${log.action} | ${log.target_name || "N/A"}`;
            list.appendChild(item);
        });

        container.replaceChildren();

        const heading = document.createElement("h3");
        heading.textContent = "Administrator Audit History";
        container.appendChild(heading);

        if (!logs.length) {
            container.appendChild(document.createTextNode("No audit records yet."));
        } else {
            container.appendChild(list);
        }
    } catch (error) {
        container.textContent = `Unable to load audit history: ${error.message}`;
    }
}


document.getElementById("createAdminForm")?.addEventListener(
    "submit",
    createAdministrator
);
// Toggle delegated administrator assignment form
const toggleCreateAdminButton = document.getElementById("toggleCreateAdminButton");
const cancelCreateAdminButton = document.getElementById("cancelCreateAdminButton");
const createAdminPanel = document.getElementById("createAdminPanel");

toggleCreateAdminButton?.addEventListener("click", () => {
    createAdminPanel.hidden = false;
    toggleCreateAdminButton.hidden = true;
    toggleCreateAdminButton.setAttribute("aria-expanded", "true");
});

cancelCreateAdminButton?.addEventListener("click", () => {
    createAdminPanel.hidden = true;
    toggleCreateAdminButton.hidden = false;
    toggleCreateAdminButton.setAttribute("aria-expanded", "false");
});

// =========================================
// END ADMINISTRATOR MANAGEMENT
// =========================================

// =========================================
// DISPLAY LOGIN AND DASHBOARD
// =========================================

function showLogin(message = "") {
    state.currentAdmin = null;

    loginSection.hidden = false;
    dashboardSection.hidden = true;

    loginResponse.textContent = message;
    loginResponse.style.color = "#dc2626";

    state.currentMessageId = null;

    closeMessageModal();
}



function showDashboard(user) {

    if (
        !user ||
        !["super_admin", "delegated"].includes(user.admin_type) ||
        !Array.isArray(user.permissions)
    ) {
        state.currentAdmin = null;
        showLogin("Administrator access information is invalid or unavailable.");
        return;
    }

    state.currentAdmin = user;
    document.documentElement.classList.toggle(
        "is-super-admin",
        user.admin_type === "super_admin"
    );

    loginSection.hidden = true;
    dashboardSection.hidden = false;

    adminName.textContent = user.full_name;
    adminEmail.textContent = user.email;

    // Display the signed-in administrator's uploaded profile picture.
    const adminProfileAvatar = document.getElementById("adminProfileAvatar");
    const adminProfileAvatarFallback = document.getElementById("adminProfileAvatarFallback");

    if (adminProfileAvatar && adminProfileAvatarFallback) {
        const fallbackInitial = String(user.full_name || "A").trim().charAt(0).toUpperCase() || "A";

        adminProfileAvatarFallback.textContent = fallbackInitial;
        adminProfileAvatarFallback.hidden = false;
        adminProfileAvatar.hidden = true;
        adminProfileAvatar.removeAttribute("src");

        adminProfileAvatar.onload = () => {
            adminProfileAvatar.hidden = false;
            adminProfileAvatarFallback.hidden = true;
        };

        adminProfileAvatar.onerror = () => {
            adminProfileAvatar.hidden = true;
            adminProfileAvatarFallback.hidden = false;
            adminProfileAvatar.removeAttribute("src");
        };

        if (user.profile_picture_url) {
            adminProfileAvatar.src = user.profile_picture_url;
        }
    }

    // Determine administrator type before using it.
    const isSuper = user.admin_type === "super_admin";

    // Update welcome heading.
    const welcomeAdminName = document.getElementById("welcomeAdminName");
    const welcomeAdminBadge = document.getElementById("welcomeAdminBadge");

    if (welcomeAdminName) {
        welcomeAdminName.textContent = user.full_name;
    }

    if (welcomeAdminBadge) {
        welcomeAdminBadge.src = isSuper
            ? "../../../assets/badges/admin-grey.svg"
            : "../../../assets/badges/admin-yellow.svg";

        welcomeAdminBadge.alt = isSuper
            ? "Super Administrator"
            : "Delegated Administrator";

        welcomeAdminBadge.title = welcomeAdminBadge.alt;
    }

    // Update sidebar administrator badge.
    adminVerificationBadge.src = isSuper
        ? "../../../assets/badges/admin-grey.svg"
        : "../../../assets/badges/admin-yellow.svg";

    adminVerificationBadge.alt = isSuper
        ? "Super Administrator"
        : "Delegated Administrator";

    adminVerificationBadge.title = adminVerificationBadge.alt;

    // Populate password recovery email.
    const adminRecoveryEmail = document.getElementById("adminRecoveryEmail");

    if (adminRecoveryEmail) {
        adminRecoveryEmail.value = user.email;
    }

    applyAdminPermissions();

    switchView("overview");

    loadDashboard();
}


// =========================================
// ADMINISTRATOR LOGIN
// =========================================

loginForm.addEventListener("submit", async (event) => {

    event.preventDefault();

    loginButton.disabled = true;
    loginButton.textContent = "Signing in...";

    loginResponse.textContent = "";

    const formData = new FormData(loginForm);

    const credentials = {
        email: formData.get("email"),
        password: formData.get("password")
    };

    try {

        const result = await apiRequest("/auth/login", {
            method: "POST",
            body: JSON.stringify(credentials)
        });

        loginForm.reset();

        loginResponse.textContent = result.message;
        loginResponse.style.color = "#16a34a";

        showDashboard(result.user);

    } catch (error) {

        loginResponse.textContent = error.message;
        loginResponse.style.color = "#dc2626";

    } finally {

        loginButton.disabled = false;
        loginButton.textContent = "Sign In";
    }

});


// =========================================
// VERIFY EXISTING ADMIN SESSION
// =========================================

async function checkExistingSession() {

    try {

        const result = await apiRequest("/auth/me");

        showDashboard(result.user);

    } catch (error) {

        showLogin();
    }
}


// =========================================
// DASHBOARD NAVIGATION
// =========================================

function switchView(view) {

    const allowedViews = [
        "overview",
        "messages",
        "users",
        "testimonials",
        "contributions",
        "analytics",
        "services",
        "updates",
        "administrators",
        "settings"

    ];

    if (!allowedViews.includes(view)) {
        return;
    }
        if (!canAccessView(view)) {
        MSWUI.notify("You do not have permission to access this section.", "warning");
        return;
    }
    state.currentView = view;

    // Show only the selected view (works for every .content-view section)
    document.querySelectorAll(".content-view").forEach(section => {
        section.hidden = section.id !== `${view}View`;
    });

const pageTitles = {
    overview: "Dashboard Overview",
    messages: "Contact Messages",
    users: "Registered Users",
    testimonials: "Testimonials",
    contributions: "Contribution Management",
    analytics: "Analytics Dashboard",
    services: "Manage Services",
    updates: "Homepage Updates",
    administrators: "Administrator Management",
    settings: "Super Admin Settings"
};

    document.getElementById("pageTitle").textContent =
        pageTitles[view];

    document.querySelectorAll(".nav-link").forEach(link => {

        link.classList.toggle(
            "active",
            link.dataset.view === view
        );

    });

    if (view === "messages") {
        loadMessages();
    }

    if (view === "users") {
        loadUsers();
    }

    if (view === "testimonials") {
        loadTestimonials();
    }

    if (view === "contributions") {
        loadContributions();
    }

    if (view === "administrators") {
        loadAdministrators();
    }

    if (window.AdminExtra) {
        window.AdminExtra.onView(view);
    }

    if (window.AdminUpdates) {
        window.AdminUpdates.onView(view);
    }
}


// =========================================
// =========================================
// MOBILE SIDEBAR DRAWER
// =========================================

const mobileMenuToggle = document.getElementById("mobileMenuToggle");
const adminSidebar = document.getElementById("adminSidebar");
const sidebarBackdrop = document.getElementById("sidebarBackdrop");

function setSidebarOpen(open) {
    if (!mobileMenuToggle || !adminSidebar || !sidebarBackdrop) {
        return;
    }

    adminSidebar.classList.toggle("is-open", open);
    sidebarBackdrop.hidden = !open;

    mobileMenuToggle.setAttribute("aria-expanded", String(open));
    mobileMenuToggle.setAttribute(
        "aria-label",
        open ? "Close navigation menu" : "Open navigation menu"
    );

    mobileMenuToggle.innerHTML = open ? "&#10005;" : "&#9776;";

    document.body.classList.toggle("sidebar-open", open);
}

mobileMenuToggle?.addEventListener("click", () => {
    const isOpen = adminSidebar?.classList.contains("is-open");
    setSidebarOpen(!isOpen);
});

sidebarBackdrop?.addEventListener("click", () => {
    setSidebarOpen(false);
});

document.addEventListener("keydown", event => {
    if (event.key === "Escape") {
        setSidebarOpen(false);
    }
});


// =========================================
// SIDEBAR NAVIGATION CLICK EVENTS
// =========================================

document.querySelectorAll(".nav-link").forEach(link => {

    link.addEventListener("click", event => {

        if (link.dataset.chatLink === "true") {
            setSidebarOpen(false);
            return;
        }

        event.preventDefault();

        const view = link.dataset.view;

        switchView(view);

        if (state.currentView === view && canAccessView(view)) {
            setSidebarOpen(false);
        }

    });

});

// REGISTERED USER MANAGEMENT
// =========================================

async function loadUsers() {

    usersTableBody.replaceChildren();

    const loadingRow = document.createElement("tr");
    const loadingCell = document.createElement("td");

    loadingCell.colSpan = 5;
    loadingCell.textContent = "Loading registered users...";

    loadingRow.appendChild(loadingCell);
    usersTableBody.appendChild(loadingRow);

    const parameters = new URLSearchParams({
        page: String(state.usersPage),
        limit: "10",
        status: state.usersStatus
    });

    if (state.usersSearch) {
        parameters.set("search", state.usersSearch);
    }

    try {

        const result = await apiRequest(
            `/admin/users?${parameters.toString()}`
        );

        state.usersTotalPages = Math.max(
            1,
            result.pagination.totalPages
        );

        usersTableBody.replaceChildren();

        if (!result.users || result.users.length === 0) {

            const row = document.createElement("tr");
            const cell = document.createElement("td");

            cell.colSpan = 5;
            cell.textContent = "No registered users found.";

            row.appendChild(cell);
            usersTableBody.appendChild(row);

        } else {

            result.users.forEach(user => {

                const row = document.createElement("tr");

                const nameCell = document.createElement("td");

const nameWrapper = document.createElement("span");
nameWrapper.className = "admin-user-name-wrap";

const nameText = document.createElement("span");
nameText.textContent = user.full_name;

const badgeImages = {
    admin: {
        src: "../../../assets/badges/admin-grey.svg",
        title: "Administrator"
    },
    verified: {
        src: "../../../assets/badges/verified-blue.svg",
        title: "Email verified"
    },
    unverified: {
        src: "../../../assets/badges/unverified-green.svg",
        title: "Email not verified"
    }
};

const badgeType = user.role === "admin"
    ? "admin"
    : user.email_verified_at
        ? "verified"
        : "unverified";

const badgeInfo = badgeImages[badgeType];

const badgeImage = document.createElement("img");
badgeImage.src = badgeInfo.src;
badgeImage.alt = badgeInfo.title;
badgeImage.title = badgeInfo.title;
badgeImage.className = "admin-user-verification-badge";

nameWrapper.append(nameText, badgeImage);
nameCell.appendChild(nameWrapper);

                const emailCell = document.createElement("td");
                emailCell.textContent = user.email;

                const dateCell = document.createElement("td");
                dateCell.textContent = formatDate(user.created_at);

                const statusCell = document.createElement("td");
                statusCell.appendChild(createStatusBadge(user.status));

                const actionCell = document.createElement("td");

                const actionButton = document.createElement("button");
                actionButton.type = "button";
                actionButton.className = "view-message-button";

                actionButton.textContent =
                    user.status === "active" ? "Suspend" : "Reactivate";

                actionButton.addEventListener("click", () => {

                    const newStatus =
                        user.status === "active" ? "suspended" : "active";

                    updateUserStatus(user.id, newStatus);

                });

                actionCell.appendChild(actionButton);

                const deactivateButton = document.createElement("button");
                deactivateButton.type = "button";
                deactivateButton.className = "view-message-button";
                deactivateButton.textContent = "Deactivate";
                deactivateButton.style.marginLeft = "6px";

                deactivateButton.disabled = user.status === "inactive";

                deactivateButton.addEventListener("click", () => {
                    updateUserStatus(user.id, "inactive");
                });

                actionCell.appendChild(deactivateButton);

                row.append(
                    nameCell,
                    emailCell,
                    dateCell,
                    statusCell,
                    actionCell
                );

                usersTableBody.appendChild(row);

            });

        }

        usersPageInformation.textContent =
            `Page ${state.usersPage} of ${state.usersTotalPages}`;

        previousUsersPageButton.disabled = state.usersPage <= 1;

        nextUsersPageButton.disabled =
            state.usersPage >= state.usersTotalPages;

    } catch (error) {

        usersTableBody.replaceChildren();

        const row = document.createElement("tr");
        const cell = document.createElement("td");

        cell.colSpan = 5;
        cell.textContent = error.message;

        row.appendChild(cell);
        usersTableBody.appendChild(row);

    }
}


// UPDATE USER ACCOUNT STATUS

async function updateUserStatus(userId, status) {

    const actionLabels = {
        active: "reactivate",
        inactive: "deactivate",
        suspended: "suspend"
    };

    const confirmed = await MSWUI.confirm(
        `Are you sure you want to ${actionLabels[status]} this user account?`,
        {
            title: "Confirm Account Status",
            confirmText: "Continue"
        }
    );

    if (!confirmed) {
        return;
    }

    try {

        const result = await apiRequest(
            `/admin/users/${userId}/status`,
            {
                method: "PATCH",
                body: JSON.stringify({ status })
            }
        );

        MSWUI.notify(result.message, "success");

        await loadUsers();

    } catch (error) {

        MSWUI.notify(error.message, "error");

    }
}


// USER SEARCH

let usersSearchTimer;

searchUsersInput.addEventListener("input", () => {

    clearTimeout(usersSearchTimer);

    usersSearchTimer = setTimeout(() => {

        state.usersSearch = searchUsersInput.value.trim();
        state.usersPage = 1;

        loadUsers();

    }, 400);

});


// USER STATUS FILTER

userStatusFilter.addEventListener("change", () => {

    state.usersStatus = userStatusFilter.value;
    state.usersPage = 1;

    loadUsers();

});


// USER PAGINATION

previousUsersPageButton.addEventListener("click", () => {

    if (state.usersPage > 1) {

        state.usersPage--;

        loadUsers();

    }

});

nextUsersPageButton.addEventListener("click", () => {

    if (state.usersPage < state.usersTotalPages) {

        state.usersPage++;

        loadUsers();

    }

});


// =========================================
// CONTRIBUTION MANAGEMENT
// =========================================

function formatContributionAmount(value) {
    return Number(value || 0).toLocaleString("en-KE", {
        maximumFractionDigits: 0
    });
}

function addContributionCell(row, value, className = "") {
    const cell = document.createElement("td");
    cell.textContent = value === null || value === undefined || value === ""
        ? "\u2014"
        : String(value);

    if (className) {
        cell.className = className;
    }

    row.appendChild(cell);
    return cell;
}

async function loadContributions() {
    if (!contributionsTableBody) return;

    contributionsTableBody.replaceChildren();

    const loadingRow = document.createElement("tr");
    const loadingCell = document.createElement("td");
    loadingCell.colSpan = 10;
    loadingCell.textContent = "Loading contribution records...";
    loadingRow.appendChild(loadingCell);
    contributionsTableBody.appendChild(loadingRow);

    const parameters = new URLSearchParams({
        page: String(state.contributionsPage),
        limit: "20",
        search: state.contributionsSearch,
        status: state.contributionsStatus,
        provider: state.contributionsProvider
    });

    try {
        const result = await apiRequest(
            `/admin/contributions?${parameters.toString()}`
        );

        const summary = result.summary || {};

        document.getElementById("contributionsTotal").textContent =
            formatContributionAmount(summary.successful_amount_kes);
        document.getElementById("contributionsSuccessfulCount").textContent =
            summary.successful_count || 0;
        document.getElementById("contributionsPendingCount").textContent =
            summary.pending_count || 0;
        document.getElementById("contributionsFailedCount").textContent =
            summary.failed_count || 0;
        document.getElementById("contributionsDarajaTotal").textContent =
            formatContributionAmount(summary.daraja_amount_kes);
        document.getElementById("contributionsDarajaCount").textContent =
            `${summary.daraja_count || 0} payments`;
        document.getElementById("contributionsPaystackTotal").textContent =
            formatContributionAmount(summary.paystack_amount_kes);
        document.getElementById("contributionsPaystackCount").textContent =
            `${summary.paystack_count || 0} payments`;

        state.contributionsTotalPages = Math.max(
            1,
            Number(result.pagination?.totalPages || 1)
        );

        contributionsPageInformation.textContent =
            `Page ${state.contributionsPage} of ${state.contributionsTotalPages}`;

        previousContributionsPageButton.disabled =
            state.contributionsPage <= 1;
        nextContributionsPageButton.disabled =
            state.contributionsPage >= state.contributionsTotalPages;

        contributionsTableBody.replaceChildren();

        const records = Array.isArray(result.contributions)
            ? result.contributions
            : [];

        if (records.length === 0) {
            const row = document.createElement("tr");
            const cell = document.createElement("td");
            cell.colSpan = 10;
            cell.textContent = "No contribution records match your filters.";
            row.appendChild(cell);
            contributionsTableBody.appendChild(row);
            return;
        }

        records.forEach(payment => {
            const row = document.createElement("tr");
            const createdAt = payment.created_at
                ? new Date(payment.created_at).toLocaleString()
                : "\u2014";

            addContributionCell(row, createdAt);
            addContributionCell(row, payment.customer_email);
            addContributionCell(row, payment.customer_phone);
            addContributionCell(
                row,
                `KES ${formatContributionAmount(payment.amount_kes)}`
            );
            addContributionCell(
                row,
                payment.payment_provider === "daraja"
                    ? "M-Pesa Daraja"
                    : "Paystack"
            );
            addContributionCell(row, payment.status);
            addContributionCell(row, payment.mpesa_receipt_number);
            const emailCell = addContributionCell(
                row,
                payment.receipt_email_status || "Not applicable"
            );

            if (payment.receipt_email_error) {
                const errorText = document.createElement("small");
                errorText.className = "receipt-error";
                errorText.textContent = payment.receipt_email_error;
                emailCell.appendChild(errorText);
            }

            addContributionCell(row, payment.reference, "contribution-reference");

            const actionCell = document.createElement("td");
            if (
                payment.status === "success" &&
                ["failed", "pending"].includes(payment.receipt_email_status)
            ) {
                const retryButton = document.createElement("button");
                retryButton.type = "button";
                retryButton.className = "retry-receipt-button";
                retryButton.textContent = "Retry receipt";
                retryButton.dataset.paymentId = String(payment.id);
                actionCell.appendChild(retryButton);
            } else {
                actionCell.textContent = "\u2014";
            }

            if (actionCell.textContent === "\u2014") {
                actionCell.textContent = "";
            }

            const detailsButton = document.createElement("button");
            detailsButton.type = "button";
            detailsButton.className = "contribution-details-button";
            detailsButton.textContent = "View Details";
            detailsButton.dataset.details = JSON.stringify({
                date: createdAt,
                email: payment.customer_email || "Not available",
                phone: payment.customer_phone || "Not available",
                amount: `KES ${formatContributionAmount(payment.amount_kes)}`,
                provider: payment.payment_provider === "daraja" ? "M-Pesa Daraja" : "Paystack",
                status: payment.status || "Not available",
                receipt: payment.mpesa_receipt_number || "Not available",
                reference: payment.reference || "Not available",
                receiptEmailStatus: payment.receipt_email_status || "Not available",
                receiptEmailError: payment.receipt_email_error || "None"
            });
            actionCell.appendChild(detailsButton);
            if (payment.status === "pending" && payment.reference) {
                const verifyButton = document.createElement("button");
                verifyButton.type = "button";
                verifyButton.className = "verify-contribution-button";
                verifyButton.textContent = "Verify Status";
                verifyButton.dataset.reference = String(payment.reference);
                actionCell.appendChild(verifyButton);
            }

            row.appendChild(actionCell);
            contributionsTableBody.appendChild(row);
        });

    } catch (error) {
        console.error("Contribution loading error:", error);
        contributionsTableBody.replaceChildren();

        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.colSpan = 10;
        cell.textContent = `Unable to load contributions: ${error.message}`;
        row.appendChild(cell);
        contributionsTableBody.appendChild(row);
    }
}

async function retryContributionReceipt(paymentId, button) {
    button.disabled = true;
    button.textContent = "Sending...";

    try {
        const result = await apiRequest(
            `/admin/contributions/${encodeURIComponent(paymentId)}/retry-receipt`,
            { method: "POST" }
        );

        MSWUI.notify(result.message || "Receipt email request completed.", "success");
        await loadContributions();
    } catch (error) {
        MSWUI.notify(`Unable to send receipt: ${error.message}`, "error");
        await loadContributions();
    }
}

async function verifyContributionStatus(reference, button) {
    button.disabled = true;
    button.textContent = "Checking...";

    try {
        const result = await apiRequest(
            `/coffee-payments/${encodeURIComponent(reference)}`
        );

        MSWUI.notify(
            `Payment status: ${result.status || "Unknown"} | Reference: ${result.reference || reference}`,
            "info",
            { duration: 8000 }
        );

        await loadContributions();
    } catch (error) {
        MSWUI.notify(`Unable to verify payment: ${error.message}`, "error");
        button.disabled = false;
        button.textContent = "Verify Status";
    }
}

contributionsTableBody?.addEventListener("click", event => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const verifyButton = target.closest(".verify-contribution-button");
    if (verifyButton) {
        verifyContributionStatus(verifyButton.dataset.reference, verifyButton);
        return;
    }


    const detailsButton = target.closest(".contribution-details-button");
    if (detailsButton) {
        try {
            const details = JSON.parse(detailsButton.dataset.details || "{}");
            const fields = [
                ["Date", details.date],
                ["Contributor", details.email],
                ["Phone Number", details.phone],
                ["Contribution Amount", details.amount],
                ["Payment Provider", details.provider],
                ["Payment Status", details.status],
                ["M-Pesa Receipt", details.receipt],
                ["Payment Reference", details.reference],
                ["Receipt Email Status", details.receiptEmailStatus],
                ["Receipt Email Error", details.receiptEmailError]
            ];

            contributionDetailsBody.replaceChildren();

            fields.forEach(([label, value]) => {
                const item = document.createElement("div");
                item.className = "contribution-detail-item";

                const heading = document.createElement("span");
                heading.className = "contribution-detail-label";
                heading.textContent = label;

                const text = document.createElement("p");
                text.className = "contribution-detail-value";

                text.textContent =
                    value === null || value === undefined || value === ""
                        ? "Not available"
                        : String(value);

                if (label === "Payment Status") {
                    const normalizedStatus = String(value || "").trim().toLowerCase();

                    const statusLabels = {
                        success: "PAID \u2014 SUCCESSFUL",
                        successful: "PAID \u2014 SUCCESSFUL",
                        paid: "PAID \u2014 SUCCESSFUL",
                        completed: "PAID \u2014 SUCCESSFUL",
                        pending: "PENDING \u2014 AWAITING CONFIRMATION",
                        failed: "FAILED \u2014 PAYMENT UNSUCCESSFUL",
                        cancelled: "CANCELLED",
                        canceled: "CANCELLED"
                    };

                    const statusClasses = {
                        success: "success",
                        successful: "success",
                        paid: "success",
                        completed: "success",
                        pending: "pending",
                        failed: "failed",
                        cancelled: "cancelled",
                        canceled: "cancelled"
                    };

                    text.classList.add("contribution-detail-status");

                    text.textContent = statusLabels[normalizedStatus]
                        || (normalizedStatus ? normalizedStatus.toUpperCase() : "NOT AVAILABLE");

                    text.dataset.status = statusClasses[normalizedStatus] || "unknown";
                }

                item.appendChild(heading);
                item.appendChild(text);
                contributionDetailsBody.appendChild(item);
            });

            contributionDetailsModal.hidden = false;
            closeContributionDetails.focus();
        } catch (error) {
            MSWUI.notify("Unable to display contribution details.", "error");
        }
        return;
    }

    const button = target.closest(".retry-receipt-button");
    if (!button) return;

    retryContributionReceipt(button.dataset.paymentId, button);
});

let contributionSearchTimer;

searchContributionsInput?.addEventListener("input", () => {
    clearTimeout(contributionSearchTimer);
    contributionSearchTimer = setTimeout(() => {
        state.contributionsSearch = searchContributionsInput.value.trim();
        state.contributionsPage = 1;
        loadContributions();
    }, 350);
});

contributionStatusFilter?.addEventListener("change", () => {
    state.contributionsStatus = contributionStatusFilter.value;
    state.contributionsPage = 1;
    loadContributions();
});

contributionProviderFilter?.addEventListener("change", () => {
    state.contributionsProvider = contributionProviderFilter.value;
    state.contributionsPage = 1;
    loadContributions();
});

previousContributionsPageButton?.addEventListener("click", () => {
    if (state.contributionsPage > 1) {
        state.contributionsPage--;
        loadContributions();
    }
});

nextContributionsPageButton?.addEventListener("click", () => {
    if (state.contributionsPage < state.contributionsTotalPages) {
        state.contributionsPage++;
        loadContributions();
    }
});


// =========================================
// TESTIMONIAL MANAGEMENT
// =========================================

async function loadTestimonials() {

    testimonialsTableBody.replaceChildren();

    const loadingRow = document.createElement("tr");
    const loadingCell = document.createElement("td");

    loadingCell.colSpan = 7;
    loadingCell.textContent = "Loading testimonials...";

    loadingRow.appendChild(loadingCell);
    testimonialsTableBody.appendChild(loadingRow);

    try {

        const result = await apiRequest("/admin/testimonials");

        testimonialsTableBody.replaceChildren();

        if (!result.testimonials || result.testimonials.length === 0) {

            const row = document.createElement("tr");
            const cell = document.createElement("td");

            cell.colSpan = 7;
            cell.textContent = "No testimonials have been submitted yet.";

            row.appendChild(cell);
            testimonialsTableBody.appendChild(row);

            return;
        }

        result.testimonials.forEach(testimonial => {

            const row = document.createElement("tr");

            const authorCell = document.createElement("td");
            authorCell.textContent = testimonial.client_name || "Unknown";

            const emailCell = document.createElement("td");
            emailCell.textContent = testimonial.user_email || "\u2014";

            const positionCell = document.createElement("td");
            positionCell.textContent =
                testimonial.client_position || "\u2014";

            const testimonialCell = document.createElement("td");
            testimonialCell.textContent = testimonial.testimonial;

            const dateCell = document.createElement("td");
            dateCell.textContent = formatDate(testimonial.created_at);

            const statusCell = document.createElement("td");
            statusCell.appendChild(
                createStatusBadge(testimonial.status)
            );

            const actionCell = document.createElement("td");

            if (testimonial.status !== "approved") {

                const approveButton = document.createElement("button");
                approveButton.type = "button";
                approveButton.className = "view-message-button";
                approveButton.textContent = "Approve";

                approveButton.addEventListener("click", () => {
                    updateTestimonialStatus(testimonial.id, "approved");
                });

                actionCell.appendChild(approveButton);

            }

            if (testimonial.status !== "rejected") {

                const rejectButton = document.createElement("button");
                rejectButton.type = "button";
                rejectButton.className = "view-message-button";
                rejectButton.textContent = "Reject";
                rejectButton.style.marginLeft = "6px";

                rejectButton.addEventListener("click", () => {
                    updateTestimonialStatus(testimonial.id, "rejected");
                });

                actionCell.appendChild(rejectButton);

            }

            row.append(
                authorCell,
                emailCell,
                positionCell,
                testimonialCell,
                dateCell,
                statusCell,
                actionCell
            );

            testimonialsTableBody.appendChild(row);

        });

    } catch (error) {

        testimonialsTableBody.replaceChildren();

        const row = document.createElement("tr");
        const cell = document.createElement("td");

        cell.colSpan = 7;
        cell.textContent = error.message;

        row.appendChild(cell);
        testimonialsTableBody.appendChild(row);

    }

}


// UPDATE TESTIMONIAL STATUS

async function updateTestimonialStatus(testimonialId, status) {

    const confirmed = await MSWUI.confirm(
        `Are you sure you want to ${status} this testimonial?`
    );

    if (!confirmed) {
        return;
    }

    try {

        const result = await apiRequest(
            `/admin/testimonials/${testimonialId}/status`,
            {
                method: "PATCH",
                body: JSON.stringify({ status })
            }
        );

        MSWUI.notify(result.message, "success");

        await loadTestimonials();

    } catch (error) {

        MSWUI.notify(error.message, "error");

    }

}

// =========================================
// LOAD DASHBOARD STATISTICS
// =========================================

async function loadStatistics() {

    // MESSAGE STATISTICS
    if (hasPermission("manage_messages")) {

        const statuses = [
            "unread",
            "read",
            "replied",
            "archived"
        ];

        try {

            const requests = [
                apiRequest("/admin/contact-messages?limit=1"),

                ...statuses.map(status =>
                    apiRequest(
                        `/admin/contact-messages?status=${status}&limit=1`
                    )
                )
            ];

            const results = await Promise.all(requests);

            document.getElementById("totalMessages").textContent =
                results[0].pagination.total;

            document.getElementById("unreadMessages").textContent =
                results[1].pagination.total;

            document.getElementById("readMessages").textContent =
                results[2].pagination.total;

            document.getElementById("repliedMessages").textContent =
                results[3].pagination.total;

            document.getElementById("archivedMessages").textContent =
                results[4].pagination.total;

            document.getElementById("unreadBadge").textContent =
                results[1].pagination.total;

        } catch (error) {

            console.error("Message statistics loading error:", error);
        }
    }

    // CONTRIBUTION STATISTICS
    if (hasPermission("manage_contributions")) {

        try {

            const result = await apiRequest(
                "/admin/contributions?limit=1"
            );

            const contributionSummary = result.summary || {};

            document.getElementById("totalContributions").textContent =
                formatContributionAmount(
                    contributionSummary.successful_amount_kes
                );

            document.getElementById("contributionCount").textContent =
                `${contributionSummary.successful_count || 0} successful payments`;

        } catch (error) {

            console.error("Contribution statistics loading error:", error);
        }
    }
}

// =========================================
// LOAD RECENT MESSAGES
// =========================================

async function loadRecentMessages() {

    recentMessagesContainer.replaceChildren();

    if (!hasPermission("manage_messages")) {
        return;
    }

    try {

        const result = await apiRequest(
            "/admin/contact-messages?limit=5"
        );

        if (result.messages.length === 0) {

            recentMessagesContainer.textContent =
                "No contact messages have been received yet.";

            return;
        }

        result.messages.forEach(message => {

            const item = document.createElement("div");

            item.className = "recent-message-item";

            const name = document.createElement("strong");
            name.textContent = message.full_name;

            const subject = document.createElement("p");
            subject.textContent = message.subject;

            const status = createStatusBadge(message.status);

            const button = document.createElement("button");

            button.type = "button";
            button.className = "view-message-button";
            button.textContent = "View Message";

            button.addEventListener("click", () => {
                openMessage(message.id);
            });

            item.append(name, subject, status, button);

            item.style.cssText =
                "display:flex;align-items:center;justify-content:space-between;gap:15px;padding:15px 0;border-bottom:1px solid #e5e7eb;flex-wrap:wrap;";

            recentMessagesContainer.appendChild(item);

        });

    } catch (error) {

        recentMessagesContainer.textContent =
            "Unable to load recent messages.";

        console.error(error);
    }
}


// =========================================
// LOAD COMPLETE MESSAGE LIST
// =========================================

async function loadMessages() {

    messagesTableBody.replaceChildren();

    const loadingRow = document.createElement("tr");
    const loadingCell = document.createElement("td");

    loadingCell.colSpan = 5;
    loadingCell.textContent = "Loading messages...";

    loadingRow.appendChild(loadingCell);
    messagesTableBody.appendChild(loadingRow);

    const parameters = new URLSearchParams({
        page: String(state.currentPage),
        limit: "10"
    });

    if (state.search) {
        parameters.set("search", state.search);
    }

    if (state.status) {
        parameters.set("status", state.status);
    }

    try {

        const result = await apiRequest(
            `/admin/contact-messages?${parameters.toString()}`
        );

        state.totalPages = Math.max(
            1,
            result.pagination.totalPages
        );

        messagesTableBody.replaceChildren();

        if (result.messages.length === 0) {

            const row = document.createElement("tr");
            const cell = document.createElement("td");

            cell.colSpan = 5;
            cell.textContent = "No messages found.";

            row.appendChild(cell);
            messagesTableBody.appendChild(row);

        } else {

            result.messages.forEach(message => {

                const row = document.createElement("tr");

                const nameCell = document.createElement("td");
                nameCell.textContent = message.full_name;

                const subjectCell = document.createElement("td");
                subjectCell.textContent = message.subject;

                const dateCell = document.createElement("td");
                dateCell.textContent = formatDate(message.created_at);

                const statusCell = document.createElement("td");
                statusCell.appendChild(
                    createStatusBadge(message.status)
                );

                const actionCell = document.createElement("td");

                const viewButton = document.createElement("button");

                viewButton.type = "button";
                viewButton.className = "view-message-button";
                viewButton.textContent = "View";

                viewButton.addEventListener("click", () => {
                    openMessage(message.id);
                });

                actionCell.appendChild(viewButton);

                row.append(
                    nameCell,
                    subjectCell,
                    dateCell,
                    statusCell,
                    actionCell
                );

                messagesTableBody.appendChild(row);

            });

        }

        pageInformation.textContent =
            `Page ${result.pagination.page} of ${state.totalPages}`;

        previousPageButton.disabled =
            state.currentPage <= 1;

        nextPageButton.disabled =
            state.currentPage >= state.totalPages;

    } catch (error) {

        messagesTableBody.replaceChildren();

        const row = document.createElement("tr");
        const cell = document.createElement("td");

        cell.colSpan = 5;
        cell.textContent = error.message;

        row.appendChild(cell);
        messagesTableBody.appendChild(row);
    }
}


// =========================================
// MESSAGE STATUS BADGE
// =========================================

function createStatusBadge(status) {

    const badge = document.createElement("span");

    badge.className = `status status-${status}`;
    badge.textContent = status;

    return badge;
}


// =========================================
// FORMAT MESSAGE DATE
// =========================================

function formatDate(date) {

    return new Date(date).toLocaleString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit"
    });
}



// LOAD EMAIL REPLY HISTORY

async function loadReplyHistory(messageId) {
    replyHistory.textContent = "Loading reply history...";

    try {
        const result = await apiRequest(
            `/admin/contact-messages/${messageId}/replies`
        );

        if (state.currentMessageId !== messageId) return;

        replyHistory.replaceChildren();

        const replies = result.replies || [];

        if (replies.length === 0) {
            replyHistory.textContent =
                "No replies have been sent for this message.";
            return;
        }

        replies.forEach(reply => {
            const item = document.createElement("div");
            item.className = "reply-history-item";

            // Reply subject
            const subject = document.createElement("h4");
            subject.textContent = reply.subject;

            // Delivery status
            const status = document.createElement("span");
            const validStatuses = [
    "pending",
    "sent",
    "delivered",
    "delivery_delayed",
    "bounced",
    "complained",
    "failed"
];

const deliveryStatus = validStatuses.includes(
    reply.delivery_status
) ? reply.delivery_status : "unknown";

const statusLabels = {
    pending: "Pending",
    sent: "Sent \u2014 accepted by Resend",
    delivered: "Delivered",
    delivery_delayed: "Delivery Delayed",
    bounced: "Bounced",
    complained: "Spam Complaint",
    failed: "Failed",
    unknown: "Unknown"
};

status.className = `reply-status status-${deliveryStatus}`;
status.textContent = statusLabels[deliveryStatus];

            // Recipient
            const recipient = document.createElement("p");
            recipient.textContent =
                `Recipient: ${reply.recipient_email}`;

            // Reply creation date
            const created = document.createElement("p");
            created.textContent =
                `Reply created: ${new Date(reply.created_at).toLocaleString()}`;

            // Resend acceptance date
            item.append(subject, status, recipient, created);

            if (reply.sent_at) {
                const sentDate = document.createElement("p");
                sentDate.textContent =
                    `Accepted by Resend: ${new Date(reply.sent_at).toLocaleString()}`;
                item.appendChild(sentDate);
            }

            // Reply content
            const body = document.createElement("p");
            body.className = "reply-message-content";
            body.textContent = reply.reply_body;
            item.appendChild(body);

            // Display delivery errors
            if (reply.error_message) {
                const error = document.createElement("p");
                error.className = "reply-error";
                error.textContent = `Delivery error: ${reply.error_message}`;
                item.appendChild(error);
            }

            replyHistory.appendChild(item);
        });

    } catch (error) {
        replyHistory.textContent = error.message;
    }
}



// OPEN INDIVIDUAL MESSAGE
async function openMessage(id) {
    try {
        const result = await apiRequest(
            `/admin/contact-messages/${id}`
        );

        const message = result.message;

        state.currentMessageId = message.id;

        messageDetails.replaceChildren();

        const details = [
            ["Name", message.full_name],
            ["Email", message.email],
            ["Subject", message.subject],
            ["Date", formatDate(message.created_at)],
            ["Status", message.status],
            ["Message", message.message]
        ];

        details.forEach(([label, value]) => {
            const container = document.createElement("div");
            container.className = "message-detail";

            const heading = document.createElement("strong");
            heading.textContent = label;

            const paragraph = document.createElement("p");
            paragraph.textContent = value ?? "";

            container.append(heading, paragraph);
            messageDetails.appendChild(container);
        });

        // Prepare the email reply form
        replyRecipient.value = message.email;
        replySubject.value = `Re: ${message.subject}`;
        replyBody.value = "";

        messageModal.hidden = false;

        // Load previous replies
        await loadReplyHistory(message.id);

    } catch (error) {
        MSWUI.notify(error.message, "error");
    }
}


// =========================================
// CLOSE MESSAGE MODAL
// =========================================

function closeMessageModal() {

    messageModal.hidden = true;

    messageDetails.replaceChildren();

    state.currentMessageId = null;
}


document.getElementById("closeModal").addEventListener(
    "click",
    closeMessageModal
);


messageModal.addEventListener("click", event => {

    if (event.target === messageModal) {
        closeMessageModal();
    }

});


// =========================================
// UPDATE MESSAGE STATUS
// =========================================

async function updateMessageStatus(status) {

    if (!state.currentMessageId) {
        return;
    }

    try {

        await apiRequest(
            `/admin/contact-messages/${state.currentMessageId}/status`,
            {
                method: "PATCH",
                body: JSON.stringify({ status })
            }
        );

        closeMessageModal();

        await loadDashboard();

        if (state.currentView === "messages") {
            await loadMessages();
        }

    } catch (error) {

        MSWUI.notify(error.message, "error");
    }
}


document.getElementById("markReadButton").addEventListener(
    "click",
    () => updateMessageStatus("read")
);


document.getElementById("markRepliedButton").addEventListener(
    "click",
    () => updateMessageStatus("replied")
);


// =========================================
// ARCHIVE MESSAGE
// =========================================

document.getElementById("archiveButton").addEventListener(
    "click",
    async () => {

        if (!state.currentMessageId) {
            return;
        }

        try {

            await apiRequest(
                `/admin/contact-messages/${state.currentMessageId}/archive`,
                {
                    method: "PATCH"
                }
            );

            closeMessageModal();

            await loadDashboard();

            if (state.currentView === "messages") {
                await loadMessages();
            }

        } catch (error) {

            MSWUI.notify(error.message, "error");
        }

    }
);


// =========================================
// PERMANENTLY DELETE MESSAGE
// =========================================

document.getElementById("deleteButton").addEventListener(
    "click",
    async () => {

        if (!state.currentMessageId) {
            return;
        }

        const confirmed = await MSWUI.confirm(
            "Are you sure you want to permanently delete this message? This action cannot be undone."
        );

        if (!confirmed) {
            return;
        }

        try {

            await apiRequest(
                `/admin/contact-messages/${state.currentMessageId}`,
                {
                    method: "DELETE"
                }
            );

            closeMessageModal();

            await loadDashboard();

            if (state.currentView === "messages") {
                await loadMessages();
            }

        } catch (error) {

            MSWUI.notify(error.message, "error");
        }

    }
);


// =========================================
// SEARCH MESSAGES
// =========================================

let searchTimer;

searchInput.addEventListener("input", () => {

    clearTimeout(searchTimer);

    searchTimer = setTimeout(() => {

        state.search = searchInput.value.trim();
        state.currentPage = 1;

        loadMessages();

    }, 400);

});


// =========================================
// FILTER MESSAGES
// =========================================

statusFilter.addEventListener("change", () => {

    state.status = statusFilter.value;
    state.currentPage = 1;

    loadMessages();

});


// =========================================
// PAGINATION
// =========================================

previousPageButton.addEventListener("click", () => {

    if (state.currentPage > 1) {

        state.currentPage--;

        loadMessages();
    }

});


nextPageButton.addEventListener("click", () => {

    if (state.currentPage < state.totalPages) {

        state.currentPage++;

        loadMessages();
    }

});


// =========================================
// REFRESH DASHBOARD
// =========================================

refreshButton?.addEventListener("click", async () => {
    refreshButton.disabled = true;
    const originalText = refreshButton.textContent;
    refreshButton.textContent = "Refreshing...";

    try {
        await loadDashboard();
    } catch (error) {
        MSWUI.notify(`Dashboard refresh failed: ${error.message}`, "error");
    } finally {
        refreshButton.disabled = false;
        refreshButton.textContent = originalText;
    }
});
async function loadDashboard() {

    await Promise.all([
        loadStatistics(),
        loadRecentMessages()
    ]);

    if (
        state.currentView === "messages" &&
        hasPermission("manage_messages")
    ) {
        await loadMessages();
    }

    if (
        state.currentView === "users" &&
        hasPermission("manage_users")
    ) {
        await loadUsers();
    }

    if (
        state.currentView === "testimonials" &&
        hasPermission("manage_testimonials")
    ) {
        await loadTestimonials();
    }

    if (
        state.currentView === "contributions" &&
        hasPermission("manage_contributions")
    ) {
        await loadContributions();
    }

    if (state.currentView === "updates" && hasPermission("manage_updates")) {
        await window.AdminUpdates?.refresh();
    }

    if (window.AdminExtra && canAccessView(state.currentView)) {
        await window.AdminExtra.refresh(state.currentView);
    }
}
// =========================================
// ADMINISTRATOR LOGOUT
// =========================================

logoutButton.addEventListener("click", async () => {

    const confirmed = await MSWUI.confirm(
        "Are you sure you want to sign out?",
        {
            title: "Confirm Sign Out",
            confirmText: "Sign Out"
        }
    );

    if (!confirmed) {
        return;
    }

    logoutButton.disabled = true;

    try {

        const result = await apiRequest("/auth/logout", {
            method: "POST"
        });

        showLogin(result.message);

    } catch (error) {

        MSWUI.notify(error.message, "error");

    } finally {

        logoutButton.disabled = false;
    }

});

// =========================================
// DARK MODE
// =========================================

const themeToggle = document.getElementById("themeToggle");

// Apply selected theme
function applyTheme(theme) {

    document.documentElement.setAttribute("data-theme", theme);

    if (themeToggle) {

        if (theme === "dark") {
            themeToggle.textContent = "\u2600\uFE0F Light Mode";
            themeToggle.setAttribute("aria-label", "Switch to light mode");
        } else {
            themeToggle.textContent = "\uD83C\uDF19 Dark Mode";
            themeToggle.setAttribute("aria-label", "Switch to dark mode");
        }
    }

    localStorage.setItem("adminTheme", theme);
}

// Restore previously selected theme
const savedTheme = localStorage.getItem("adminTheme") || "light";

applyTheme(savedTheme);

// Toggle between light and dark
if (themeToggle) {

    themeToggle.addEventListener("click", () => {

        const currentTheme =
            document.documentElement.getAttribute("data-theme");

        applyTheme(currentTheme === "dark" ? "light" : "dark");

    });

}


// =========================================
// SEND EMAIL REPLY
// =========================================

replyForm.addEventListener("submit", async (event) => {
    event.preventDefault();

    const messageId = state.currentMessageId;

    if (!messageId) {
        MSWUI.notify("Please select a message first.", "warning");
        return;
    }

    const subject = replySubject.value.trim();
    const replyBodyText = replyBody.value.trim();

    if (!subject || !replyBodyText) {
        MSWUI.notify("Please enter both the subject and reply message.", "warning");
        return;
    }

    sendReplyButton.disabled = true;
    sendReplyButton.textContent = "Sending...";

    try {
        await apiRequest(
            `/admin/contact-messages/${messageId}/replies`,
            {
                method: "POST",
                body: JSON.stringify({
                    subject,
                    replyBody: replyBodyText
                })
            }
        );

        MSWUI.notify("Reply successfully submitted to Resend.", "success");

        replyBody.value = "";

        await loadReplyHistory(messageId);
        await loadDashboard();

    } catch (error) {
        await loadReplyHistory(messageId);
        MSWUI.notify(`Unable to send reply: ${error.message}`, "error");

    } finally {
        sendReplyButton.disabled = false;
        sendReplyButton.textContent = "Send Email Reply";
    }
});

checkExistingSession();
