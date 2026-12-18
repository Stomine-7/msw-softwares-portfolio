"use strict";

/* =========================================
   MSW CHAT
========================================= */

const API_BASE = (() => {
    const host = window.location.hostname;
    const isLocal = host === "localhost" || host === "127.0.0.1";

    if (isLocal && window.location.port !== "3000") {
        return `${window.location.protocol}//${host}:3000/api`;
    }

    return `${window.location.origin}/api`;
})();

const chatState = {
    currentAdmin: null,
    conversations: [],
    administrators: [],
    onlineAdministrators: [],
    onlineAdministratorIds: new Set(),
    presenceLoaded: false,
    presenceUnavailable: false,
    messageToShare: null,
    activeConversation: null,
    messages: [],
    loadingMessages: false,
    sendingMessage: false,
    profilePreviewUrl: null,
    selectedAttachments: []
};

let chatRefreshInProgress = false;
let chatPollingTimer = null;
let presencePollingTimer = null;
let presenceRefreshInProgress = false;
let chatPendingMessageRender = false;
let chatNewMessageCount = 0;
let cameraStream = null;
let cameraRecorder = null;
let cameraRecorderHandlers = null;
let cameraRecordingChunks = [];
let cameraRecordingSize = 0;
let cameraCaptureRequestId = 0;
let cameraRecordingLimitReached = false;

const MAX_CHAT_ATTACHMENT_COUNT = 5;
const MAX_CHAT_ATTACHMENT_SIZE = 25 * 1024 * 1024;
const MAX_CHAT_ATTACHMENT_TOTAL_SIZE = 50 * 1024 * 1024;
const MAX_CAPTURED_VIDEO_SIZE = 24 * 1024 * 1024;
const CHAT_DOCUMENT_PREVIEW_TYPES = {
    "application/pdf": {
        badge: "PDF",
        label: "PDF document",
        className: "document-pdf"
    },
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": {
        badge: "DOCX",
        label: "Word document",
        className: "document-word"
    },
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
        badge: "XLSX",
        label: "Spreadsheet",
        className: "document-sheet"
    },
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": {
        badge: "PPTX",
        label: "Presentation",
        className: "document-slides"
    },
    "text/plain": {
        badge: "TXT",
        label: "Text document",
        className: "document-text"
    },
    "text/csv": {
        badge: "CSV",
        label: "CSV spreadsheet",
        className: "document-sheet"
    }
};

const elements = {
    loadingScreen: document.getElementById("loadingScreen"),
    errorScreen: document.getElementById("errorScreen"),
    errorMessage: document.getElementById("errorMessage"),
    chatLayout: document.getElementById("chatLayout"),
    backToConversationsButton: document.getElementById("backToConversationsButton"),
    currentAdminName: document.getElementById("currentAdminName"),
    profilePicturePreview: document.getElementById("profilePicturePreview"),
    profilePictureStatus: document.getElementById("profilePictureStatus"),
    profilePictureInput: document.getElementById("profilePictureInput"),
    uploadProfilePictureButton: document.getElementById("uploadProfilePictureButton"),
    removeProfilePictureButton: document.getElementById("removeProfilePictureButton"),
    logoutButton: document.getElementById("logoutButton"),
    refreshButton: document.getElementById("refreshButton"),
    conversationList: document.getElementById("conversationList"),
    onlineAdministratorList: document.getElementById("onlineAdministratorList"),
    onlineAdminCount: document.getElementById("onlineAdminCount"),
    welcomePanel: document.getElementById("welcomePanel"),
    activeChat: document.getElementById("activeChat"),
    activeConversationTitle: document.getElementById("activeConversationTitle"),
    activeConversationSubtitle: document.getElementById("activeConversationSubtitle"),
    groupConversationDescription: document.getElementById("groupConversationDescription"),
    privateConversationAvatar: document.getElementById("privateConversationAvatar"),
    groupConversationAvatar: document.getElementById("groupConversationAvatar"),
    openGroupSettingsButton: document.getElementById("openGroupSettingsButton"),
groupSettingsPage: document.getElementById("groupSettingsPage"),
backToGroupChatButton: document.getElementById("backToGroupChatButton"),
groupSettingsPicturePreview: document.getElementById("groupSettingsPicturePreview"),
groupSettingsGroupName: document.getElementById("groupSettingsGroupName"),
groupSettingsMemberCount: document.getElementById("groupSettingsMemberCount"),
groupPictureInput: document.getElementById("groupPictureInput"),
removeGroupPictureButton: document.getElementById("removeGroupPictureButton"),
groupSettingsForm: document.getElementById("groupSettingsForm"),
groupSettingsTitle: document.getElementById("groupSettingsTitle"),
groupSettingsDescription: document.getElementById("groupSettingsDescription"),
saveGroupSettingsButton: document.getElementById("saveGroupSettingsButton"),
groupSettingsMembers: document.getElementById("groupSettingsMembers"),
deleteGroupSection: document.getElementById("deleteGroupSection"),
deleteGroupButton: document.getElementById("deleteGroupButton"),
    privateConversationBadge: document.getElementById("privateConversationBadge"),
    privatePresenceIndicator: document.getElementById("privatePresenceIndicator"),
    privateConversationVerificationIcon: document.getElementById("privateConversationVerificationIcon"),
    messageList: document.getElementById("messageList"),
    newMessagesButton: document.getElementById("newMessagesButton"),
    newMessagesCount: document.getElementById("newMessagesCount"),
    messageForm: document.getElementById("messageForm"),
    messageInput: document.getElementById("messageInput"),
    attachmentInput: document.getElementById("attachmentInput"),
    attachButton: document.getElementById("attachButton"),
    attachmentSourceDialog: document.getElementById("attachmentSourceDialog"),
    attachmentGalleryButton: document.getElementById("attachmentGalleryButton"),
    attachmentCameraPhotoButton: document.getElementById("attachmentCameraPhotoButton"),
    attachmentCameraVideoButton: document.getElementById("attachmentCameraVideoButton"),
    cameraCaptureDialog: document.getElementById("cameraCaptureDialog"),
    cameraCaptureStatus: document.getElementById("cameraCaptureStatus"),
    cameraPreview: document.getElementById("cameraPreview"),
    cameraPhotoCanvas: document.getElementById("cameraPhotoCanvas"),
    takeCameraPhotoButton: document.getElementById("takeCameraPhotoButton"),
    startVideoRecordingButton: document.getElementById("startVideoRecordingButton"),
    stopVideoRecordingButton: document.getElementById("stopVideoRecordingButton"),
    selectedAttachments: document.getElementById("selectedAttachments"),
    sendButton: document.getElementById("sendButton"),
    newGroupButton: document.getElementById("newGroupButton"),
    newPrivateButton: document.getElementById("newPrivateButton"),
    groupDialog: document.getElementById("groupDialog"),
    groupForm: document.getElementById("groupForm"),
    groupTitle: document.getElementById("groupTitle"),
    groupDescription: document.getElementById("groupDescription"),
    createGroupSubmit: document.getElementById("createGroupSubmit"),
    privateDialog: document.getElementById("privateDialog"),
    privateForm: document.getElementById("privateForm"),
    administratorSelect: document.getElementById("administratorSelect"),
    administratorPicker: document.getElementById("administratorPicker"),
administratorPickerTrigger: document.getElementById("administratorPickerTrigger"),
administratorPickerValue: document.getElementById("administratorPickerValue"),
administratorPickerOptions: document.getElementById("administratorPickerOptions"),
    openPrivateSubmit: document.getElementById("openPrivateSubmit"),
    shareMessageDialog: document.getElementById("shareMessageDialog"),
    shareMessageForm: document.getElementById("shareMessageForm"),
    shareMessageSource: document.getElementById("shareMessageSource"),
    shareMessagePreview: document.getElementById("shareMessagePreview"),
    shareMessageAttachmentPreview: document.getElementById("shareMessageAttachmentPreview"),
    shareConversationSelect: document.getElementById("shareConversationSelect"),
    shareConversationPicker: document.getElementById("shareConversationPicker"),
    shareConversationPickerTrigger: document.getElementById("shareConversationPickerTrigger"),
    shareConversationPickerValue: document.getElementById("shareConversationPickerValue"),
    shareConversationPickerOptions: document.getElementById("shareConversationPickerOptions"),
    shareMessageSubmit: document.getElementById("shareMessageSubmit"),
    toast: document.getElementById("toast")
};

let toastTimeout = null;

async function apiRequest(endpoint, options = {}) {
    const isFormData = options.body instanceof FormData;

    const response = await fetch(`${API_BASE}${endpoint}`, {
        ...options,
        credentials: "include",
        headers: {
            ...(options.body && !isFormData ? {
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
            throw new Error("The server returned an unreadable response.");
        }
    }

    if (!response.ok) {
        if (response.status === 401) {
            showError("Your administrator session has expired. Please sign in again.");
            window.setTimeout(() => {
                window.location.href = "/admin/";
            }, 1200);
        }

        const error = new Error(
            result.message || `Request failed (HTTP ${response.status}).`
        );

        error.status = response.status;
        throw error;
    }

    return result;
}

function showError(message) {
    elements.loadingScreen.hidden = true;
    elements.chatLayout.hidden = true;
    elements.errorScreen.hidden = false;
    elements.errorMessage.textContent = message;
}

function showToast(message, type = "success") {
    elements.toast.textContent = message;
    elements.toast.className = `toast visible${type === "error" ? " error" : ""}`;

    if (toastTimeout) {
        window.clearTimeout(toastTimeout);
    }

    toastTimeout = window.setTimeout(() => {
        elements.toast.className = "toast";
    }, 3500);
}

function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, character => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;"
    })[character]);
}

function formatDate(value) {
    if (!value) return "";

    const date = new Date(value);

    if (Number.isNaN(date.getTime())) return "";

    return date.toLocaleString([], {
        dateStyle: "short",
        timeStyle: "short"
    });
}

function getConversationTitle(conversation) {
    if (conversation.conversation_type === "group") {
        return conversation.title || "Untitled group";
    }

    return conversation.other_admin_name || conversation.title || "Private conversation";
}

function getBadge(adminType) {
    if (adminType === "super_admin") {
        return '<span class="admin-badge super">Super Admin</span>';
    }

    if (adminType === "delegated") {
        return '<span class="admin-badge delegated">Delegated Admin</span>';
    }

    return "";
}

function setProfilePicturePreview(url, status) {
    if (chatState.profilePreviewUrl) {
        URL.revokeObjectURL(chatState.profilePreviewUrl);
        chatState.profilePreviewUrl = null;
    }

    elements.profilePicturePreview.src =
        url || "/assets/badges/admin-grey.svg";

    elements.profilePictureStatus.textContent = status;
}

function loadProfilePicture() {
    const pictureUrl = chatState.currentAdmin?.profile_picture_url;

    setProfilePicturePreview(
        pictureUrl
            ? `${pictureUrl}?v=${Date.now()}`
            : null,
        pictureUrl ? "Current profile picture" : "No profile picture selected"
    );

    elements.removeProfilePictureButton.disabled = !pictureUrl;
    elements.uploadProfilePictureButton.disabled = true;
}

async function uploadProfilePicture() {
    const file = elements.profilePictureInput.files?.[0];

    if (!file) {
        showToast("Choose a profile picture first.", "error");
        return;
    }

    const formData = new FormData();
    formData.append("profilePicture", file);

    elements.uploadProfilePictureButton.disabled = true;
    elements.uploadProfilePictureButton.textContent = "Uploading...";

    try {
        const result = await apiRequest("/chat/profile-picture", {
            method: "POST",
            body: formData
        });

        chatState.currentAdmin.profile_picture_url =
            result.profile_picture_url;

        elements.profilePictureInput.value = "";

        loadProfilePicture();
        showToast("Profile picture updated successfully.");
    } catch (error) {
        showToast(error.message || "Could not upload profile picture.", "error");
        elements.uploadProfilePictureButton.disabled = false;
    } finally {
        elements.uploadProfilePictureButton.textContent = "Upload picture";
    }
}

