-- MSW Portfolio database schema (idempotent: safe to run repeatedly).
-- Run with:  npm run db:setup

CREATE TABLE IF NOT EXISTS users (
    id            BIGSERIAL PRIMARY KEY,
    full_name     VARCHAR(100)  NOT NULL,
    email         VARCHAR(255)  NOT NULL UNIQUE,
    password_hash VARCHAR(255)  NOT NULL,
    role          VARCHAR(20)   NOT NULL DEFAULT 'user'
                  CHECK (role IN ('user', 'admin')),
    status        VARCHAR(20)   NOT NULL DEFAULT 'active'
                  CHECK (status IN ('active', 'inactive', 'suspended')),
    created_at    TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS services (
    id          BIGSERIAL PRIMARY KEY,
    title       VARCHAR(150) NOT NULL,
    description TEXT         NOT NULL,
    icon        VARCHAR(100),
    status      VARCHAR(20)  NOT NULL DEFAULT 'active'
                CHECK (status IN ('active', 'inactive')),
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS contact_messages (
    id         BIGSERIAL PRIMARY KEY,
    full_name  VARCHAR(100) NOT NULL,
    email      VARCHAR(255) NOT NULL,
    subject    VARCHAR(100) NOT NULL,
    message    TEXT         NOT NULL,
    status     VARCHAR(20)  NOT NULL DEFAULT 'unread'
               CHECK (status IN ('unread', 'read', 'replied', 'archived')),
    created_at TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_contact_messages_status_created
    ON contact_messages (status, created_at DESC);

CREATE TABLE IF NOT EXISTS message_replies (
    id              BIGSERIAL PRIMARY KEY,
    message_id      BIGINT NOT NULL REFERENCES contact_messages(id) ON DELETE CASCADE,
    recipient_email VARCHAR(255) NOT NULL,
    subject         VARCHAR(255) NOT NULL,
    reply_body      TEXT         NOT NULL,
    delivery_status VARCHAR(30)  NOT NULL DEFAULT 'pending',
    resend_email_id VARCHAR(100),
    error_message   TEXT,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    sent_at         TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_message_replies_message ON message_replies (message_id);
CREATE INDEX IF NOT EXISTS idx_message_replies_resend  ON message_replies (resend_email_id);

CREATE TABLE IF NOT EXISTS resend_webhook_events (
    id              BIGSERIAL PRIMARY KEY,
    event_id        VARCHAR(255) NOT NULL UNIQUE,
    event_type      VARCHAR(100) NOT NULL,
    resend_email_id VARCHAR(100),
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS testimonials (
    id              BIGSERIAL PRIMARY KEY,
    user_id         BIGINT REFERENCES users(id) ON DELETE SET NULL,
    client_name     VARCHAR(100) NOT NULL,
    client_position VARCHAR(150),
    testimonial     TEXT         NOT NULL,
    client_image    VARCHAR(500),
    status          VARCHAR(20)  NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'approved', 'rejected')),
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- Payments table (full definition; older databases get the extra columns below)
CREATE TABLE IF NOT EXISTS coffee_payments (
    id                         BIGSERIAL PRIMARY KEY,
    reference                  VARCHAR(100) NOT NULL UNIQUE,
    daraja_idempotency_key     UUID,
    customer_email             VARCHAR(255) NOT NULL,
    customer_phone             VARCHAR(20)  NOT NULL,
    amount_kes                 INTEGER      NOT NULL CHECK (amount_kes > 0),
    currency                   VARCHAR(3)   NOT NULL DEFAULT 'KES',
    status                     VARCHAR(20)  NOT NULL DEFAULT 'pending'
                               CHECK (status IN ('pending','success','failed','abandoned')),
    paystack_status            VARCHAR(50),
    gateway_response           TEXT,
    payment_provider           VARCHAR(20)  NOT NULL DEFAULT 'paystack',
    merchant_request_id        VARCHAR(100),
    checkout_request_id        VARCHAR(100),
    mpesa_receipt_number       VARCHAR(30),
    result_code                VARCHAR(20),
    result_description         TEXT,
    receipt_email_status       VARCHAR(20)  NOT NULL DEFAULT 'pending',
    receipt_email_id           VARCHAR(100),
    receipt_email_sent_at      TIMESTAMPTZ,
    receipt_email_attempted_at TIMESTAMPTZ,
    receipt_email_error        TEXT,
    created_at                 TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at                 TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    paid_at                    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_coffee_payments_created_at ON coffee_payments (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_coffee_payments_status     ON coffee_payments (status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_coffee_payments_checkout
    ON coffee_payments (checkout_request_id) WHERE checkout_request_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_coffee_payments_daraja_idempotency
    ON coffee_payments (daraja_idempotency_key);

-- Password reset links (only a SHA-256 hash of each token is stored)
CREATE TABLE IF NOT EXISTS password_reset_tokens (
    id         BIGSERIAL PRIMARY KEY,
    user_id    BIGINT      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash CHAR(64)    NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at    TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_password_reset_user ON password_reset_tokens (user_id);

-- Email verification
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS email_verification_tokens (
    id         BIGSERIAL PRIMARY KEY,
    user_id    BIGINT      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash CHAR(64)    NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at    TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_email_verification_user ON email_verification_tokens (user_id);

-- Login sessions (same definition connect-pg-simple uses)
CREATE TABLE IF NOT EXISTS user_sessions (
    sid    VARCHAR NOT NULL PRIMARY KEY,
    sess   JSON    NOT NULL,
    expire TIMESTAMP(6) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_user_sessions_expire ON user_sessions (expire);
-- Add optional service pricing (existing services remain unchanged)
ALTER TABLE services
ADD COLUMN IF NOT EXISTS price NUMERIC(12,2);
-- =========================================
-- ADMINISTRATOR MANAGEMENT
-- =========================================

-- Each administrator receives a separate administrative classification.
CREATE TABLE IF NOT EXISTS admin_accounts (
    user_id      BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    admin_type   VARCHAR(20) NOT NULL
                 CHECK (admin_type IN ('super_admin', 'delegated')),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Only one Super Admin designation is permitted.
CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_accounts_single_super_admin
    ON admin_accounts (admin_type)
    WHERE admin_type = 'super_admin';

-- Multiple independently assigned permissions per administrator.
CREATE TABLE IF NOT EXISTS admin_permissions (
    id             BIGSERIAL PRIMARY KEY,
    user_id        BIGINT NOT NULL
                   REFERENCES admin_accounts(user_id) ON DELETE CASCADE,
    permission_key VARCHAR(50) NOT NULL
                   CONSTRAINT admin_permissions_permission_key_check
                   CHECK (permission_key IN (
                       'manage_messages',
                       'manage_users',
                       'manage_testimonials',
                       'manage_contributions',
                       'manage_services',
                       'manage_updates',
                       'view_analytics'
                   )),
    granted_by     BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, permission_key)
);

CREATE INDEX IF NOT EXISTS idx_admin_permissions_user
    ON admin_permissions (user_id);

ALTER TABLE admin_permissions
    DROP CONSTRAINT IF EXISTS admin_permissions_permission_key_check;

ALTER TABLE admin_permissions
    ADD CONSTRAINT admin_permissions_permission_key_check
    CHECK (permission_key IN (
        'manage_messages',
        'manage_users',
        'manage_testimonials',
        'manage_contributions',
        'manage_services',
        'manage_updates',
        'view_analytics'
    ));

-- Audit trail for administrator activity.
CREATE TABLE IF NOT EXISTS admin_audit_logs (
    id             BIGSERIAL PRIMARY KEY,
    actor_id       BIGINT REFERENCES users(id) ON DELETE SET NULL,
    target_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
    action         VARCHAR(100) NOT NULL,
    details        JSONB NOT NULL DEFAULT '{}'::jsonb,
    ip_address     VARCHAR(45),
    user_agent     TEXT,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_admin_audit_actor
    ON admin_audit_logs (actor_id);

CREATE INDEX IF NOT EXISTS idx_admin_audit_created
    ON admin_audit_logs (created_at DESC);

-- Designate the existing administrator account (ID 1) as Super Admin.
-- ON CONFLICT DO NOTHING preserves existing designations on repeated setup.
INSERT INTO admin_accounts (user_id, admin_type)
SELECT id, 'super_admin'
FROM users
WHERE id = 1
  AND role = 'admin'
ON CONFLICT (user_id) DO NOTHING;
-- Protect the primary Super Admin account at database level.

-- Protect the primary Super Admin account at database level.

CREATE OR REPLACE FUNCTION protect_super_admin_account()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF OLD.id = 1 THEN
            RAISE EXCEPTION
                'The Super Admin account cannot be deleted.';
        END IF;

        RETURN OLD;
    END IF;

    IF OLD.id = 1 AND NEW.role <> 'admin' THEN
        RAISE EXCEPTION
            'The Super Admin account cannot be demoted.';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_protect_super_admin_account ON users;

CREATE TRIGGER trg_protect_super_admin_account
BEFORE UPDATE OR DELETE ON users
FOR EACH ROW
EXECUTE FUNCTION protect_super_admin_account();

-- Protect the Super Admin classification at database level.

CREATE OR REPLACE FUNCTION protect_super_admin_classification()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF OLD.user_id = 1 THEN
            RAISE EXCEPTION
                'The Super Admin classification cannot be deleted.';
        END IF;

        RETURN OLD;
    END IF;

    IF OLD.user_id = 1 AND NEW.admin_type <> 'super_admin' THEN
        RAISE EXCEPTION
            'The Super Admin classification cannot be changed.';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_protect_super_admin_classification
ON admin_accounts;

CREATE TRIGGER trg_protect_super_admin_classification
BEFORE UPDATE OR DELETE ON admin_accounts
FOR EACH ROW
EXECUTE FUNCTION protect_super_admin_classification();


-- =========================================
-- MSW CHAT: CONVERSATIONS
-- =========================================

CREATE TABLE IF NOT EXISTS chat_conversations (
    id BIGSERIAL PRIMARY KEY,
    conversation_type VARCHAR(20) NOT NULL
        CHECK (conversation_type IN ('group', 'private')),
    title VARCHAR(120),
    private_pair_key VARCHAR(100) UNIQUE,
    created_by BIGINT NOT NULL REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CHECK (
        (conversation_type = 'group' AND private_pair_key IS NULL)
        OR
        (conversation_type = 'private' AND private_pair_key IS NOT NULL)
    )
);

-- =========================================
-- MSW CHAT: MEMBERS
-- =========================================

CREATE TABLE IF NOT EXISTS chat_conversation_members (
    id BIGSERIAL PRIMARY KEY,
    conversation_id BIGINT NOT NULL
        REFERENCES chat_conversations(id),
    user_id BIGINT NOT NULL REFERENCES users(id),
    added_by BIGINT REFERENCES users(id),
    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    left_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    UNIQUE (conversation_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_chat_members_user
ON chat_conversation_members(user_id);

CREATE INDEX IF NOT EXISTS idx_chat_members_conversation
ON chat_conversation_members(conversation_id);

-- =========================================
-- MSW CHAT: MESSAGES
-- =========================================

CREATE TABLE IF NOT EXISTS chat_messages (
    id BIGSERIAL PRIMARY KEY,
    conversation_id BIGINT NOT NULL
        REFERENCES chat_conversations(id),
    sender_id BIGINT REFERENCES users(id),
    message_type VARCHAR(20) NOT NULL DEFAULT 'text'
        CHECK (message_type IN ('text', 'system', 'attachment')),
    body TEXT,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    edited_at TIMESTAMPTZ,
    deleted_at TIMESTAMPTZ,

    CHECK (
        (message_type = 'system' AND sender_id IS NULL)
        OR
        (message_type <> 'system' AND sender_id IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_conversation
ON chat_messages(conversation_id, created_at DESC, id DESC);

-- =========================================
-- MSW CHAT: ATTACHMENTS
-- =========================================

CREATE TABLE IF NOT EXISTS chat_attachments (
    id BIGSERIAL PRIMARY KEY,
    message_id BIGINT NOT NULL
        REFERENCES chat_messages(id),
    uploaded_by BIGINT NOT NULL REFERENCES users(id),
    original_name VARCHAR(255) NOT NULL,
    stored_name VARCHAR(255) NOT NULL UNIQUE,
    mime_type VARCHAR(150) NOT NULL,
    file_size BIGINT NOT NULL CHECK (file_size > 0),
    storage_key VARCHAR(255) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_attachments_message
ON chat_attachments(message_id);

-- =========================================
-- MSW CHAT: ADMIN PROFILES
-- =========================================

CREATE TABLE IF NOT EXISTS admin_chat_profiles (
    user_id BIGINT PRIMARY KEY REFERENCES users(id),
    avatar_stored_name VARCHAR(255),
    avatar_mime_type VARCHAR(100),
    avatar_updated_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- =========================================
-- MSW CHAT: ADDITIONAL SECURITY INDEXES
-- =========================================

CREATE INDEX IF NOT EXISTS idx_chat_members_active
ON chat_conversation_members(conversation_id, user_id)
WHERE left_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_chat_messages_sender
ON chat_messages(sender_id, created_at DESC)
WHERE sender_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_chat_conversations_updated
ON chat_conversations(updated_at DESC);
-- Optional private profile-picture reference for MSW Chat.
ALTER TABLE users
ADD COLUMN IF NOT EXISTS profile_picture_path VARCHAR(255);


-- =========================================
-- MSW CHAT: INDIVIDUAL MESSAGE RECEIPTS
-- =========================================

CREATE TABLE IF NOT EXISTS chat_message_receipts (
    id BIGSERIAL PRIMARY KEY,
    message_id BIGINT NOT NULL
        REFERENCES chat_messages(id) ON DELETE CASCADE,
    recipient_id BIGINT NOT NULL
        REFERENCES users(id),
    delivered_at TIMESTAMPTZ,
    read_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    UNIQUE (message_id, recipient_id),

    CHECK (read_at IS NULL OR delivered_at IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_chat_receipts_recipient_unread
ON chat_message_receipts(recipient_id, read_at, message_id);

CREATE INDEX IF NOT EXISTS idx_chat_receipts_message
ON chat_message_receipts(message_id);

-- =========================================
-- MSW CHAT: MESSAGE REACTIONS
-- =========================================

CREATE TABLE IF NOT EXISTS chat_message_reactions (
    id BIGSERIAL PRIMARY KEY,
    message_id BIGINT NOT NULL
        REFERENCES chat_messages(id) ON DELETE CASCADE,
    user_id BIGINT NOT NULL
        REFERENCES users(id) ON DELETE CASCADE,
    emoji VARCHAR(16) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    UNIQUE (message_id, user_id, emoji),

    CHECK (length(emoji) BETWEEN 1 AND 16)
);

CREATE INDEX IF NOT EXISTS idx_chat_reactions_message
ON chat_message_reactions(message_id, created_at);

CREATE INDEX IF NOT EXISTS idx_chat_reactions_user
ON chat_message_reactions(user_id, message_id);

-- Public homepage configuration, independently managed by Super Admins.
CREATE TABLE IF NOT EXISTS public_site_settings (
    id         SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    settings   JSONB NOT NULL CHECK (jsonb_typeof(settings) = 'object'),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Homepage updates are separate from existing portfolio and account data.
CREATE TABLE IF NOT EXISTS homepage_updates (
    id             BIGSERIAL PRIMARY KEY,
    title          VARCHAR(160) NOT NULL
                   CHECK (char_length(btrim(title)) BETWEEN 1 AND 160),
    content        TEXT NOT NULL
                   CHECK (char_length(btrim(content)) BETWEEN 1 AND 12000),
    media_url      VARCHAR(255),
    media_type     VARCHAR(10)
                   CHECK (media_type IN ('image', 'video') OR media_type IS NULL),
    is_published   BOOLEAN NOT NULL DEFAULT TRUE,
    created_by     BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    published_at   TIMESTAMPTZ,
    CHECK (
        (media_url IS NULL AND media_type IS NULL) OR
        (media_url IS NOT NULL AND media_type IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS idx_homepage_updates_published
    ON homepage_updates (is_published, published_at DESC, id DESC);

INSERT INTO public_site_settings (id, settings)
VALUES (
    1,
    '{
        "socialLinks": {
            "facebook": "https://www.facebook.com/profile.php?id=100092368886156",
            "x": "https://x.com/Bright5447",
            "tiktok": "https://www.tiktok.com/@stomine7?is_from_webapp=1&sender_device=pc",
            "linkedin": "https://www.linkedin.com/in/mark-stomine-7899bb2a3"
        },
        "logoUrl": null,
        "mapLocation": "Uganda Road, Kisumu Street, Eldoret, Kenya",
        "homepageSections": {
            "about": true,
            "services": true,
            "pricing": true,
            "updates": true,
            "testimonials": true,
            "contact": true,
            "account": true,
            "support": true,
            "social": true
        }
    }'::jsonb
)
ON CONFLICT (id) DO NOTHING;