async function removeProfilePicture() {
    if (!chatState.currentAdmin?.profile_picture_url) {
        return;
    }

    if (!(await MSWUI.confirm("Remove your profile picture?", {
        title: "Remove Profile Picture",
        confirmText: "Remove",
        danger: true
    }))) {
        return;
    }

    elements.removeProfilePictureButton.disabled = true;

    try {
        await apiRequest("/chat/profile-picture", {
            method: "DELETE"
        });

        chatState.currentAdmin.profile_picture_url = null;
        elements.profilePictureInput.value = "";

        loadProfilePicture();
        showToast("Profile picture removed.");
    } catch (error) {
        elements.removeProfilePictureButton.disabled = false;
        showToast(error.message || "Could not remove profile picture.", "error");
    }
}
function previewSelectedProfilePicture() {
    const file = elements.profilePictureInput.files?.[0];

    if (!file) {
        loadProfilePicture();
        return;
    }

    const allowedTypes = [
        "image/jpeg",
        "image/png",
        "image/webp"
    ];

    if (!allowedTypes.includes(file.type)) {
        elements.profilePictureInput.value = "";
        loadProfilePicture();
        showToast("Choose a JPEG, PNG or WebP image.", "error");
        return;
    }

    if (file.size > 2 * 1024 * 1024) {
        elements.profilePictureInput.value = "";
        loadProfilePicture();
        showToast("The image must not exceed 2 MB.", "error");
        return;
    }

    if (chatState.profilePreviewUrl) {
        URL.revokeObjectURL(chatState.profilePreviewUrl);
    }

    chatState.profilePreviewUrl = URL.createObjectURL(file);

    elements.profilePicturePreview.src = chatState.profilePreviewUrl;
    elements.profilePictureStatus.textContent = file.name;
    elements.uploadProfilePictureButton.disabled = false;
}
async function verifySession() {
    const result = await apiRequest("/auth/me");

    if (
        !result.user ||
        !["super_admin", "delegated"].includes(result.user.admin_type)
    ) {
        throw new Error("An active administrator account is required.");
    }

    chatState.currentAdmin = result.user;

    elements.currentAdminName.textContent = result.user.full_name || "Administrator";

    loadProfilePicture();
    elements.loadingScreen.hidden = true;
    elements.errorScreen.hidden = true;
    elements.chatLayout.hidden = false;
}

async function loadConversations() {
    const result = await apiRequest("/chat/conversations");

    const nextConversations = Array.isArray(result.conversations)
        ? result.conversations
        : [];

    const previousData = JSON.stringify(chatState.conversations);
    const nextData = JSON.stringify(nextConversations);

    chatState.conversations = nextConversations;

    if (previousData !== nextData) {
        renderConversations();
    }
}

function renderConversations() {
    if (!chatState.conversations.length) {
        elements.conversationList.innerHTML =
            '<p class="empty-state">No conversations yet. Create a group or start a private chat.</p>';
        updatePrivateConversationPresenceIndicators();
        return;
    }

    elements.conversationList.replaceChildren();

    chatState.conversations.forEach(conversation => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "conversation-item";

        if (
            chatState.activeConversation &&
            String(chatState.activeConversation.id) === String(conversation.id)
        ) {
            button.classList.add("active");
        }

        const isGroup = conversation.conversation_type === "group";

        const details = document.createElement("div");
        details.className = "conversation-item-details";

        let avatar;


if (isGroup) {
    if (conversation.group_picture_url) {
        avatar = document.createElement("img");
        avatar.className =
            "conversation-avatar conversation-avatar-group";
        avatar.src = conversation.group_picture_url;
        avatar.alt = "Group conversation";

        avatar.addEventListener("error", () => {
            const fallback = document.createElement("div");
            fallback.className =
                "conversation-avatar conversation-avatar-group";
            fallback.textContent = "\u{1F465}";
            fallback.setAttribute("aria-label", "Group conversation");
            fallback.setAttribute("role", "img");

            avatar.replaceWith(fallback);
        }, { once: true });
    } else {
        avatar = document.createElement("div");
        avatar.className =
            "conversation-avatar conversation-avatar-group";
        avatar.textContent = "\u{1F465}";
        avatar.setAttribute("aria-label", "Group conversation");
        avatar.setAttribute("role", "img");
    }
} else {

            avatar = document.createElement("img");
            avatar.className = "conversation-avatar conversation-avatar-private";
            avatar.alt = "";

            const defaultAvatar =
                conversation.other_admin_type === "super_admin"
                    ? "/assets/badges/admin-grey.svg"
                    : "/assets/badges/admin-yellow.svg";

            avatar.src =
                conversation.other_admin_profile_picture_url || defaultAvatar;

            avatar.addEventListener("error", () => {
                avatar.src = defaultAvatar;
            }, { once: true });
        }

        const titleRow = document.createElement("div");
        titleRow.className = "conversation-item-title-row";

        const title = document.createElement("strong");
        title.textContent = getConversationTitle(conversation);
        titleRow.appendChild(title);

        if (!isGroup) {
            const verificationBadge = document.createElement("img");
            verificationBadge.className = "conversation-item-verification-badge";
            verificationBadge.src =
                conversation.other_admin_type === "super_admin"
                    ? "/assets/badges/admin-grey.svg"
                    : "/assets/badges/admin-yellow.svg";

            verificationBadge.alt =
                conversation.other_admin_type === "super_admin"
                    ? "Super Admin verification badge"
                    : "Delegated Admin verification badge";

            titleRow.appendChild(verificationBadge);

            const presenceDot = document.createElement("span");
            presenceDot.className = "presence-dot conversation-presence-dot is-unknown";
            presenceDot.dataset.adminId = String(conversation.other_admin_id || "");
            presenceDot.setAttribute("role", "img");
            presenceDot.setAttribute("aria-label", "Status unavailable");
            titleRow.appendChild(presenceDot);
        }

        const unreadCount = Number(conversation.unread_count) || 0;

        if (unreadCount > 0) {
            const unreadBadge = document.createElement("span");
            unreadBadge.className = "conversation-unread-badge";
            unreadBadge.textContent =
                unreadCount > 99 ? "99+" : String(unreadCount);
            unreadBadge.setAttribute(
                "aria-label",
                `${unreadCount} unread messages`
            );

            titleRow.appendChild(unreadBadge);
        }
        const preview = document.createElement("small");
        preview.textContent = conversation.last_message || (
            isGroup
                ? `${conversation.member_count} active members`
                : "No messages yet"
        );

        const time = document.createElement("small");
        time.textContent = formatDate(conversation.last_message_at);

        details.append(titleRow, preview, time);
        button.append(avatar, details);

        button.addEventListener("click", () => {
            openConversation(conversation);
        });

        elements.conversationList.appendChild(button);
    });

    updatePrivateConversationPresenceIndicators();
}

function renderOnlineAdministrators() {
    elements.onlineAdministratorList.replaceChildren();
    elements.onlineAdminCount.textContent =
        String(chatState.onlineAdministrators.length);

    if (!chatState.presenceLoaded) {
        elements.onlineAdministratorList.innerHTML =
            '<p class="empty-state">Checking online status...</p>';
        return;
    }

    if (chatState.presenceUnavailable) {
        elements.onlineAdminCount.textContent = "-";
        elements.onlineAdministratorList.innerHTML =
            '<p class="empty-state">Online status is temporarily unavailable.</p>';
        return;
    }

    if (!chatState.onlineAdministrators.length) {
        elements.onlineAdministratorList.innerHTML =
            '<p class="empty-state">No administrators are online right now.</p>';
        return;
    }

    chatState.onlineAdministrators.forEach(administrator => {
        const row = document.createElement("div");
        row.className = "online-admin-item";
        row.setAttribute("role", "listitem");

        const defaultAvatar =
            administrator.admin_type === "super_admin"
                ? "/assets/badges/admin-grey.svg"
                : "/assets/badges/admin-yellow.svg";
        const avatar = document.createElement("img");
        avatar.className = "online-admin-avatar";
        avatar.src = administrator.profile_picture_url || defaultAvatar;
        avatar.alt = "";
        avatar.addEventListener("error", () => {
            avatar.src = defaultAvatar;
        }, { once: true });

        const name = document.createElement("span");
        name.className = "online-admin-name";
        name.textContent = administrator.full_name || "Administrator";

        const status = document.createElement("span");
        status.className = "presence-dot is-online";
        status.setAttribute("role", "img");
        status.setAttribute("aria-label", "Online now");

        row.append(avatar, name, status);
        elements.onlineAdministratorList.appendChild(row);
    });
}

function updatePrivateConversationPresenceIndicators() {
    elements.conversationList
        .querySelectorAll(".conversation-presence-dot")
        .forEach(indicator => {
            indicator.classList.remove("is-online", "is-offline", "is-unknown");

            if (!chatState.presenceLoaded || chatState.presenceUnavailable) {
                indicator.classList.add("is-unknown");
                indicator.setAttribute("aria-label", "Status unavailable");
                return;
            }

            if (!indicator.dataset.adminId) {
                indicator.classList.add("is-unknown");
                indicator.setAttribute("aria-label", "Status unavailable");
                return;
            }

            const isOnline = chatState.onlineAdministratorIds.has(
                indicator.dataset.adminId
            );
            indicator.classList.add(isOnline ? "is-online" : "is-offline");
            indicator.setAttribute(
                "aria-label",
                isOnline ? "Online now" : "Offline"
            );
        });

    const activeConversation = chatState.activeConversation;
    const isActiveAdminOnline =
        activeConversation?.conversation_type === "private" &&
        chatState.presenceLoaded &&
        !chatState.presenceUnavailable &&
        chatState.onlineAdministratorIds.has(
            String(activeConversation.other_admin_id || "")
        );

    elements.privatePresenceIndicator.hidden = !isActiveAdminOnline;
}

async function refreshPresence() {
    if (
        presenceRefreshInProgress ||
        document.visibilityState !== "visible"
    ) {
        return;
    }

    presenceRefreshInProgress = true;
    const previousAdministrators =
        JSON.stringify(chatState.onlineAdministrators);
    const wasPresenceLoaded = chatState.presenceLoaded;
    const wasPresenceUnavailable = chatState.presenceUnavailable;

    try {
        const result = await apiRequest("/chat/presence", {
            method: "POST"
        });

        if (!Array.isArray(result.onlineAdministrators)) {
            throw new Error("The presence response was invalid.");
        }

        chatState.onlineAdministrators = result.onlineAdministrators;
        chatState.onlineAdministratorIds = new Set(
            result.onlineAdministrators.map(administrator =>
                String(administrator.id)
            )
        );
        chatState.presenceLoaded = true;
        chatState.presenceUnavailable = false;
    } catch (error) {
        chatState.onlineAdministrators = [];
        chatState.onlineAdministratorIds = new Set();
        chatState.presenceUnavailable = true;
        if (!wasPresenceUnavailable) {
            console.error("MSW Chat presence refresh failed:", error);
        }
    } finally {
        chatState.presenceLoaded = true;
        if (
            !wasPresenceLoaded ||
            wasPresenceUnavailable !== chatState.presenceUnavailable ||
            previousAdministrators !==
                JSON.stringify(chatState.onlineAdministrators)
        ) {
            renderOnlineAdministrators();
        }
        updatePrivateConversationPresenceIndicators();
        presenceRefreshInProgress = false;
    }
}

function startPresenceMonitoring() {
    if (presencePollingTimer !== null) return;

    presencePollingTimer = window.setInterval(() => {
        refreshPresence();
    }, 30000);
}

async function loadAdministrators() {
    const result = await apiRequest("/chat/administrators");

    chatState.administrators = Array.isArray(result.administrators)
        ? result.administrators
        : [];

    renderAdministratorOptions();
}

function closeAdministratorPicker() {
    elements.administratorPickerOptions.hidden = true;
    elements.administratorPickerTrigger.setAttribute("aria-expanded", "false");
}

function openAdministratorPicker() {
    if (elements.administratorPickerOptions.children.length === 0) {
        return;
    }

    elements.administratorPickerOptions.hidden = false;
    elements.administratorPickerTrigger.setAttribute("aria-expanded", "true");
}

function resetAdministratorPicker() {
    elements.administratorSelect.value = "";
    elements.administratorPickerValue.textContent = "Select an administrator";
    closeAdministratorPicker();
}

function selectAdministrator(userId, label) {
    elements.administratorSelect.value = String(userId);
    elements.administratorPickerValue.textContent = label;
    closeAdministratorPicker();
}

function renderAdministratorOptions() {
    elements.administratorSelect.replaceChildren();
    elements.administratorPickerOptions.replaceChildren();

    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "Select an administrator";
    elements.administratorSelect.appendChild(placeholder);

    const administrators = chatState.administrators.filter(
        admin => String(admin.id) !== String(chatState.currentAdmin.id)
    );

    administrators.forEach(admin => {
        const label =
            `${admin.full_name} (${admin.admin_type === "super_admin"
                ? "Super Admin"
                : "Delegated Admin"})`;

        const option = document.createElement("option");
        option.value = String(admin.id);
        option.textContent = label;
        elements.administratorSelect.appendChild(option);

        const button = document.createElement("button");
        button.type = "button";
        button.className = "admin-picker-option";
        button.setAttribute("role", "option");
        button.setAttribute("aria-selected", "false");
        button.textContent = label;

        button.addEventListener("click", () => {
            selectAdministrator(admin.id, label);
        });

        elements.administratorPickerOptions.appendChild(button);
    });

    if (administrators.length === 0) {
        placeholder.textContent = "No other active administrators available";
        elements.administratorPickerValue.textContent =
            "No other active administrators available";
    } else {
        elements.administratorPickerValue.textContent =
            "Select an administrator";
    }

    closeAdministratorPicker();
}

function closeShareConversationPicker() {
    elements.shareConversationPickerOptions.hidden = true;
    elements.shareConversationPickerTrigger.setAttribute("aria-expanded", "false");
}

function openShareConversationPicker() {
    if (elements.shareConversationPickerOptions.children.length === 0) return;

    elements.shareConversationPickerOptions.hidden = false;
    elements.shareConversationPickerTrigger.setAttribute("aria-expanded", "true");
}

function selectShareConversation(id, title) {
    elements.shareConversationSelect.value = String(id);
    elements.shareConversationPickerValue.textContent = title;
    elements.shareConversationPickerTrigger.setAttribute("aria-invalid", "false");
    elements.shareConversationPickerOptions
        .querySelectorAll('[role="option"]')
        .forEach(option => {
            option.setAttribute(
                "aria-selected",
                String(option.dataset.conversationId) === String(id)
            );
        });
    closeShareConversationPicker();
    elements.shareConversationPickerTrigger.focus();
}


async function saveGroupSettings(event) {
    event.preventDefault();

    const conversation = chatState.activeConversation;

    if (!conversation || conversation.conversation_type !== "group") {
        return;
    }

    const title = elements.groupSettingsTitle.value.trim();
    const description = elements.groupSettingsDescription.value.trim();

    if (!title || title.length > 120) {
        showToast("Group name must contain 1–120 characters.", "error");
        return;
    }

    if (description.length > 500) {
        showToast("Group description cannot exceed 500 characters.", "error");
        return;
    }

    elements.saveGroupSettingsButton.disabled = true;

    try {
        const result = await apiRequest(
            `/chat/conversations/${encodeURIComponent(conversation.id)}`,
            {
                method: "PATCH",
                body: JSON.stringify({ title, description })
            }
        );

        conversation.title = result.conversation?.title || title;
        conversation.description =
            result.conversation?.description ?? description;

        const matchingConversation = chatState.conversations.find(
            item => String(item.id) === String(conversation.id)
        );

        if (matchingConversation) {
            matchingConversation.title = conversation.title;
            matchingConversation.description = conversation.description;
        }

        elements.activeConversationTitle.textContent = conversation.title;

        elements.groupConversationDescription.textContent =
            conversation.description;

        elements.groupConversationDescription.hidden =
            !conversation.description;

        elements.groupSettingsGroupName.textContent = conversation.title;

        renderConversations();

        showToast("Group information updated successfully.");
    } catch (error) {
        showToast(
            error.message || "Could not update group information.",
            "error"
        );
    } finally {
        elements.saveGroupSettingsButton.disabled = false;
    }
}


async function uploadGroupPicture() {
    const conversation = chatState.activeConversation;
    const file = elements.groupPictureInput.files[0];

    if (!conversation || conversation.conversation_type !== "group") {
        return;
    }

    if (!file) {
        return;
    }

    if (file.size > 2 * 1024 * 1024) {
        showToast("Group picture must not exceed 2 MB.", "error");
        elements.groupPictureInput.value = "";
        return;
    }

    const formData = new FormData();
    formData.append("groupPicture", file);

    elements.groupPictureInput.disabled = true;

    try {
        const result = await apiRequest(
            `/chat/conversations/${encodeURIComponent(conversation.id)}/group-picture`,
            {
                method: "POST",
                body: formData
            }
        );

        conversation.group_picture_url =
            result.group_picture_url
                ? `${result.group_picture_url}?t=${Date.now()}`
                : null;

        const matchingConversation = chatState.conversations.find(
            item => String(item.id) === String(conversation.id)
        );

        if (matchingConversation) {
            matchingConversation.group_picture_url =
                conversation.group_picture_url;
        }

        await loadGroupSettings();
        renderConversations();

        showToast("Group picture updated successfully.");
    } catch (error) {
        showToast(
            error.message || "Could not upload group picture.",
            "error"
        );
    } finally {
        elements.groupPictureInput.disabled = false;
        elements.groupPictureInput.value = "";
    }
}


async function removeGroupPicture() {
    const conversation = chatState.activeConversation;

    if (!conversation || conversation.conversation_type !== "group") {
        return;
    }

    if (!conversation.group_picture_url) {
        showToast("This group does not have a custom picture.", "error");
        return;
    }

    const confirmed = await MSWUI.confirm(
        "Remove this group's custom picture and restore its default avatar?",
        {
            title: "Remove Group Picture",
            confirmText: "Remove",
            danger: true
        }
    );

    if (!confirmed) {
        return;
    }

    elements.removeGroupPictureButton.disabled = true;

    try {
        await apiRequest(
            `/chat/conversations/${encodeURIComponent(conversation.id)}/group-picture`,
            {
                method: "DELETE"
            }
        );

        conversation.group_picture_url = null;

        const matchingConversation = chatState.conversations.find(
            item => String(item.id) === String(conversation.id)
        );

        if (matchingConversation) {
            matchingConversation.group_picture_url = null;
        }

        await loadGroupSettings();
        renderConversations();

        showToast("Group picture removed successfully.");
    } catch (error) {
        showToast(
            error.message || "Could not remove group picture.",
            "error"
        );
    } finally {
        elements.removeGroupPictureButton.disabled = false;
    }
}


async function deleteGroupPermanently() {
    const conversation = chatState.activeConversation;

    if (!conversation || conversation.conversation_type !== "group") {
        return;
    }

    if (chatState.currentAdmin?.admin_type !== "super_admin") {
        showToast("Only a Super Admin can permanently delete a group.", "error");
        return;
    }

    const confirmed = await MSWUI.confirm(

        `PERMANENTLY DELETE "${conversation.title}"?\n\n` +
        "This will delete the group for everyone, including:\n" +
        "- All group messages and conversation history\n" +
        "- All group members and membership records\n" +
        "- All stored message attachments\n" +
        "- The custom group picture\n\n" +
        "This action cannot be undone.\n\n" +
        "Are you absolutely sure?"
    ,
        {
            title: "Permanently Delete Group",
            confirmText: "Delete Group",
            danger: true
        }
    );

    if (!confirmed) {
        return;
    }

    elements.deleteGroupButton.disabled = true;

    try {
        await apiRequest(
            `/chat/conversations/group/${encodeURIComponent(conversation.id)}`,
            {
                method: "DELETE"
            }
        );

        chatState.conversations = chatState.conversations.filter(
            item => String(item.id) !== String(conversation.id)
        );

        chatState.activeConversation = null;
        chatState.messages = [];
        chatPendingMessageRender = false;

        elements.groupSettingsPage.hidden = true;
        elements.activeChat.hidden = true;
        elements.welcomePanel.hidden = false;

        elements.openGroupSettingsButton.hidden = true;
        elements.groupConversationDescription.hidden = true;

        elements.messageList.replaceChildren();
        elements.selectedAttachments.replaceChildren();

        elements.chatLayout.classList.remove("mobile-conversation-open");

        renderConversations();

        showToast("Group permanently deleted for everyone.");
    } catch (error) {
        showToast(
            error.message || "Could not permanently delete the group.",
            "error"
        );
    } finally {
        elements.deleteGroupButton.disabled = false;
    }
}


async function loadGroupSettings() {
    const conversation = chatState.activeConversation;

    if (!conversation || conversation.conversation_type !== "group") {
        return;
    }

    const conversationId = encodeURIComponent(conversation.id);

    elements.groupSettingsGroupName.textContent =
        conversation.title || "Group";

    elements.groupSettingsTitle.value =
        conversation.title || "";

    elements.groupSettingsDescription.value =
        conversation.description || "";

    elements.deleteGroupSection.hidden =
        chatState.currentAdmin?.admin_type !== "super_admin";

    // Display the current group picture or default avatar.
    elements.groupSettingsPicturePreview.replaceChildren();

    if (conversation.group_picture_url) {
        const image = document.createElement("img");

        image.src = conversation.group_picture_url;
        image.alt = "Group picture";
        image.className = "group-settings-picture-image";

        image.addEventListener("error", () => {
            elements.groupSettingsPicturePreview.textContent = "\u{1F465}";
        }, { once: true });

        elements.groupSettingsPicturePreview.appendChild(image);
    } else {
        elements.groupSettingsPicturePreview.textContent = "\u{1F465}";
    }

    try {
        const result = await apiRequest(
            `/chat/conversations/${conversationId}/members`
        );

        const members = Array.isArray(result.members)
            ? result.members
            : [];

        elements.groupSettingsMemberCount.textContent =
            `${members.length} active ${members.length === 1 ? "member" : "members"}`;

        elements.groupSettingsMembers.replaceChildren();

        members.forEach((member) => {
            const memberRow = document.createElement("div");
            memberRow.className = "group-settings-member";

            const avatar = document.createElement("div");
            avatar.className = "group-settings-member-avatar";

            if (member.profile_picture_url) {
                const image = document.createElement("img");

                image.src = member.profile_picture_url;
                image.alt = "";
                image.addEventListener("error", () => {
                    avatar.textContent = "\u{1F464}";
                }, { once: true });

                avatar.appendChild(image);
            } else {
                avatar.textContent = "\u{1F464}";
            }

            const details = document.createElement("div");
            details.className = "group-settings-member-details";

            const name = document.createElement("strong");
            name.textContent = member.full_name || "Administrator";

            const role = document.createElement("span");
            role.className = "group-settings-member-role";

            role.textContent =
                member.admin_type === "super_admin"
                    ? "Super Admin"
                    : "Delegated Administrator";

            details.append(name, role);
            memberRow.append(avatar, details);

            elements.groupSettingsMembers.appendChild(memberRow);
        });

        if (members.length === 0) {
            const emptyMessage = document.createElement("p");
            emptyMessage.textContent = "No active group members found.";
            elements.groupSettingsMembers.appendChild(emptyMessage);
        }
    } catch (error) {
        showToast(
            error.message || "Could not load group members.",
            "error"
        );
    }
}


async function openGroupSettingsPage() {
    const conversation = chatState.activeConversation;

    if (!conversation || conversation.conversation_type !== "group") {
        return;
    }

    elements.groupSettingsPage.hidden = false;
    elements.groupSettingsPage.scrollTop = 0;
    elements.messageList.hidden = true;
    elements.newMessagesButton.hidden = true;
    elements.selectedAttachments.hidden = true;
    elements.messageForm.hidden = true;

    const composerNote = document.querySelector(".composer-note");

    if (composerNote) {
        composerNote.hidden = true;
    }

    await loadGroupSettings();
}


function closeGroupSettingsPage() {
    elements.groupSettingsPage.hidden = true;
    elements.messageList.hidden = false;
    elements.selectedAttachments.hidden = false;
    elements.messageForm.hidden = false;
    elements.newMessagesButton.hidden = true;

    const composerNote = document.querySelector(".composer-note");

    if (composerNote) {
        composerNote.hidden = false;
    }
}

async function openConversation(conversation) {
    chatPendingMessageRender = false;
    chatState.activeConversation = conversation;
    chatState.messages = [];
    elements.chatLayout.classList.add("mobile-conversation-open");

    elements.welcomePanel.hidden = true;
    elements.activeChat.hidden = false;
        elements.groupSettingsPage.hidden = true;
    elements.messageList.hidden = false;
    elements.selectedAttachments.hidden = false;
    elements.messageForm.hidden = false;

    const composerNote = document.querySelector(".composer-note");
    if (composerNote) composerNote.hidden = false;

    const isPrivate = conversation.conversation_type === "private";
    elements.openGroupSettingsButton.hidden = isPrivate;
    elements.groupConversationDescription.textContent =
    conversation.description || "";

elements.groupConversationDescription.hidden =
    isPrivate || !conversation.description;

    elements.privateConversationAvatar.hidden = !isPrivate;
    elements.groupConversationAvatar.hidden = isPrivate;
    elements.privateConversationBadge.hidden = !isPrivate;
    elements.privateConversationVerificationIcon.hidden = !isPrivate;

    if (isPrivate) {
        const otherAdminType = conversation.other_admin_type;
        const defaultAvatar =
            otherAdminType === "super_admin"
                ? "/assets/badges/admin-grey.svg"
                : "/assets/badges/admin-yellow.svg";

        elements.privateConversationAvatar.src =
            conversation.other_admin_profile_picture_url || defaultAvatar;

        elements.privateConversationVerificationIcon.src = defaultAvatar;
        elements.privateConversationVerificationIcon.alt =
            otherAdminType === "super_admin"
                ? "Super Admin verification badge"
                : "Delegated Admin verification badge";

        elements.activeConversationTitle.textContent =
            conversation.other_admin_name || getConversationTitle(conversation);

        elements.privateConversationBadge.className =
            otherAdminType === "super_admin"
                ? "admin-badge super"
                : "admin-badge delegated";

        elements.privateConversationBadge.textContent =
            otherAdminType === "super_admin"
                ? "Super Admin"
                : "Delegated Admin";

        elements.activeConversationSubtitle.textContent =
            "Private administrator conversation";
    } else {
        elements.privateConversationAvatar.removeAttribute("src");
        elements.activeConversationTitle.textContent =
            getConversationTitle(conversation);

        elements.activeConversationSubtitle.textContent =
            `${conversation.member_count} active members`;
    }

    updatePrivateConversationPresenceIndicators();

    elements.messageList.innerHTML =
        '<p class="empty-state">Loading messages...</p>';

    renderConversations();

    try {
        await loadMessages(conversation.id, { forceBottom: true });
        elements.messageInput.focus();
    } catch (error) {
        showToast(error.message, "error");
        elements.messageList.textContent = "Unable to load messages.";
    }
}

async function loadMessages(conversationId, options = {}) {
    if (chatState.loadingMessages) return;

    chatState.loadingMessages = true;

    const container = elements.messageList;
    const previousScrollTop = container.scrollTop;
    const wasAtBottom = isMessageListAtBottom();

    const previousIds = new Set(
        chatState.messages.map(message => String(message.id))
    );

    try {
        const result = await apiRequest(
            `/chat/conversations/${encodeURIComponent(conversationId)}/messages`
        );

        if (
            !chatState.activeConversation ||
            String(chatState.activeConversation.id) !== String(conversationId)
        ) {
            return;
        }

        const incomingMessages = Array.isArray(result.messages)
            ? result.messages
            : [];

        const newIncomingMessages = incomingMessages.filter(message =>
            !previousIds.has(String(message.id)) &&
            String(message.sender_id) !== String(chatState.currentAdmin.id)
        );

        chatState.messages = incomingMessages;

        const activeVideo = Array.from(
            container.querySelectorAll(".message-attachment-video")
        ).some(video => !video.paused && !video.ended);

        chatPendingMessageRender = activeVideo;

        // Incremental rendering preserves existing media and playback.
        renderMessages();

        if (options.forceBottom || wasAtBottom) {
            container.scrollTop = container.scrollHeight;
            chatNewMessageCount = 0;
        } else {
            container.scrollTop = previousScrollTop;
            chatNewMessageCount += newIncomingMessages.length;
        }

        updateNewMessagesButton();

        await markVisibleMessagesAsRead(conversationId, chatState.messages);
    } finally {
        chatState.loadingMessages = false;
    }
}
// Automatically mark incoming messages as read only when their
// conversation is active and the browser tab is visible.
async function markVisibleMessagesAsRead(conversationId, messages) {
    if (
        document.visibilityState !== "visible" ||
        elements.activeChat.hidden ||
        !chatState.activeConversation ||
        String(chatState.activeConversation.id) !== String(conversationId)
    ) {
        return;
    }

    const messageIds = messages
        .map(message => message.id)
        .filter(id => id !== null && id !== undefined);

    if (messageIds.length === 0) return;

    const result = await apiRequest(
        `/chat/conversations/${encodeURIComponent(conversationId)}/read`,
        {
            method: "POST",
            body: JSON.stringify({ messageIds })
        }
    );

    if (result.updatedCount > 0) {
        await loadConversations();
    }
}
function openImageLightbox(triggerButton) {
    const imageButtons = Array.from(
        elements.messageList.querySelectorAll(".message-attachment-image-button")
    );

    const gallery = imageButtons
        .map(button => {
            const image = button.querySelector("img");
            return image ? {
                src: image.currentSrc || image.src,
                alt: image.alt || "Image attachment"
            } : null;
        })
        .filter(Boolean);

    let currentIndex = imageButtons.indexOf(triggerButton);

    if (currentIndex < 0 || gallery.length === 0) {
        return;
    }

    const overlay = document.createElement("div");
    overlay.className = "chat-image-lightbox";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", "Image gallery");

    const closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.className = "chat-image-lightbox-close";
    closeButton.textContent = "\u00D7";
    closeButton.setAttribute("aria-label", "Close image gallery");

    const previousButton = document.createElement("button");
    previousButton.type = "button";
    previousButton.className = "chat-image-lightbox-nav chat-image-lightbox-previous";
    previousButton.textContent = "\u2039";
    previousButton.setAttribute("aria-label", "Previous image");

    const nextButton = document.createElement("button");
    nextButton.type = "button";
    nextButton.className = "chat-image-lightbox-nav chat-image-lightbox-next";
    nextButton.textContent = "\u203A";
    nextButton.setAttribute("aria-label", "Next image");

    const image = document.createElement("img");
    image.className = "chat-image-lightbox-image";

    const counter = document.createElement("div");
    counter.className = "chat-image-lightbox-counter";
    counter.setAttribute("aria-live", "polite");

    const previousFocus = document.activeElement;
    const previousBodyOverflow = document.body.style.overflow;
    const previousHtmlOverflow = document.documentElement.style.overflow;

    let wheelDelta = 0;
    let touchStartX = 0;
    let touchStartY = 0;

    function showImage(index) {
        currentIndex = (index + gallery.length) % gallery.length;
        image.src = gallery[currentIndex].src;
        image.alt = gallery[currentIndex].alt;
        counter.textContent = `${currentIndex + 1} / ${gallery.length}`;
    }

    function closeLightbox() {
        document.removeEventListener("keydown", onKeyDown);
        overlay.removeEventListener("wheel", onWheel);
        overlay.removeEventListener("touchstart", onTouchStart);
        overlay.removeEventListener("touchend", onTouchEnd);

        overlay.remove();

        document.body.style.overflow = previousBodyOverflow;
        document.documentElement.style.overflow = previousHtmlOverflow;

        if (previousFocus && typeof previousFocus.focus === "function") {
            previousFocus.focus();
        }
    }

    function onKeyDown(event) {
        if (event.key === "Escape") {
            closeLightbox();
        } else if (event.key === "ArrowLeft" && gallery.length > 1) {
            event.preventDefault();
            showImage(currentIndex - 1);
        } else if (event.key === "ArrowRight" && gallery.length > 1) {
            event.preventDefault();
            showImage(currentIndex + 1);
        }
    }

    function onWheel(event) {
        if (gallery.length <= 1) {
            return;
        }

        event.preventDefault();
        wheelDelta += event.deltaY;

        if (Math.abs(wheelDelta) >= 60) {
            showImage(currentIndex + (wheelDelta > 0 ? 1 : -1));
            wheelDelta = 0;
        }
    }

    function onTouchStart(event) {
        if (event.touches.length !== 1) {
            touchStartX = 0;
            touchStartY = 0;
            return;
        }

        touchStartX = event.touches[0].clientX;
        touchStartY = event.touches[0].clientY;
    }

    function onTouchEnd(event) {
        if (gallery.length <= 1 || touchStartX === 0) {
            return;
        }

        const touch = event.changedTouches[0];
        const deltaX = touch.clientX - touchStartX;
        const deltaY = touch.clientY - touchStartY;

        touchStartX = 0;
        touchStartY = 0;

        if (Math.abs(deltaX) < 50 || Math.abs(deltaX) <= Math.abs(deltaY)) {
            return;
        }

        showImage(currentIndex + (deltaX < 0 ? 1 : -1));
    }

    closeButton.addEventListener("click", closeLightbox);

    previousButton.addEventListener("click", () => {
        showImage(currentIndex - 1);
    });

    nextButton.addEventListener("click", () => {
        showImage(currentIndex + 1);
    });

    overlay.addEventListener("click", event => {
        if (event.target === overlay) {
            closeLightbox();
        }
    });

    if (gallery.length <= 1) {
        previousButton.hidden = true;
        nextButton.hidden = true;
    }

    overlay.append(
        closeButton,
        previousButton,
        image,
        nextButton,
        counter
    );

    document.body.appendChild(overlay);

    document.body.style.overflow = "hidden";
    document.documentElement.style.overflow = "hidden";

    showImage(currentIndex);

    document.addEventListener("keydown", onKeyDown);
    overlay.addEventListener("wheel", onWheel, { passive: false });
    overlay.addEventListener("touchstart", onTouchStart, { passive: true });
    overlay.addEventListener("touchend", onTouchEnd, { passive: true });

    closeButton.focus();
}
function renderMessageAttachments(attachments) {
    if (!Array.isArray(attachments) || attachments.length === 0) {
        return null;
    }

    const container = document.createElement("div");
    container.className = "message-attachments";

    attachments.forEach(attachment => {
        const item = document.createElement("div");
        item.className = "message-attachment";

        const url = attachment.attachment_url;
        const mimeType = attachment.mime_type || "";
        const name = attachment.original_name || "Attachment";
        const documentPreview =
            Object.prototype.hasOwnProperty.call(
                CHAT_DOCUMENT_PREVIEW_TYPES,
                mimeType
            )
                ? CHAT_DOCUMENT_PREVIEW_TYPES[mimeType]
                : null;

        if (
            typeof url !== "string" ||
            !/^\/api\/chat\/attachments\/[1-9]\d*$/.test(url)
        ) {
            return;
        }

        if (documentPreview) {
            const preview = document.createElement("a");
            preview.className =
                `message-document-preview ${documentPreview.className}`;
            preview.href = url;
            preview.download = name;
            preview.target = "_blank";
            preview.rel = "noopener noreferrer";
            preview.setAttribute(
                "aria-label",
                `Download ${name} (${documentPreview.label}, ${formatAttachmentSize(Number(attachment.file_size) || 0)})`
            );

            const badge = document.createElement("span");
            badge.className = "message-document-icon";
            badge.setAttribute("aria-hidden", "true");
            badge.textContent = documentPreview.badge;

            const details = document.createElement("span");
            details.className = "message-document-details";

            const title = document.createElement("strong");
            title.className = "message-document-name";
            title.textContent = name;

            const metadata = document.createElement("span");
            metadata.className = "message-document-meta";
            metadata.textContent =
                `${documentPreview.label} · ${formatAttachmentSize(Number(attachment.file_size) || 0)}`;

            const action = document.createElement("span");
            action.className = "message-document-action";
            action.textContent = "Download";

            details.append(title, metadata);
            preview.append(badge, details, action);
            item.appendChild(preview);
        } else if (mimeType.startsWith("image/") &&
            ["image/jpeg", "image/png", "image/webp", "image/gif"].includes(mimeType)) {
            const imageButton = document.createElement("button");
            imageButton.type = "button";
            imageButton.className = "message-attachment-image-button";
            imageButton.setAttribute("aria-label", `Expand image: ${name}`);

            const image = document.createElement("img");
            image.className = "message-attachment-image";
            image.src = url;
            image.alt = name;
            image.loading = "lazy";

            imageButton.appendChild(image);
            imageButton.addEventListener("click", () => {
                openImageLightbox(imageButton);
            });
            item.appendChild(imageButton);
        } else if (mimeType === "video/mp4") {
            const video = document.createElement("video");
            video.className = "message-attachment-video";
            video.controls = true;
            video.preload = "metadata";
            video.src = url;

            video.addEventListener("ended", () => {
                if (!chatPendingMessageRender || !video.isConnected) {
                    return;
                }

                chatPendingMessageRender = false;
                renderMessages();
            });

            item.appendChild(video);
        } else if (["audio/mpeg", "audio/wav"].includes(mimeType)) {
            const audio = document.createElement("audio");
            audio.className = "message-attachment-audio";
            audio.controls = true;
            audio.preload = "metadata";
            audio.src = url;
            item.appendChild(audio);
        }

        if (!documentPreview) {
            const link = document.createElement("a");
            link.className = "message-attachment-link";
            link.href = url;
            link.textContent = `${name} (${formatAttachmentSize(Number(attachment.file_size) || 0)})`;

            if (
                !["image/jpeg", "image/png", "image/webp", "image/gif",
                    "video/mp4", "audio/mpeg", "audio/wav"].includes(mimeType)
            ) {
                link.download = name;
            }

            link.target = "_blank";
            link.rel = "noopener noreferrer";
            item.appendChild(link);
        }

        container.appendChild(item);
    });

    return container;
}
function isMessageListAtBottom() {
    const container = elements.messageList;

    const remaining =
        container.scrollHeight -
        container.scrollTop -
        container.clientHeight;

    return remaining <= 80;
}

function updateNewMessagesButton() {
    const count = chatNewMessageCount;

    elements.newMessagesButton.hidden = count <= 0;

    elements.newMessagesCount.textContent =
        count > 99 ? "99+" : String(count);

    elements.newMessagesButton.setAttribute(
        "aria-label",
        count === 1
            ? "Jump to 1 new message"
            : `Jump to ${count} new messages`
    );
}

function handleMessageListScroll() {
    if (isMessageListAtBottom() && chatNewMessageCount > 0) {
        chatNewMessageCount = 0;
        updateNewMessagesButton();
    }
}

function jumpToLatestMessages() {
    chatNewMessageCount = 0;
    updateNewMessagesButton();

    elements.messageList.scrollTo({
        top: elements.messageList.scrollHeight,
        behavior: "smooth"
    });
}

function updateMessageReceipt(article, message) {
    const previousStatus = article.querySelector(
        ".message-receipt-status"
    );

    if (previousStatus) {
        previousStatus.remove();
    }

    const isSystem = message.message_type === "system";
    const isOwn = String(message.sender_id) ===
        String(chatState.currentAdmin.id);

    if (!isOwn || isSystem) return;

    const recipientCount =
        Number(message.receipt_recipient_count) || 0;
    const deliveredCount =
        Number(message.receipt_delivered_count) || 0;
    const readCount =
        Number(message.receipt_read_count) || 0;

    let receiptState = "sent";
    let receiptLabel = "Sent";

    if (recipientCount > 0 && readCount >= recipientCount) {
        receiptState = "read";
        receiptLabel = "Read by all recipients";
    } else if (
        recipientCount > 0 &&
        deliveredCount >= recipientCount
    ) {
        receiptState = "delivered";
        receiptLabel = "Delivered to all recipients";
    }

    const status = document.createElement("span");
    status.className = `message-receipt-status ${receiptState}`;
    status.textContent =
    receiptState === "sent" ? "\u2713" : "\u2713\u2713";
    status.title = receiptLabel;
    status.setAttribute("role", "img");
    status.setAttribute("aria-label", receiptLabel);

    article.appendChild(status);
}

function createMessageElement(message) {
    const isSystem = message.message_type === "system";
    const isOwn = String(message.sender_id) ===
        String(chatState.currentAdmin.id);
    const isDeleted = Boolean(message.deleted_at);

    const article = document.createElement("article");
    article.className =
        `message ${isSystem ? "system" : isOwn ? "own" : "other"}`;

    article.dataset.messageId = String(message.id);

    if (!isSystem) {
        const sender = document.createElement("div");
        sender.className = "message-sender";

        if (chatState.activeConversation?.conversation_type === "group") {
            const defaultAvatar =
                message.sender_admin_type === "super_admin"
                    ? "/assets/badges/admin-grey.svg"
                    : "/assets/badges/admin-yellow.svg";

            const senderAvatar = document.createElement("img");
            senderAvatar.className = "message-sender-avatar";
            senderAvatar.alt = "";
            senderAvatar.src =
                message.sender_profile_picture_url || defaultAvatar;

            senderAvatar.addEventListener("error", () => {
                senderAvatar.src = defaultAvatar;
            }, { once: true });

            sender.appendChild(senderAvatar);
        }

        const senderName = document.createElement("span");
        senderName.textContent = isOwn
            ? "You"
            : (message.sender_name || "Administrator");

        sender.appendChild(senderName);

        const badge = document.createElement("span");
        badge.innerHTML = getBadge(message.sender_admin_type);

        if (badge.firstElementChild) {
            sender.appendChild(badge.firstElementChild);
        }

        article.appendChild(sender);
    }

    if (isDeleted) {
        const deleted = document.createElement("p");
        deleted.className = "message-deleted";
        deleted.textContent = "This message was deleted.";
        article.appendChild(deleted);
    } else {
        if (message.body) {
            const body = document.createElement("p");
            body.className = "message-body";
            body.textContent = message.body;
            article.appendChild(body);
        }

        const attachmentList =
            renderMessageAttachments(message.attachments);

        if (attachmentList) {
            article.appendChild(attachmentList);
        }

        if (message.edited_at) {
            const edited = document.createElement("span");
            edited.className = "message-edited";
            edited.textContent = "Edited";
            article.appendChild(edited);
        }

        if (!isSystem) {
            article.appendChild(createMessageActions(message, isOwn));
            article.appendChild(createMessageReactions(message));
        }
    }

    const time = document.createElement("time");
    time.className = "message-time";
    time.textContent = formatDate(message.created_at);
    article.appendChild(time);

    if (!isDeleted) {
        updateMessageReceipt(article, message);
    }

    article.dataset.deleted = String(isDeleted);
    article.dataset.body = message.body || "";
    article.dataset.editedAt = message.edited_at || "";
    article.dataset.reactions = JSON.stringify(message.reactions || []);

    return article;
}

function createMessageActions(message, isOwn) {
    const actions = document.createElement("div");
    actions.className = "message-actions";

    if (isOwn) {
        const editButton = document.createElement("button");
        editButton.type = "button";
        editButton.className = "message-action-button";
        editButton.textContent = "Edit";
        editButton.addEventListener("click", () => {
            editChatMessage(message.id);
        });
        actions.appendChild(editButton);

        const deleteButton = document.createElement("button");
        deleteButton.type = "button";
        deleteButton.className = "message-action-button delete";
        deleteButton.textContent = "Delete";
        deleteButton.addEventListener("click", () => {
            deleteChatMessage(message.id);
        });
        actions.appendChild(deleteButton);
    }

    const hasShareableContent =
        Boolean(String(message.body || "").trim()) ||
        (Array.isArray(message.attachments) && message.attachments.length > 0);

    if (
        chatState.activeConversation?.conversation_type === "group" &&
        hasShareableContent &&
        !message.deleted_at
    ) {
        const shareButton = document.createElement("button");
        shareButton.type = "button";
        shareButton.className = "message-action-button share";
        shareButton.textContent = "Share";
        shareButton.addEventListener("click", () => {
            openShareMessageDialog(message);
        });
        actions.appendChild(shareButton);
    }

    const reactionPicker = document.createElement("div");
    reactionPicker.className = "message-reaction-picker";

    ["\u{1F44D}", "\u2764\uFE0F", "\u{1F602}", "\u{1F62E}", "\u{1F622}", "\u{1F64F}"].forEach(emoji => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "message-action-button reaction-option";
        button.textContent = emoji;
        button.setAttribute("aria-label", `React with ${emoji}`);

        button.addEventListener("click", () => {
            toggleChatReaction(message.id, emoji);
        });

        reactionPicker.appendChild(button);
    });

    actions.appendChild(reactionPicker);
    return actions;
}

function openShareMessageDialog(message) {
    const sourceConversation = chatState.activeConversation;
    const destinationGroups = chatState.conversations.filter(conversation =>
        conversation.conversation_type === "group" &&
        String(conversation.id) !== String(sourceConversation?.id)
    );

    if (!sourceConversation || !destinationGroups.length) {
        showToast("Join another group before sharing this message.", "error");
        return;
    }

    elements.shareConversationSelect.replaceChildren();
    elements.shareConversationPickerOptions.replaceChildren();
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "Choose a group";
    elements.shareConversationSelect.appendChild(placeholder);
    elements.shareConversationPickerValue.textContent = "Choose a group";
    elements.shareConversationPickerTrigger.setAttribute("aria-invalid", "false");

    destinationGroups.forEach(conversation => {
        const title = getConversationTitle(conversation);
        const option = document.createElement("option");
        option.value = String(conversation.id);
        option.textContent = title;
        elements.shareConversationSelect.appendChild(option);

        const button = document.createElement("button");
        button.type = "button";
        button.className = "admin-picker-option";
        button.setAttribute("role", "option");
        button.setAttribute("aria-selected", "false");
        button.dataset.conversationId = String(conversation.id);
        button.textContent = title;
        button.addEventListener("click", () => {
            selectShareConversation(conversation.id, title);
        });
        elements.shareConversationPickerOptions.appendChild(button);
    });
    closeShareConversationPicker();

    chatState.messageToShare = {
        message,
        sourceConversation
    };
    elements.shareMessageSource.textContent =
        `From ${getConversationTitle(sourceConversation)} - originally posted by ${message.sender_name || "Administrator"}`;
    const attachments = Array.isArray(message.attachments)
        ? message.attachments
        : [];
    elements.shareMessagePreview.textContent =
        message.body || (attachments.length ? "Attachment-only message" : "");
    elements.shareMessageAttachmentPreview.hidden = attachments.length === 0;
    elements.shareMessageAttachmentPreview.textContent = attachments.length
        ? `Attachments to include: ${attachments.map(attachment =>
            attachment.original_name || "Attachment"
        ).join(", ")}`
        : "";
    elements.shareMessageDialog.showModal();
    elements.shareConversationPickerTrigger.focus();
}

async function downloadAttachmentsForSharing(attachments) {
    if (attachments.length > MAX_CHAT_ATTACHMENT_COUNT) {
        throw new Error("This message has too many attachments to share.");
    }

    const sizes = attachments.map(attachment => Number(attachment.file_size));
    if (sizes.some(size =>
        !Number.isSafeInteger(size) ||
        size <= 0 ||
        size > MAX_CHAT_ATTACHMENT_SIZE
    )) {
        throw new Error("One or more attachments exceed the chat file size limit.");
    }

    const totalSize = sizes.reduce((total, size) => total + size, 0);
    if (totalSize > MAX_CHAT_ATTACHMENT_TOTAL_SIZE) {
        throw new Error("Attachments exceed the 50 MB total chat limit.");
    }

    const files = [];
    for (let index = 0; index < attachments.length; index += 1) {
        const attachment = attachments[index];
        const name = attachment.original_name || "Attachment";
        const attachmentUrl = attachment.attachment_url;

        if (
            typeof attachmentUrl !== "string" ||
            !/^\/api\/chat\/attachments\/[1-9]\d*$/.test(attachmentUrl)
        ) {
            throw new Error(`Could not securely retrieve "${name}". No message was shared.`);
        }

        const response = await fetch(
            new URL(attachmentUrl, API_BASE).href,
            {
                credentials: "include",
                cache: "no-store"
            }
        );
        if (!response.ok) {
            throw new Error(`Could not retrieve "${name}" for sharing. No message was shared.`);
        }

        const blob = await response.blob();
        if (blob.size !== sizes[index]) {
            throw new Error(`The attachment "${name}" could not be verified. No message was shared.`);
        }

        files.push(new File(
            [blob],
            name,
            { type: attachment.mime_type || blob.type }
        ));
    }

    return files;
}

async function submitSharedMessage(event) {
    event.preventDefault();

    const share = chatState.messageToShare;
    const destinationId = elements.shareConversationSelect.value;
    const destination = chatState.conversations.find(conversation =>
        conversation.conversation_type === "group" &&
        String(conversation.id) === destinationId
    );
    const currentMessage = share
        ? chatState.messages.find(message =>
            String(message.id) === String(share.message.id) &&
            String(message.conversation_id) ===
                String(share.sourceConversation.id)
        )
        : null;

    if (!share || !destination) {
        elements.shareConversationPickerTrigger.setAttribute("aria-invalid", "true");
        elements.shareConversationPickerTrigger.focus();
        showToast("Choose a group you belong to.", "error");
        return;
    }

    if (!currentMessage || currentMessage.deleted_at) {
        showToast("This message is no longer available to share.", "error");
        return;
    }

    const sourceTitle = getConversationTitle(share.sourceConversation)
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 100);
    const senderName = String(currentMessage.sender_name || "Administrator")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 100) || "Administrator";
    const attribution =
        `Shared from "${sourceTitle}" by ${senderName}:\n\n`;
    const originalBody = String(currentMessage.body || "");
    const isTooLong = attribution.length + originalBody.length > 5000;
    const truncationNotice = isTooLong
        ? "\n\n[Text shortened to fit the 5,000-character chat limit.]"
        : "";
    const availableBodyLength =
        5000 - attribution.length - truncationNotice.length;
    let sharedBody = originalBody.slice(0, availableBodyLength);

    if (
        sharedBody.length > 0 &&
        sharedBody.length < originalBody.length &&
        /[\uD800-\uDBFF]/.test(sharedBody.slice(-1))
    ) {
        sharedBody = sharedBody.slice(0, -1);
    }

    elements.shareMessageSubmit.disabled = true;

    try {
        const attachments = Array.isArray(currentMessage.attachments)
            ? currentMessage.attachments
            : [];
        const files = await downloadAttachmentsForSharing(attachments);
        let requestBody;

        if (files.length > 0) {
            requestBody = new FormData();
            requestBody.append(
                "body",
                `${attribution}${sharedBody}${truncationNotice}`
            );
            files.forEach(file => {
                requestBody.append("attachments", file, file.name);
            });
        } else {
            requestBody = JSON.stringify({
                body: `${attribution}${sharedBody}${truncationNotice}`
            });
        }

        await apiRequest(
            `/chat/conversations/${encodeURIComponent(destinationId)}/messages`,
            {
                method: "POST",
                body: requestBody
            }
        );

        elements.shareMessageDialog.close();
        showToast(
            files.length > 0
                ? isTooLong
                    ? "Message and attachments shared; text was shortened to fit the chat limit."
                    : "Message and attachments shared."
                : isTooLong
                    ? "Message shared; its text was shortened to fit the chat limit."
                    : "Message shared."
        );
        try {
            await loadConversations();
        } catch (error) {
            console.error("Could not refresh conversations after sharing:", error);
            showToast("Message shared, but the conversation list could not be refreshed.", "error");
        }
    } catch (error) {
        showToast(error.message, "error");
    } finally {
        elements.shareMessageSubmit.disabled = false;
    }
}

function createMessageReactions(message) {
    const container = document.createElement("div");
    container.className = "message-reactions";

    (Array.isArray(message.reactions) ? message.reactions : [])
        .forEach(reaction => {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "message-reaction-chip";
            button.textContent =
                `${reaction.emoji} ${reaction.count}`;

            if (reaction.reacted_by_me) {
                button.classList.add("reacted-by-me");
            }

            button.setAttribute(
                "aria-label",
                `${reaction.count} reactions with ${reaction.emoji}`
            );

            button.addEventListener("click", () => {
                toggleChatReaction(message.id, reaction.emoji);
            });

            container.appendChild(button);
        });

    return container;
}

function updateMessageElement(article, message) {
    const isDeleted = Boolean(message.deleted_at);
    const wasDeleted = article.dataset.deleted === "true";

    // Rebuild only when a message first becomes deleted or changes back.
    if (isDeleted !== wasDeleted) {
        const replacement = createMessageElement(message);
        article.replaceChildren(...replacement.childNodes);
        article.className = replacement.className;
        article.dataset.deleted = replacement.dataset.deleted;
        article.dataset.body = replacement.dataset.body;
        article.dataset.editedAt = replacement.dataset.editedAt;
        article.dataset.reactions = replacement.dataset.reactions;
        return;
    }

    if (isDeleted) return;

    // Update message text without replacing attachment/media elements.
    const newBody = message.body || "";
    let bodyElement = article.querySelector(".message-body");

    if (bodyElement && bodyElement.textContent !== newBody) {
        if (newBody) {
            bodyElement.textContent = newBody;
        } else {
            bodyElement.remove();
            bodyElement = null;
        }
    } else if (!bodyElement && newBody) {
        bodyElement = document.createElement("p");
        bodyElement.className = "message-body";
        bodyElement.textContent = newBody;

        const attachmentElement =
            article.querySelector(".message-attachments");

        article.insertBefore(
            bodyElement,
            attachmentElement || article.querySelector(".message-time")
        );
    }

    article.dataset.body = newBody;

    // Update the edited marker only when its timestamp changes.
    const editedAt = message.edited_at || "";
    if (article.dataset.editedAt !== editedAt) {
        let editedElement = article.querySelector(".message-edited");

        if (editedAt && !editedElement) {
            editedElement = document.createElement("span");
            editedElement.className = "message-edited";
            editedElement.textContent = "Edited";
            const timeElement = article.querySelector(".message-time");
            article.insertBefore(editedElement, timeElement);
        } else if (!editedAt && editedElement) {
            editedElement.remove();
        }

        article.dataset.editedAt = editedAt;
    }

    // Replace only reaction chips when reaction data changes.
    const reactions = Array.isArray(message.reactions)
        ? message.reactions
        : [];
    const reactionSignature = JSON.stringify(reactions);

    if (article.dataset.reactions !== reactionSignature) {
        const oldReactions = article.querySelector(".message-reactions");

        if (oldReactions) oldReactions.remove();

        if (message.message_type !== "system") {
            const newReactions = createMessageReactions(message);
            const timeElement = article.querySelector(".message-time");
            article.insertBefore(newReactions, timeElement);
        }

        article.dataset.reactions = reactionSignature;
    }

    // Receipts are updated independently, preserving all media elements.
    updateMessageReceipt(article, message);
}
function renderMessages() {
    const container = elements.messageList;

    if (!chatState.messages.length) {
        const existingMessages = container.querySelector(
            "article[data-message-id]"
        );

        if (!existingMessages) {
            const empty = document.createElement("p");
            empty.className = "empty-state";
            empty.textContent =
                "No messages yet. Start the conversation.";

            container.replaceChildren(empty);
        }

        return;
    }

    container.querySelectorAll(".empty-state").forEach(item => {
        item.remove();
    });

    const existingArticles = new Map(
        Array.from(
            container.querySelectorAll("article[data-message-id]")
        ).map(article => [
            article.dataset.messageId,
            article
        ])
    );

    chatState.messages.forEach(message => {
        const messageId = String(message.id);
        const existingArticle = existingArticles.get(messageId);

        if (existingArticle) {
            updateMessageElement(existingArticle, message);
            return;
        }

        container.appendChild(createMessageElement(message));
    });
}
async function editChatMessage(messageId) {
    const message = chatState.messages.find(
        item => String(item.id) === String(messageId)
    );

    if (!message || message.deleted_at) return;

    const updatedBody = await MSWUI.prompt("Edit your message:", {
        title: "Edit Message",
        defaultValue: message.body || "",
        confirmText: "Save Changes",
        inputLabel: "Message text",
        rows: 5,
        maxLength: 10000
    });

    if (updatedBody === null) return;

    const body = updatedBody.trim();

    if (!body) {
        showToast("A message cannot be empty.", "error");
        return;
    }

    if (body.length > 10000) {
        showToast("Message is too long.", "error");
        return;
    }

    try {
        await apiRequest(`/chat/messages/${messageId}`, {
            method: "PATCH",
            body: JSON.stringify({ body })
        });

        await loadMessages(String(chatState.activeConversation.id), {
            silent: true
        });

        showToast("Message updated.");
    } catch (error) {
        showToast(error.message || "Could not edit message.", "error");
    }
}

async function deleteChatMessage(messageId) {
    const message = chatState.messages.find(
        item => String(item.id) === String(messageId)
    );

    if (!message || message.deleted_at) return;

    if (!(await MSWUI.confirm("Delete this message? This cannot be undone.", {
        title: "Delete Message",
        confirmText: "Delete",
        danger: true
    }))) {
        return;
    }

    try {
        await apiRequest(`/chat/messages/${messageId}`, {
            method: "DELETE"
        });

        await loadMessages(String(chatState.activeConversation.id), {
            silent: true
        });

        showToast("Message deleted.");
    } catch (error) {
        showToast(error.message || "Could not delete message.", "error");
    }
}

async function toggleChatReaction(messageId, emoji) {
    const message = chatState.messages.find(
        item => String(item.id) === String(messageId)
    );

    if (!message || message.deleted_at) return;

    const existingReaction = (message.reactions || []).find(
        reaction =>
            reaction.emoji === emoji && reaction.reacted_by_me
    );

    try {
        await apiRequest(`/chat/messages/${messageId}/reactions`, {
            method: existingReaction ? "DELETE" : "POST",
            body: JSON.stringify({ emoji })
        });

        await loadMessages(String(chatState.activeConversation.id), {
            silent: true
        });
    } catch (error) {
        showToast(error.message || "Could not update reaction.", "error");
    }
}
async function createGroup(event) {
    event.preventDefault();

    const title = elements.groupTitle.value.trim();
    const description = elements.groupDescription.value.trim();

if (description.length > 500) {
    showToast("Group description must not exceed 500 characters.", "error");
    return;
}

    if (!title || title.length > 120) {
        showToast("Enter a group name of no more than 120 characters.", "error");
        return;
    }

    elements.createGroupSubmit.disabled = true;

    try {
        const result = await apiRequest("/chat/conversations/group", {
            method: "POST",
            body: JSON.stringify({ title, description })
        });

        elements.groupDialog.close();
        elements.groupForm.reset();

        await loadConversations();

        if (result.conversation) {
            const created = chatState.conversations.find(
                item => String(item.id) === String(result.conversation.id)
            ) || result.conversation;

            await openConversation(created);
        }

        showToast("Group created successfully.");
    } catch (error) {
        showToast(error.message, "error");
    } finally {
        elements.createGroupSubmit.disabled = false;
    }
}

async function openPrivateConversation(event) {
    event.preventDefault();

    const userId = elements.administratorSelect.value;

    if (!userId) {
        showToast("Choose an administrator first.", "error");
        return;
    }

    elements.openPrivateSubmit.disabled = true;

    try {
        const result = await apiRequest("/chat/conversations/private", {
            method: "POST",
            body: JSON.stringify({ userId })
        });

        elements.privateDialog.close();
        elements.privateForm.reset();

        await loadConversations();

        if (result.conversation) {
            const conversation = chatState.conversations.find(
                item => String(item.id) === String(result.conversation.id)
            ) || result.conversation;

            await openConversation(conversation);
        }

        showToast("Private conversation opened.");
    } catch (error) {
        showToast(error.message, "error");
    } finally {
        elements.openPrivateSubmit.disabled = false;
    }
}

function formatAttachmentSize(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function renderSelectedAttachments() {
    const container = elements.selectedAttachments;
    container.replaceChildren();

    chatState.selectedAttachments.forEach((file, index) => {
        const item = document.createElement("div");
        item.className = "selected-attachment";

        const details = document.createElement("span");
        details.className = "selected-attachment-details";
        details.textContent = `${file.name} (${formatAttachmentSize(file.size)})`;

        const removeButton = document.createElement("button");
        removeButton.type = "button";
        removeButton.className = "remove-attachment-button";
        removeButton.textContent = "Remove";
        removeButton.setAttribute("aria-label", `Remove ${file.name}`);

        removeButton.addEventListener("click", () => {
            chatState.selectedAttachments.splice(index, 1);
            renderSelectedAttachments();
        });

        item.append(details, removeButton);
        container.appendChild(item);
    });
}

function handleAttachmentSelection() {
    const selectedFiles = Array.from(elements.attachmentInput.files || []);
    addSelectedAttachmentFiles(selectedFiles);

    elements.attachmentInput.value = "";
    elements.attachmentInput.accept =
        ".jpg,.jpeg,.png,.webp,.gif,.mp4,.webm,.mp3,.wav,.ogg,.pdf,.docx,.xlsx,.pptx,.txt,.csv";
    elements.attachmentInput.multiple = true;
    elements.attachmentInput.removeAttribute("capture");
}

function addSelectedAttachmentFiles(files) {
    const currentFiles = chatState.selectedAttachments;

    for (const file of files) {
        if (currentFiles.length >= MAX_CHAT_ATTACHMENT_COUNT) {
            showToast("You can attach up to five files per message.", "error");
            break;
        }

        if (file.size === 0 || file.size > MAX_CHAT_ATTACHMENT_SIZE) {
            showToast(`${file.name} is empty or exceeds the 25 MB file limit.`, "error");
            continue;
        }

        const currentTotal = currentFiles.reduce(
            (total, item) => total + item.size,
            0
        );

        if (currentTotal + file.size > MAX_CHAT_ATTACHMENT_TOTAL_SIZE) {
            showToast("Attachments cannot exceed 50 MB in total.", "error");
            continue;
        }

        currentFiles.push(file);
    }

    renderSelectedAttachments();
}

function openAttachmentPicker(source) {
    const input = elements.attachmentInput;
    input.value = "";
    input.removeAttribute("capture");
    input.multiple = false;

    if (source === "gallery") {
        input.accept =
            ".jpg,.jpeg,.png,.webp,.gif,.mp4,.webm,.mp3,.wav,.ogg,.pdf,.docx,.xlsx,.pptx,.txt,.csv";
        input.multiple = true;
    } else if (source === "photo") {
        input.accept = "image/jpeg,image/png,image/webp,image/gif";
        input.setAttribute("capture", "environment");
    } else if (source === "video") {
        input.accept = "video/mp4,video/webm";
        input.setAttribute("capture", "environment");
    } else {
        throw new Error("Unsupported attachment source.");
    }

    input.click();
}

function getCameraErrorMessage(error) {
    if (error?.name === "NotAllowedError" || error?.name === "PermissionDeniedError") {
        return "Camera access was denied. Allow camera access in your browser settings and try again.";
    }
    if (error?.name === "NotFoundError" || error?.name === "DevicesNotFoundError") {
        return "No camera was found on this device.";
    }
    if (error?.name === "NotReadableError" || error?.name === "TrackStartError") {
        return "The camera is already in use by another app.";
    }
    if (
        error?.name === "SecurityError" ||
        error?.name === "TypeError" ||
        !window.isSecureContext
    ) {
        return "Camera capture requires a secure HTTPS connection (localhost is also supported).";
    }
    return "Could not start the camera. Check your camera permissions and try again.";
}

function fallBackToDeviceCapture(mode, message) {
    elements.cameraCaptureDialog.close();
    showToast(message, "error");
    openAttachmentPicker(mode);
}

async function openCameraCapture(mode) {
    if (!["photo", "video"].includes(mode)) {
        throw new Error("Unsupported camera capture mode.");
    }

    elements.attachmentSourceDialog.close();

    if (
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== "function"
    ) {
        showToast(
            !window.isSecureContext
                ? "Live camera capture requires HTTPS. Opening the device camera picker instead."
                : "Live camera capture is unavailable in this browser. Opening the device camera picker instead.",
            "error"
        );
        openAttachmentPicker(mode);
        return;
    }

    const requestId = ++cameraCaptureRequestId;
    elements.cameraCaptureStatus.textContent = "Starting your camera...";
    elements.takeCameraPhotoButton.hidden = mode !== "photo";
    elements.startVideoRecordingButton.hidden = mode !== "video";
    elements.startVideoRecordingButton.disabled = false;
    elements.stopVideoRecordingButton.hidden = true;
    elements.stopVideoRecordingButton.disabled = false;
    elements.cameraCaptureDialog.showModal();

    try {
        const stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: {
                facingMode: { ideal: "environment" },
                width: { ideal: 1280, max: 1280 },
                height: { ideal: 720, max: 720 },
                frameRate: { ideal: 24, max: 30 }
            }
        });

        if (
            requestId !== cameraCaptureRequestId ||
            !elements.cameraCaptureDialog.open
        ) {
            stream.getTracks().forEach(track => track.stop());
            return;
        }

        cameraStream = stream;
        elements.cameraPreview.srcObject = stream;
        await elements.cameraPreview.play();
        elements.cameraCaptureStatus.textContent = mode === "photo"
            ? "Frame your photo, then choose Take photo."
            : "Frame your video, then choose Start recording.";
    } catch (error) {
        if (requestId === cameraCaptureRequestId) {
            elements.cameraCaptureDialog.close();
            showToast(getCameraErrorMessage(error), "error");
        }
    }
}

function captureCameraPhoto() {
    const video = elements.cameraPreview;
    const canvas = elements.cameraPhotoCanvas;

    if (!cameraStream || !video.videoWidth || !video.videoHeight) {
        showToast("The camera is not ready yet. Please wait and try again.", "error");
        return;
    }

    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext("2d");

    if (!context) {
        showToast("Could not capture the photo. Please try again.", "error");
        return;
    }

    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(blob => {
        if (!elements.cameraCaptureDialog.open || !cameraStream) return;

        if (!blob) {
            showToast("Could not create the photo. Please try again.", "error");
            return;
        }

        const photo = new File(
            [blob],
            `msw-chat-photo-${Date.now()}.jpg`,
            { type: "image/jpeg" }
        );
        addSelectedAttachmentFiles([photo]);
        elements.cameraCaptureDialog.close();
    }, "image/jpeg", 0.9);
}

function startVideoRecording() {
    if (!cameraStream) {
        showToast("The camera is not ready yet. Please wait and try again.", "error");
        return;
    }

    if (typeof MediaRecorder === "undefined") {
        fallBackToDeviceCapture(
            "video",
            "In-app video recording is unavailable. Opening your device's video camera instead."
        );
        return;
    }

    const preferredTypes = [
        "video/webm;codecs=vp8,opus",
        "video/webm",
        "video/mp4"
    ];
    const supportedType = preferredTypes.find(type =>
        typeof MediaRecorder.isTypeSupported !== "function" ||
        MediaRecorder.isTypeSupported(type)
    );

    if (!supportedType) {
        fallBackToDeviceCapture(
            "video",
            "This browser cannot record the supported video format. Opening your device's video camera instead."
        );
        return;
    }

    try {
        cameraRecorder = new MediaRecorder(
            cameraStream,
            { mimeType: supportedType }
        );
    } catch (error) {
        console.error("Could not create camera video recorder:", error);
        fallBackToDeviceCapture(
            "video",
            "Could not start in-app recording. Opening your device's video camera instead."
        );
        return;
    }

    cameraRecordingChunks = [];
    cameraRecordingSize = 0;
    cameraRecordingLimitReached = false;

    const recorder = cameraRecorder;
    const handleDataAvailable = event => {
        if (!event.data || event.data.size === 0) return;

        cameraRecordingChunks.push(event.data);
        cameraRecordingSize += event.data.size;

        if (
            cameraRecordingSize >= MAX_CAPTURED_VIDEO_SIZE &&
            recorder.state === "recording"
        ) {
            cameraRecordingLimitReached = true;
            recorder.stop();
        }
    };

    const handleRecorderStop = () => {
        const recordedType = recorder.mimeType || supportedType;
        const isMp4 = recordedType.toLowerCase().includes("mp4");
        const canonicalType = isMp4 ? "video/mp4" : "video/webm";
        const extension = isMp4 ? "mp4" : "webm";
        const video = new File(
            [new Blob(cameraRecordingChunks, { type: canonicalType })],
            `msw-chat-video-${Date.now()}.${extension}`,
            { type: canonicalType }
        );

        if (cameraRecordingLimitReached) {
            showToast(
                "Recording stopped near the 25 MB file limit. The video was added if it fits the attachment limit.",
                "error"
            );
        }

        addSelectedAttachmentFiles([video]);
        elements.cameraCaptureDialog.close();
    };

    const handleRecorderError = error => {
        console.error("Camera video recording failed:", error);
        elements.cameraCaptureDialog.close();
        showToast("Video recording failed. Please try again.", "error");
    };

    cameraRecorderHandlers = {
        dataavailable: handleDataAvailable,
        stop: handleRecorderStop,
        error: handleRecorderError
    };
    recorder.addEventListener("dataavailable", handleDataAvailable);
    recorder.addEventListener("stop", handleRecorderStop);
    recorder.addEventListener("error", handleRecorderError);

    recorder.start(250);
    elements.cameraCaptureStatus.textContent =
        "Recording video... select Stop and attach video when finished.";
    elements.startVideoRecordingButton.hidden = true;
    elements.stopVideoRecordingButton.disabled = false;
    elements.stopVideoRecordingButton.hidden = false;
}

function stopCameraCapture() {
    cameraCaptureRequestId += 1;

    if (cameraRecorder && cameraRecorderHandlers) {
        cameraRecorder.removeEventListener(
            "dataavailable",
            cameraRecorderHandlers.dataavailable
        );
        cameraRecorder.removeEventListener(
            "stop",
            cameraRecorderHandlers.stop
        );
        cameraRecorder.removeEventListener(
            "error",
            cameraRecorderHandlers.error
        );
    }

    if (cameraRecorder && cameraRecorder.state !== "inactive") {
        try {
            cameraRecorder.stop();
        } catch (error) {
            console.error("Could not stop camera recording:", error);
        }
    }

    cameraRecorder = null;
    cameraRecorderHandlers = null;
    cameraRecordingChunks = [];
    cameraRecordingSize = 0;
    cameraRecordingLimitReached = false;

    if (cameraStream) {
        cameraStream.getTracks().forEach(track => track.stop());
    }
    cameraStream = null;
    elements.cameraPreview.srcObject = null;
    elements.startVideoRecordingButton.hidden = true;
    elements.stopVideoRecordingButton.hidden = true;
    elements.stopVideoRecordingButton.disabled = false;
    elements.takeCameraPhotoButton.hidden = true;
}

async function sendMessage(event) {
    event.preventDefault();

    if (chatState.sendingMessage) return;

    const conversation = chatState.activeConversation;
    const body = elements.messageInput.value.trim();
    const attachments = chatState.selectedAttachments;

    if (!conversation || (!body && attachments.length === 0)) return;

    if (body.length > 5000) {
        showToast("Messages cannot exceed 5000 characters.", "error");
        return;
    }

    chatState.sendingMessage = true;
    elements.sendButton.disabled = true;
    elements.attachButton.disabled = true;

    try {
        let requestBody;

        if (attachments.length > 0) {
            requestBody = new FormData();

            if (body) {
                requestBody.append("body", body);
            }

            attachments.forEach(file => {
                requestBody.append("attachments", file, file.name);
            });
        } else {
            requestBody = JSON.stringify({ body });
        }

        await apiRequest(
            `/chat/conversations/${encodeURIComponent(conversation.id)}/messages`,
            {
                method: "POST",
                body: requestBody
            }
        );

        elements.messageInput.value = "";
        chatState.selectedAttachments = [];
        renderSelectedAttachments();

        await loadMessages(conversation.id, { forceBottom: true });
        await loadConversations();

        showToast("Message sent.");
    } catch (error) {
        showToast(error.message, "error");
    } finally {
        chatState.sendingMessage = false;
        elements.sendButton.disabled = false;
        elements.attachButton.disabled = false;
        elements.messageInput.focus();
    }
}

async function refreshChat(options = {}) {
    if (
        chatRefreshInProgress ||
        document.visibilityState !== "visible"
    ) {
        return;
    }

    chatRefreshInProgress = true;

    try {
        await loadConversations();

        if (chatState.activeConversation) {
            await loadMessages(chatState.activeConversation.id);
        }

        if (!options.silent) {
            showToast("Conversations refreshed.");
        }
    } catch (error) {
        if (!options.silent) {
            showToast(error.message, "error");
        } else {
            console.error("MSW Chat background refresh failed:", error);
        }
    } finally {
        chatRefreshInProgress = false;
    }
}

function startChatPolling() {
    if (chatPollingTimer !== null) return;

    chatPollingTimer = window.setInterval(() => {
        if (document.visibilityState === "visible") {
            refreshChat({ silent: true });
        }
    }, 5000);
}

async function logout() {
    if (!(await MSWUI.confirm("Are you sure you want to sign out?", {
        title: "Confirm Sign Out",
        confirmText: "Sign Out"
    }))) {
        return;
    }

    elements.logoutButton.disabled = true;

    try {
        await apiRequest("/auth/logout", {
            method: "POST"
        });
    } catch (error) {
        console.error("MSW Chat logout failed:", error);
    }

    window.location.href = "/admin/";
}

function closeConversationView() {
    elements.chatLayout.classList.remove("mobile-conversation-open");
}

window.addEventListener("storage", event => {
    if (event.key === "adminTheme") {
        document.documentElement.setAttribute(
            "data-theme",
            event.newValue === "dark" ? "dark" : "light"
        );
    }
});
function bindEvents() {
    elements.backToConversationsButton.addEventListener("click", closeConversationView);
        elements.openGroupSettingsButton.addEventListener(
        "click",
        openGroupSettingsPage
    );

    elements.backToGroupChatButton.addEventListener(
        "click",
        closeGroupSettingsPage
    );
    elements.profilePictureInput.addEventListener(
        "change",
        previewSelectedProfilePicture
    );

    elements.uploadProfilePictureButton.addEventListener(
        "click",
        uploadProfilePicture
    );

    elements.removeProfilePictureButton.addEventListener(
        "click",
        removeProfilePicture
    );
    elements.newGroupButton.addEventListener("click", () => {
        elements.groupDialog.showModal();
        elements.groupTitle.focus();
    });
    elements.groupSettingsForm.addEventListener(
        "submit",
     saveGroupSettings
    );
    elements.removeGroupPictureButton.addEventListener(
    "click",
    removeGroupPicture
    );
    elements.deleteGroupButton.addEventListener(
    "click",
    deleteGroupPermanently
    );

    elements.groupPictureInput.addEventListener(
        "change",
        uploadGroupPicture
    );
   elements.newPrivateButton.addEventListener("click", async () => {
    resetAdministratorPicker();
    elements.privateDialog.showModal();



    try {
        await loadAdministrators();
    } catch (error) {
        showToast(error.message, "error");
    }
});

elements.administratorPickerTrigger.addEventListener("click", () => {
    const isExpanded =
        elements.administratorPickerTrigger.getAttribute("aria-expanded") === "true";

    if (isExpanded) {
        closeAdministratorPicker();
    } else {
        openAdministratorPicker();
    }
});

document.addEventListener("click", event => {
    if (!elements.administratorPicker.contains(event.target)) {
        closeAdministratorPicker();
    }
    if (!elements.shareConversationPicker.contains(event.target)) {
        closeShareConversationPicker();
    }
});

elements.administratorPickerTrigger.addEventListener("keydown", event => {
    if (event.key === "Escape") {
        closeAdministratorPicker();
    }

    if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openAdministratorPicker();
    }
});
    elements.groupForm.addEventListener("submit", createGroup);
    elements.privateForm.addEventListener("submit", openPrivateConversation);
    elements.shareMessageForm.addEventListener("submit", submitSharedMessage);
    elements.shareMessageDialog.addEventListener("close", () => {
        chatState.messageToShare = null;
        elements.shareMessageForm.reset();
        elements.shareConversationPickerValue.textContent = "Choose a group";
        elements.shareConversationPickerTrigger.setAttribute("aria-invalid", "false");
        closeShareConversationPicker();
        elements.shareMessagePreview.textContent = "";
        elements.shareMessageAttachmentPreview.textContent = "";
        elements.shareMessageAttachmentPreview.hidden = true;
        elements.shareMessageSource.textContent = "";
    });
    elements.shareConversationPickerTrigger.addEventListener("click", () => {
        if (
            elements.shareConversationPickerTrigger.getAttribute("aria-expanded") ===
            "true"
        ) {
            closeShareConversationPicker();
        } else {
            openShareConversationPicker();
        }
    });
    elements.shareConversationPickerTrigger.addEventListener("keydown", event => {
        if (event.key === "Escape") {
            closeShareConversationPicker();
        } else if (
            event.key === "ArrowDown" ||
            event.key === "Enter" ||
            event.key === " "
        ) {
            event.preventDefault();
            openShareConversationPicker();
            elements.shareConversationPickerOptions
                .querySelector('[role="option"]')
                ?.focus();
        }
    });
    elements.shareConversationPickerOptions.addEventListener("keydown", event => {
        if (event.key === "Escape") {
            event.preventDefault();
            closeShareConversationPicker();
            elements.shareConversationPickerTrigger.focus();
        }
    });
    elements.attachButton.addEventListener("click", () => {
        elements.attachmentSourceDialog.showModal();
    });
    elements.attachmentGalleryButton.addEventListener("click", () => {
        elements.attachmentSourceDialog.close();
        openAttachmentPicker("gallery");
    });
    elements.attachmentCameraPhotoButton.addEventListener("click", () => {
        elements.attachmentSourceDialog.close();
        openCameraCapture("photo");
    });
    elements.attachmentCameraVideoButton.addEventListener("click", () => {
        elements.attachmentSourceDialog.close();
        openCameraCapture("video");
    });
    elements.cameraCaptureDialog.addEventListener("close", stopCameraCapture);
    elements.takeCameraPhotoButton.addEventListener(
        "click",
        captureCameraPhoto
    );
    elements.startVideoRecordingButton.addEventListener(
        "click",
        startVideoRecording
    );
    elements.stopVideoRecordingButton.addEventListener("click", () => {
        if (cameraRecorder?.state === "recording") {
            cameraRecorder.stop();
            elements.cameraCaptureStatus.textContent =
                "Finishing your video...";
            elements.stopVideoRecordingButton.disabled = true;
        }
    });

    elements.attachmentInput.addEventListener(
        "change",
        handleAttachmentSelection
    );

    elements.messageForm.addEventListener("submit", sendMessage);
    elements.messageList.addEventListener(
        "scroll",
        handleMessageListScroll,
        { passive: true }
    );
    elements.newMessagesButton.addEventListener(
        "click",
        jumpToLatestMessages
    );
    elements.refreshButton.addEventListener("click", refreshChat);
    elements.logoutButton.addEventListener("click", logout);

    document.querySelectorAll("[data-close-dialog]").forEach(button => {
        button.addEventListener("click", () => {
            const dialog = document.getElementById(button.dataset.closeDialog);

            if (dialog) dialog.close();
        });
    });

    elements.messageInput.addEventListener("keydown", event => {
        if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            elements.messageForm.requestSubmit();
        }
    });
}

async function initializeChat() {
    bindEvents();

    try {
        await verifySession();
        await Promise.all([
            loadConversations(),
            loadAdministrators()
        ]);

        document.addEventListener("visibilitychange", () => {
            if (document.visibilityState === "visible") {
                refreshChat({ silent: true });
                refreshPresence();
            }
        });

        await refreshPresence();
        startChatPolling();
        startPresenceMonitoring();
    } catch (error) {
        console.error("MSW Chat initialization failed:", error);

        if (!elements.errorScreen.hidden) return;

        showError(error.message || "Unable to initialize MSW Chat.");
    }
}

document.addEventListener("DOMContentLoaded", initializeChat);
