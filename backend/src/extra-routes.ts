import { Router, Request, Response, NextFunction } from "express";
import rateLimit from "express-rate-limit";
import bcrypt from "bcryptjs";
import { createHash, randomBytes } from "node:crypto";
import { Resend } from "resend";

import { pool } from "./db";
import { requireAdmin, requireUser, requirePermission, requireSuperAdmin, AdminPermission } from "./auth";

export interface ExtraRouteDependencies {
    resend: Resend;
    fromEmail: string;
    reconcile: () => Promise<boolean>;
}

type Handler = (req: Request, res: Response) => Promise<void>;

/** Wraps an async handler so unexpected errors become a clean JSON 500. */
function handle(fn: Handler) {
    return async (req: Request, res: Response): Promise<void> => {
        try {
            await fn(req, res);
        } catch (error) {
            console.error(`Error in ${req.method} ${req.path}:`, error);

            if (!res.headersSent) {
                res.status(500).json({
                    success: false,
                    message: "Something went wrong. Please try again."
                });
            }
        }
    };
}

function sha256(value: string): string {
    return createHash("sha256").update(value).digest("hex");
}

function isId(value: unknown): value is string {
    return typeof value === "string" && /^[1-9]\d{0,17}$/.test(value);
}

/** Escapes a value for CSV and neutralises spreadsheet formula injection. */
function csvCell(value: unknown): string {
    if (value === null || value === undefined) return "";

    let text = value instanceof Date ? value.toISOString() : String(value);

    if (/^[=+\-@\t\r]/.test(text)) {
        text = `'${text}`;
    }

    return `"${text.replace(/"/g, '""')}"`;
}

const CSV_EXPORTS: Record<string, { sql: string; filename: string }> = {
    contributions: {
        filename: "contributions",
        sql: `SELECT reference, customer_email, customer_phone, amount_kes,
                     currency, payment_provider, status, mpesa_receipt_number,
                     receipt_email_status, created_at, paid_at
              FROM coffee_payments
              ORDER BY created_at DESC
              LIMIT 50000`
    },
    messages: {
        filename: "contact-messages",
        sql: `SELECT id, full_name, email, subject, message, status, created_at
              FROM contact_messages
              ORDER BY created_at DESC
              LIMIT 50000`
    },
    users: {
        filename: "registered-users",
        sql: `SELECT id, full_name, email, status, created_at
              FROM users
              WHERE role = 'user'
              ORDER BY created_at DESC
              LIMIT 50000`
    },
    testimonials: {
        filename: "testimonials",
        sql: `SELECT id, client_name, client_position, testimonial, status, created_at
              FROM testimonials
              ORDER BY created_at DESC
              LIMIT 50000`
    }
};

export function createExtraRouter(deps: ExtraRouteDependencies): Router {
    const router = Router();

    const adminActionLimiter = rateLimit({
        windowMs: 60 * 1000,
        limit: 20,
        standardHeaders: "draft-8",
        legacyHeaders: false,
        message: { success: false, message: "Too many requests. Please slow down." }
    });

    const emailActionLimiter = rateLimit({
        windowMs: 15 * 60 * 1000,
        limit: 5,
        standardHeaders: "draft-8",
        legacyHeaders: false,
        message: { success: false, message: "Too many requests. Please try again later." }
    });

    const sensitiveActionLimiter = rateLimit({
        windowMs: 15 * 60 * 1000,
        limit: 10,
        standardHeaders: "draft-8",
        legacyHeaders: false,
        message: { success: false, message: "Too many attempts. Please try again later." }
    });

        /* =========================================
       SUPER ADMIN: LIST ADMINISTRATORS
    ========================================= */

    router.get(
        "/api/admin/administrators",
        requireAdmin,
        requireSuperAdmin,
        handle(async (_req, res) => {

            const result = await pool.query(
                `SELECT
                    u.id,
                    u.full_name,
                    u.email,
                    u.status,
                    aa.admin_type,
                    aa.created_at,
                    aa.updated_at,
                    COALESCE(
                        ARRAY_AGG(DISTINCT ap.permission_key)
                        FILTER (WHERE ap.permission_key IS NOT NULL),
                        ARRAY[]::VARCHAR[]
                    ) AS permissions
                 FROM admin_accounts aa
                 INNER JOIN users u ON u.id = aa.user_id
                 LEFT JOIN admin_permissions ap ON ap.user_id = u.id
                 GROUP BY
                    u.id,
                    u.full_name,
                    u.email,
                    u.status,
                    aa.admin_type,
                    aa.created_at,
                    aa.updated_at
                 ORDER BY
                    CASE WHEN aa.admin_type = 'super_admin' THEN 0 ELSE 1 END,
                    u.created_at ASC`
            );

            res.json({
                success: true,
                administrators: result.rows
            });
        })
    );


    /* =========================================
       SUPER ADMIN: CREATE DELEGATED ADMIN
    ========================================= */

    router.post(
        "/api/admin/administrators",
        requireAdmin,
        requireSuperAdmin,
        sensitiveActionLimiter,
        handle(async (req, res) => {

            const { full_name, email, permissions } = req.body ?? {};

            if (
                typeof full_name !== "string" ||
                !full_name.trim() ||
                full_name.trim().length > 100
            ) {
                res.status(400).json({
                    success: false,
                    message: "Please provide a valid full name (maximum 100 characters)."
                });
                return;
            }

            if (
                typeof email !== "string" ||
                !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ||
                email.trim().length > 255
            ) {
                res.status(400).json({
                    success: false,
                    message: "Please provide a valid email address."
                });
                return;
            }

            const allowedPermissions: AdminPermission[] = [
                "manage_messages",
                "manage_users",
                "manage_testimonials",
                "manage_contributions",
                "manage_services",
                "manage_updates",
                "view_analytics"
            ];

            if (
                !Array.isArray(permissions) ||
                permissions.length === 0 ||
                permissions.some(
                    (permission: unknown) =>
                        typeof permission !== "string" ||
                        !allowedPermissions.includes(permission as AdminPermission)
                ) ||
                new Set(permissions).size !== permissions.length
            ) {
                res.status(400).json({
                    success: false,
                    message: "Select at least one valid permission. Duplicate permissions are not allowed."
                });
                return;
            }

            const frontendUrl = process.env.FRONTEND_URL?.replace(/\/+$/, "");

            if (!frontendUrl) {
                res.status(500).json({
                    success: false,
                    message: "Administrator invitation configuration is unavailable."
                });
                return;
            }

            const cleanName = full_name.trim();
            const cleanEmail = email.trim().toLowerCase();

            const temporaryPassword = randomBytes(48).toString("hex");
            const passwordHash = await bcrypt.hash(temporaryPassword, 12);

            const token = randomBytes(32).toString("hex");
            const tokenHash = sha256(token);

            const client = await pool.connect();

            let newAdmin: any;

            try {
                await client.query("BEGIN");

                const created = await client.query(
                    `INSERT INTO users
                        (full_name, email, password_hash, role, status)
                     VALUES ($1, $2, $3, 'admin', 'inactive')
                     RETURNING id, full_name, email, status, created_at`,
                    [cleanName, cleanEmail, passwordHash]
                );

                newAdmin = created.rows[0];

                await client.query(
                    `INSERT INTO admin_accounts (user_id, admin_type)
                     VALUES ($1, 'delegated')`,
                    [newAdmin.id]
                );

                for (const permission of permissions as AdminPermission[]) {
                    await client.query(
                        `INSERT INTO admin_permissions
                            (user_id, permission_key, granted_by)
                         VALUES ($1, $2, $3)`,
                        [newAdmin.id, permission, req.session.userId]
                    );
                }

                await client.query(
                    `INSERT INTO password_reset_tokens
                        (user_id, token_hash, expires_at)
                     VALUES ($1, $2, NOW() + INTERVAL '30 minutes')`,
                    [newAdmin.id, tokenHash]
                );

                await client.query(
                    `INSERT INTO admin_audit_logs
                        (actor_id, target_user_id, action, details,
                         ip_address, user_agent)
                     VALUES ($1, $2, 'delegated_admin_created', $3, $4, $5)`,
                    [
                        req.session.userId,
                        newAdmin.id,
                        JSON.stringify({ permissions }),
                        req.ip,
                        req.get("user-agent") || null
                    ]
                );

                await client.query("COMMIT");

            } catch (error: any) {
                await client.query("ROLLBACK");

                if (error.code === "23505") {
                    res.status(409).json({
                        success: false,
                        message: "An account with this email address already exists."
                    });
                    return;
                }

                throw error;

            } finally {
                client.release();
            }

            const invitationLink =
                `${frontendUrl}/admin-setup-password.html?token=${token}`;

            const { error: emailError } = await deps.resend.emails.send({
                from: deps.fromEmail,
                to: [newAdmin.email],
                subject: "Your MSW Portfolio administrator invitation",
                text: [
                    `Hello ${newAdmin.full_name},`,
                    "",
                    "You have been invited to become a delegated administrator of MSW Portfolio.",
                    "",
                    "Use the secure link below to set your administrator password:",
                    invitationLink,
                    "",
                    "This link expires in 30 minutes and can only be used once.",
                    "",
                    "If you were not expecting this invitation, please ignore this email."
                ].join("\n")
            });

            if (emailError) {
                console.error(
                    "Administrator invitation email failed:",
                    emailError.message
                );
                    await pool.query(
        `UPDATE password_reset_tokens
         SET used_at = NOW()
         WHERE user_id = $1
           AND token_hash = $2
           AND used_at IS NULL`,
        [newAdmin.id, tokenHash]
    );

                res.status(502).json({
                    success: false,
                    message: "The administrator account was created but the invitation email could not be delivered. The account remains inactive."
                });
                return;
            }

            res.status(201).json({
                success: true,
                message: "Delegated administrator created. A password setup invitation has been sent.",
                administrator: newAdmin
            });
        })
    );


    /* =========================================
       SUPER ADMIN: RESEND ADMIN INVITATION
    ========================================= */

    router.post(
        "/api/admin/administrators/:id/resend-invitation",
        requireAdmin,
        requireSuperAdmin,
        sensitiveActionLimiter,
        handle(async (req, res) => {

            if (!isId(req.params.id)) {
                res.status(400).json({
                    success: false,
                    message: "Invalid administrator ID."
                });
                return;
            }

            const frontendUrl = process.env.FRONTEND_URL?.replace(/\/+$/, "");

            if (!frontendUrl) {
                res.status(500).json({
                    success: false,
                    message: "Administrator invitation configuration is unavailable."
                });
                return;
            }

            const client = await pool.connect();

            let administrator: any;
            const token = randomBytes(32).toString("hex");
            const tokenHash = sha256(token);

            try {
                await client.query("BEGIN");

                const target = await client.query(
                    `SELECT u.id, u.full_name, u.email, u.status
                     FROM users u
                     INNER JOIN admin_accounts aa ON aa.user_id = u.id
                     WHERE u.id = $1
                       AND u.role = 'admin'
                       AND aa.admin_type = 'delegated'
                     FOR UPDATE OF u`,
                    [req.params.id]
                );

                administrator = target.rows[0];

                if (!administrator) {
                    await client.query("ROLLBACK");
                    res.status(404).json({
                        success: false,
                        message: "Delegated administrator not found."
                    });
                    return;
                }

                if (administrator.status !== "inactive") {
                    await client.query("ROLLBACK");
                    res.status(409).json({
                        success: false,
                        message: "Invitations can only be resent to inactive administrators."
                    });
                    return;
                }

                await client.query(
                    `UPDATE password_reset_tokens
                     SET used_at = NOW()
                     WHERE user_id = $1
                       AND used_at IS NULL`,
                    [administrator.id]
                );

                await client.query(
                    `INSERT INTO password_reset_tokens
                        (user_id, token_hash, expires_at)
                     VALUES ($1, $2, NOW() + INTERVAL '30 minutes')`,
                    [administrator.id, tokenHash]
                );

                await client.query(
                    `INSERT INTO admin_audit_logs
                        (actor_id, target_user_id, action, details,
                         ip_address, user_agent)
                     VALUES ($1, $2, 'delegated_admin_invitation_resent',
                             '{}'::jsonb, $3, $4)`,
                    [
                        req.session.userId,
                        administrator.id,
                        req.ip,
                        req.get("user-agent") || null
                    ]
                );

                await client.query("COMMIT");

            } catch (error) {
                await client.query("ROLLBACK");
                throw error;

            } finally {
                client.release();
            }

            const invitationLink =
                `${frontendUrl}/admin-setup-password.html?token=${token}`;

            const { error: emailError } = await deps.resend.emails.send({
                from: deps.fromEmail,
                to: [administrator.email],
                subject: "Your MSW Portfolio administrator invitation",
                text: [
                    `Hello ${administrator.full_name},`,
                    "",
                    "Here is your new administrator password setup link:",
                    invitationLink,
                    "",
                    "This link expires in 30 minutes and can only be used once.",
                    "Any previous invitation link is no longer valid.",
                    "",
                    "If you were not expecting this invitation, please ignore this email."
                ].join("\n")
            });

            if (emailError) {
                await pool.query(
                    `UPDATE password_reset_tokens
                     SET used_at = NOW()
                     WHERE token_hash = $1
                       AND used_at IS NULL`,
                    [tokenHash]
                );

                console.error(
                    "Administrator invitation resend failed:",
                    emailError.message
                );

                res.status(502).json({
                    success: false,
                    message: "The invitation could not be delivered. Please try again."
                });
                return;
            }

            res.json({
                success: true,
                message: "A new administrator invitation has been sent."
            });
        })
    );


    /* =========================================
       ADMIN: COMPLETE INVITATION / SET PASSWORD
    ========================================= */

    router.post(
        "/api/admin/auth/setup-password",
        sensitiveActionLimiter,
        handle(async (req, res) => {

            const { token, password } = req.body ?? {};

            if (
                typeof token !== "string" ||
                !/^[a-f0-9]{64}$/.test(token)
            ) {
                res.status(400).json({
                    success: false,
                    message: "This invitation link is invalid or has expired."
                });
                return;
            }

            if (
                typeof password !== "string" ||
                password.length < 12 ||
                Buffer.byteLength(password, "utf8") > 72
            ) {
                res.status(400).json({
                    success: false,
                    message: "Your password must contain at least 12 characters and cannot exceed 72 bytes."
                });
                return;
            }

            const tokenHash = sha256(token);
            const passwordHash = await bcrypt.hash(password, 12);
            const client = await pool.connect();

            try {
                await client.query("BEGIN");
                    await client.query(
        "SELECT pg_advisory_xact_lock(731942, 1)"
    );

                const claimed = await client.query(
                    `UPDATE password_reset_tokens
                     SET used_at = NOW()
                     WHERE token_hash = $1
                       AND used_at IS NULL
                       AND expires_at > NOW()
                     RETURNING user_id`,
                    [tokenHash]
                );

                if (claimed.rowCount !== 1) {
                    await client.query("ROLLBACK");
                    res.status(400).json({
                        success: false,
                        message: "This invitation link is invalid or has expired."
                    });
                    return;
                }

                const userId = claimed.rows[0].user_id;

                const updated = await client.query(
                    `UPDATE users u
                     SET password_hash = $1,
                         status = 'active',
                         updated_at = NOW()
                     WHERE u.id = $2
                       AND u.role = 'admin'
                       AND u.status = 'inactive'
                       AND EXISTS (
                           SELECT 1
                           FROM admin_accounts aa
                           WHERE aa.user_id = u.id
                             AND aa.admin_type = 'delegated'
                       )
                     RETURNING u.id, u.full_name`,
                    [passwordHash, userId]
                );

                if (updated.rowCount !== 1) {
                    await client.query("ROLLBACK");
                    res.status(400).json({
                        success: false,
                        message: "This invitation link is invalid or has expired."
                    });
                    return;
                }

                                const newAdmin = updated.rows[0];

                // Identify the administrator who created the invitation.
                const inviterResult = await client.query(
                    `SELECT
                        aal.actor_id,
                        inviter.full_name AS inviter_name
                     FROM admin_audit_logs aal
                     INNER JOIN users inviter
                        ON inviter.id = aal.actor_id
                     WHERE aal.target_user_id = $1
                       AND aal.action = 'delegated_admin_created'
                     ORDER BY aal.created_at DESC, aal.id DESC
                     LIMIT 1`,
                    [userId]
                );

                if (inviterResult.rowCount !== 1) {
                    throw new Error(
                        "Unable to identify the administrator who created this invitation."
                    );
                }

                const inviterId = inviterResult.rows[0].actor_id;
                const inviterName = inviterResult.rows[0].inviter_name;

                // Add the newly activated administrator to every group.
                const memberships = await client.query(
                    `INSERT INTO chat_conversation_members
                        (conversation_id, user_id, added_by)
                     SELECT
                        c.id,
                        $1,
                        $2
                     FROM chat_conversations c
                     WHERE c.conversation_type = 'group'
                     ON CONFLICT (conversation_id, user_id) DO NOTHING
                     RETURNING conversation_id`,
                    [userId, inviterId]
                );

                // Announce the new administrator in each group.
                for (const membership of memberships.rows) {
                    await client.query(
                        `INSERT INTO chat_messages
                            (conversation_id, sender_id, message_type, body, metadata)
                         VALUES ($1, NULL, 'system', $2, $3)`,
                        [
                            membership.conversation_id,
                            `${newAdmin.full_name} was added to this group by ${inviterName}.`,
                            JSON.stringify({
                                event: "delegated_admin_added",
                                user_id: userId,
                                added_by: inviterId
                            })
                        ]
                    );
                }

                await client.query(
                    `DELETE FROM user_sessions
                     WHERE sess ->> 'userId' = $1`,
                    [String(userId)]
                );

                await client.query(
                    `INSERT INTO admin_audit_logs
                        (actor_id, target_user_id, action, details)
                     VALUES ($1, $1, 'delegated_admin_password_setup_completed',
                             '{}'::jsonb)`,
                    [userId]
                );

                await client.query("COMMIT");

                res.json({
                    success: true,
                    message: "Your administrator password has been set. You can now sign in."
                });

            } catch (error) {
                await client.query("ROLLBACK");
                throw error;

            } finally {
                client.release();
            }
        })
    );


    /* =========================================
       ADMIN: CHANGE PASSWORD
    ========================================= */

    router.post(
        "/api/admin/auth/change-password",
        requireAdmin,
        sensitiveActionLimiter,
        handle(async (req, res) => {

            const { currentPassword, newPassword } = req.body ?? {};

            if (
                typeof currentPassword !== "string" ||
                !currentPassword
            ) {
                res.status(400).json({
                    success: false,
                    message: "Please enter your current password."
                });
                return;
            }

            if (
                typeof newPassword !== "string" ||
                newPassword.length < 12 ||
                Buffer.byteLength(newPassword, "utf8") > 72
            ) {
                res.status(400).json({
                    success: false,
                    message: "Your password must contain at least 12 characters and cannot exceed 72 bytes."
                });
                return;
            }

            const result = await pool.query(
                `SELECT password_hash
                 FROM users
                 WHERE id = $1
                   AND role = 'admin'
                   AND status = 'active'
                   AND EXISTS (
                       SELECT 1 FROM admin_accounts
                       WHERE user_id = users.id
                   )`,
                [req.session.userId]
            );

            const storedHash = result.rows[0]?.password_hash;

            if (
                !storedHash ||
                !(await bcrypt.compare(currentPassword, storedHash))
            ) {
                res.status(401).json({
                    success: false,
                    message: "Your current password is incorrect."
                });
                return;
            }

            const newHash = await bcrypt.hash(newPassword, 12);
            const client = await pool.connect();

            try {
                await client.query("BEGIN");

                const passwordUpdate = await client.query(
                    `UPDATE users
                     SET password_hash = $1,
                         updated_at = NOW()
                     WHERE id = $2
                       AND role = 'admin'
                       AND status = 'active'
                       AND EXISTS (
                           SELECT 1 FROM admin_accounts
                           WHERE user_id = users.id
                       )
                     RETURNING id`,
                    [newHash, req.session.userId]
                );

                if (passwordUpdate.rowCount !== 1) {
                    throw new Error("Administrator account could not be updated.");
                }

                await client.query(
                    `DELETE FROM user_sessions
                     WHERE sess ->> 'userId' = $1
                       AND sid <> $2`,
                    [String(req.session.userId), req.sessionID]
                );

                await client.query(
                    `INSERT INTO admin_audit_logs
                        (actor_id, target_user_id, action, details,
                         ip_address, user_agent)
                     VALUES ($1, $1, 'admin_password_changed',
                             '{}'::jsonb, $2, $3)`,
                    [
                        req.session.userId,
                        req.ip,
                        req.get("user-agent") || null
                    ]
                );

                await client.query("COMMIT");

                res.json({
                    success: true,
                    message: "Your administrator password has been changed."
                });

            } catch (error) {
                await client.query("ROLLBACK");
                throw error;

            } finally {
                client.release();
            }
        })
    );


    /* =========================================
       ADMIN: REQUEST PASSWORD RESET
    ========================================= */

    router.post(
        "/api/admin/auth/forgot-password",
        emailActionLimiter,
        handle(async (req, res) => {

            const genericResponse = {
                success: true,
                message: "If an active administrator account exists for that email, a password reset link has been sent."
            };

            const { email } = req.body ?? {};

            if (
                typeof email !== "string" ||
                !email.trim() ||
                email.length > 255
            ) {
                res.json(genericResponse);
                return;
            }

            const frontendUrl = process.env.FRONTEND_URL?.replace(/\/+$/, "");

            if (!frontendUrl) {
                console.error("FRONTEND_URL is not configured for administrator password recovery.");
                res.json(genericResponse);
                return;
            }

            let administrator: {
    id: string;
    full_name: string;
    email: string;
} | null = null;

const token = randomBytes(32).toString("hex");
const tokenHash = sha256(token);

const client = await pool.connect();

try {
    await client.query("BEGIN");

    const result = await client.query(
        `SELECT u.id, u.full_name, u.email
         FROM users u
         INNER JOIN admin_accounts aa ON aa.user_id = u.id
         WHERE LOWER(u.email) = $1
           AND u.role = 'admin'
           AND u.status = 'active'
         FOR UPDATE OF u`,
        [email.trim().toLowerCase()]
    );

    administrator = result.rows[0] ?? null;

    if (administrator) {
        await client.query(
            `UPDATE password_reset_tokens
             SET used_at = NOW()
             WHERE user_id = $1
               AND used_at IS NULL`,
            [administrator.id]
        );

        await client.query(
            `INSERT INTO password_reset_tokens
                (user_id, token_hash, expires_at)
             VALUES ($1, $2, NOW() + INTERVAL '30 minutes')`,
            [administrator.id, tokenHash]
        );
    }

    await client.query("COMMIT");

} catch (error) {
    await client.query("ROLLBACK");
    throw error;

} finally {
    client.release();
}

if (!administrator) {
    res.json(genericResponse);
    return;
}
const resetLink =
                `${frontendUrl}/admin-password.html?token=${token}`;

            const { error } = await deps.resend.emails.send({
                from: deps.fromEmail,
                to: [administrator.email],
                subject: "Reset your MSW Portfolio administrator password",
                text: [
                    `Hello ${administrator.full_name},`,
                    "",
                    "We received a request to reset your administrator password.",
                    "",
                    "Use this secure link within 30 minutes:",
                    resetLink,
                    "",
                    "This link can only be used once. Any previous unused password reset link is no longer valid.",
                    "",
                    "If you did not request this, you can safely ignore this email."
                ].join("\n")
            });

            if (error) {
                await pool.query(
                    `UPDATE password_reset_tokens
                     SET used_at = NOW()
                     WHERE token_hash = $1
                       AND used_at IS NULL`,
                    [tokenHash]
                );

                console.error(
                    "Administrator password reset email failed:",
                    error.message
                );
            }

            res.json(genericResponse);
        })
    );

    /* =========================================
       ADMIN: COMPLETE PASSWORD RESET
    ========================================= */

    router.post(
        "/api/admin/auth/reset-password",
        sensitiveActionLimiter,
        handle(async (req, res) => {

            const { token, password } = req.body ?? {};

            if (
                typeof token !== "string" ||
                !/^[a-f0-9]{64}$/.test(token)
            ) {
                res.status(400).json({
                    success: false,
                    message: "This reset link is invalid or has expired."
                });
                return;
            }

            if (
                typeof password !== "string" ||
                password.length < 12 ||
                Buffer.byteLength(password, "utf8") > 72
            ) {
                res.status(400).json({
                    success: false,
                    message: "Your password must contain at least 12 characters and cannot exceed 72 bytes."
                });
                return;
            }

            const tokenHash = sha256(token);
            const passwordHash = await bcrypt.hash(password, 12);
            const client = await pool.connect();

            try {
                await client.query("BEGIN");

                const claimed = await client.query(
                    `UPDATE password_reset_tokens
                     SET used_at = NOW()
                     WHERE token_hash = $1
                       AND used_at IS NULL
                       AND expires_at > NOW()
                     RETURNING user_id`,
                    [tokenHash]
                );

                if (claimed.rowCount !== 1) {
                    await client.query("ROLLBACK");
                    res.status(400).json({
                        success: false,
                        message: "This reset link is invalid or has expired."
                    });
                    return;
                }

                const userId = claimed.rows[0].user_id;

                const updated = await client.query(
                    `UPDATE users u
                     SET password_hash = $1,
                         updated_at = NOW()
                     WHERE u.id = $2
                       AND u.role = 'admin'
                       AND u.status = 'active'
                       AND EXISTS (
                           SELECT 1
                           FROM admin_accounts aa
                           WHERE aa.user_id = u.id
                       )
                     RETURNING u.id`,
                    [passwordHash, userId]
                );

                if (updated.rowCount !== 1) {
                    await client.query("ROLLBACK");
                    res.status(400).json({
                        success: false,
                        message: "This reset link is invalid or has expired."
                    });
                    return;
                }

                // Sign out all existing administrator sessions.
                await client.query(
                    `DELETE FROM user_sessions
                     WHERE sess ->> 'userId' = $1`,
                    [String(userId)]
                );

                await client.query(
                    `INSERT INTO admin_audit_logs
                        (actor_id, target_user_id, action, details)
                     VALUES ($1, $1, 'admin_password_reset_completed',
                             '{}'::jsonb)`,
                    [userId]
                );

                await client.query("COMMIT");

                res.json({
                    success: true,
                    message: "Your administrator password has been reset. You can now sign in."
                });

            } catch (error) {
                await client.query("ROLLBACK");
                throw error;

            } finally {
                client.release();
            }
        })
    );


    /* =========================================
       SUPER ADMIN: UPDATE ADMIN PERMISSIONS
    ========================================= */

    router.patch(
        "/api/admin/administrators/:id/permissions",
        requireAdmin,
        requireSuperAdmin,
        sensitiveActionLimiter,
        handle(async (req, res) => {

            if (!isId(req.params.id)) {
                res.status(400).json({
                    success: false,
                    message: "Invalid administrator ID."
                });
                return;
            }

            const { permissions } = req.body ?? {};

            const allowedPermissions: AdminPermission[] = [
                "manage_messages",
                "manage_users",
                "manage_testimonials",
                "manage_contributions",
                "manage_services",
                "manage_updates",
                "view_analytics"
            ];

            if (
                !Array.isArray(permissions) ||
                permissions.some(
                    (permission: unknown) =>
                        typeof permission !== "string" ||
                        !allowedPermissions.includes(permission as AdminPermission)
                ) ||
                new Set(permissions).size !== permissions.length
            ) {
                res.status(400).json({
                    success: false,
                    message: "The permission list is invalid."
                });
                return;
            }

            const client = await pool.connect();

            try {
                await client.query("BEGIN");

                const target = await client.query(
                    `SELECT u.id, u.full_name
                     FROM users u
                     INNER JOIN admin_accounts aa ON aa.user_id = u.id
                     WHERE u.id = $1
                       AND u.role = 'admin'
                       AND aa.admin_type = 'delegated'
                     FOR UPDATE OF u`,
                    [req.params.id]
                );

                if (target.rowCount !== 1) {
                    await client.query("ROLLBACK");

                    res.status(404).json({
                        success: false,
                        message: "Delegated administrator not found."
                    });
                    return;
                }

                await client.query(
                    `DELETE FROM admin_permissions
                     WHERE user_id = $1`,
                    [req.params.id]
                );

                for (const permission of permissions as AdminPermission[]) {
                    await client.query(
                        `INSERT INTO admin_permissions
                            (user_id, permission_key, granted_by)
                         VALUES ($1, $2, $3)`,
                        [
                            req.params.id,
                            permission,
                            req.session.userId
                        ]
                    );
                }

                await client.query(
    `UPDATE admin_accounts
     SET updated_at = NOW()
     WHERE user_id = $1`,
    [req.params.id]
);
                await client.query(
                    `INSERT INTO admin_audit_logs
                        (actor_id, target_user_id, action, details,
                         ip_address, user_agent)
                     VALUES ($1, $2, 'delegated_admin_permissions_updated',
                             $3, $4, $5)`,
                    [
                        req.session.userId,
                        req.params.id,
                        JSON.stringify({ permissions }),
                        req.ip,
                        req.get("user-agent") || null
                    ]
                );

                await client.query("COMMIT");

                res.json({
                    success: true,
                    message: "Administrator permissions updated successfully.",
                    permissions
                });

            } catch (error) {
                await client.query("ROLLBACK");
                throw error;

            } finally {
                client.release();
            }
        })
    );


    /* =========================================
       SUPER ADMIN: UPDATE ADMIN STATUS
    ========================================= */

    router.patch(
        "/api/admin/administrators/:id/status",
        requireAdmin,
        requireSuperAdmin,
        sensitiveActionLimiter,
        handle(async (req, res) => {

            if (!isId(req.params.id)) {
                res.status(400).json({
                    success: false,
                    message: "Invalid administrator ID."
                });
                return;
            }

            const { status } = req.body ?? {};

            if (status !== "active" && status !== "suspended") {
                res.status(400).json({
                    success: false,
                    message: "Status must be active or suspended."
                });
                return;
            }

            const client = await pool.connect();

            try {
                await client.query("BEGIN");

                const target = await client.query(
                    `SELECT u.id, u.full_name, u.status
                     FROM users u
                     INNER JOIN admin_accounts aa ON aa.user_id = u.id
                     WHERE u.id = $1
                       AND u.role = 'admin'
                       AND aa.admin_type = 'delegated'
                     FOR UPDATE OF u`,
                    [req.params.id]
                );

                if (target.rowCount !== 1) {
                    await client.query("ROLLBACK");

                    res.status(404).json({
                        success: false,
                        message: "Delegated administrator not found."
                    });
                    return;
                }

                const currentStatus = target.rows[0].status;

                if (currentStatus === "inactive") {
                    await client.query("ROLLBACK");

                    res.status(409).json({
                        success: false,
                        message: "This administrator must complete password setup before activation."
                    });
                    return;
                }

                if (currentStatus === status) {
                    await client.query("ROLLBACK");

                    res.json({
                        success: true,
                        message: "Administrator status is already set to that value."
                    });
                    return;
                }

                await client.query(
                    `UPDATE users
                     SET status = $1
                     WHERE id = $2`,
                    [status, req.params.id]
                );

                if (status === "suspended") {
                    await client.query(
                        `UPDATE password_reset_tokens
                         SET used_at = NOW()
                         WHERE user_id = $1
                           AND used_at IS NULL`,
                        [req.params.id]
                    );

                    await client.query(
                       `DELETE FROM user_sessions
                        WHERE sess->>'userId' = $1`,
                        [String(req.params.id)]
                    );
                }

                await client.query(
                    `INSERT INTO admin_audit_logs
                        (actor_id, target_user_id, action, details,
                         ip_address, user_agent)
                     VALUES ($1, $2, $3, $4, $5, $6)`,
                    [
                        req.session.userId,
                        req.params.id,
                        status === "suspended"
                            ? "delegated_admin_suspended"
                            : "delegated_admin_reactivated",
                        JSON.stringify({
                            previous_status: currentStatus,
                            new_status: status
                        }),
                        req.ip,
                        req.get("user-agent") || null
                    ]
                );

                await client.query("COMMIT");

                res.json({
                    success: true,
                    message: status === "suspended"
                        ? "Administrator suspended successfully."
                        : "Administrator reactivated successfully.",
                    status
                });

            } catch (error) {
                await client.query("ROLLBACK");
                throw error;

            } finally {
                client.release();
            }
        })
    );


    /* =========================================
       SUPER ADMIN: REVOKE ADMINISTRATOR ACCESS
    ========================================= */

    router.delete(
        "/api/admin/administrators/:id",
        requireAdmin,
        requireSuperAdmin,
        sensitiveActionLimiter,
        handle(async (req, res) => {

            if (!isId(req.params.id)) {
                res.status(400).json({
                    success: false,
                    message: "Invalid administrator ID."
                });
                return;
            }

            const client = await pool.connect();

            try {
                await client.query("BEGIN");

                const target = await client.query(
                    `SELECT u.id, u.full_name, u.email
                     FROM users u
                     INNER JOIN admin_accounts aa ON aa.user_id = u.id
                     WHERE u.id = $1
                       AND u.role = 'admin'
                       AND aa.admin_type = 'delegated'
                     FOR UPDATE OF u`,
                    [req.params.id]
                );

                if (target.rowCount !== 1) {
                    await client.query("ROLLBACK");

                    res.status(404).json({
                        success: false,
                        message: "Delegated administrator not found."
                    });
                    return;
                }

                const administrator = target.rows[0];

                await client.query(
                    `INSERT INTO admin_audit_logs
                        (actor_id, target_user_id, action, details,
                         ip_address, user_agent)
                     VALUES ($1, $2, 'delegated_admin_access_revoked',
                             $3, $4, $5)`,
                    [
                        req.session.userId,
                        req.params.id,
                        JSON.stringify({
                            full_name: administrator.full_name,
                            email: administrator.email
                        }),
                        req.ip,
                        req.get("user-agent") || null
                    ]
                );

                await client.query(
                    `UPDATE password_reset_tokens
                     SET used_at = NOW()
                     WHERE user_id = $1
                       AND used_at IS NULL`,
                    [req.params.id]
                );

                await client.query(
                    `DELETE FROM user_sessions
                     WHERE sess->>'userId' = $1`,
                    [String(req.params.id)]
                );

                 await client.query(
                    `UPDATE chat_conversation_members
                     SET left_at = NOW()
                     WHERE user_id = $1
                       AND left_at IS NULL`,
                    [req.params.id]
                );

                await client.query(
                    `DELETE FROM admin_accounts
                     WHERE user_id = $1`,
                    [req.params.id]
                );

                await client.query(
                    `UPDATE users
                     SET role = 'user',
                         status = 'inactive'
                     WHERE id = $1`,
                    [req.params.id]
                );

                await client.query("COMMIT");

                res.json({
                    success: true,
                    message: "Administrator access revoked successfully."
                });

            } catch (error) {
                await client.query("ROLLBACK");
                throw error;

            } finally {
                client.release();
            }
        })
    );


    /* =========================================
       SUPER ADMIN: ADMINISTRATOR AUDIT LOGS
    ========================================= */

    router.get(
        "/api/admin/administrators/audit",
        requireAdmin,
        requireSuperAdmin,
        handle(async (_req, res) => {

            const result = await pool.query(
                `SELECT
                    al.id,
                    al.action,
                    al.details,
                    al.ip_address,
                    al.user_agent,
                    al.created_at,
                    actor.full_name AS actor_name,
                    actor.email AS actor_email,
                    target.full_name AS target_name,
                    target.email AS target_email
                 FROM admin_audit_logs al
                 LEFT JOIN users actor ON actor.id = al.actor_id
                 LEFT JOIN users target ON target.id = al.target_user_id
                 ORDER BY al.created_at DESC
                 LIMIT 200`
            );

            res.json({
                success: true,
                audit_logs: result.rows
            });
        })
    );

    /* =========================================
       ADMIN: ANALYTICS
    ========================================= */

    router.get("/api/admin/analytics", requireAdmin, requirePermission("view_analytics"), handle(async (req, res) => {
        const requested = Number(req.query.days);
        const days = [7, 30, 90, 365].includes(requested) ? requested : 30;

        const nairobiToday = `(NOW() AT TIME ZONE 'Africa/Nairobi')::date`;

        const [
            payments,
            users,
            messages,
            testimonials,
            paymentStatus,
            providerRevenue,
            messageStatus,
            topContributors,
            revenueSeries,
            userSeries,
            messageSeries,
            activity
        ] = await Promise.all([
            pool.query(
                `WITH p AS (
                    SELECT amount_kes, status,
                           COALESCE(paid_at, created_at) AS ts
                    FROM coffee_payments
                 )
                 SELECT
                    COALESCE(SUM(amount_kes) FILTER (WHERE status = 'success'), 0)::bigint AS total_revenue,
                    COUNT(*) FILTER (WHERE status = 'success')::int AS total_success,
                    COUNT(*) FILTER (WHERE status = 'pending')::int AS pending,
                    COUNT(*) FILTER (WHERE status IN ('failed','abandoned') AND ts >= NOW() - make_interval(days => $1::int))::int AS period_unsuccessful,
                    COALESCE(SUM(amount_kes) FILTER (WHERE status = 'success' AND ts >= NOW() - make_interval(days => $1::int)), 0)::bigint AS period_revenue,
                    COUNT(*) FILTER (WHERE status = 'success' AND ts >= NOW() - make_interval(days => $1::int))::int AS period_success,
                    COALESCE(SUM(amount_kes) FILTER (WHERE status = 'success'
                        AND ts >= NOW() - make_interval(days => ($1::int * 2))
                        AND ts <  NOW() - make_interval(days => $1::int)), 0)::bigint AS previous_revenue
                 FROM p`,
                [days]
            ),
            pool.query(
                `SELECT
                    COUNT(*)::int AS total,
                    COUNT(*) FILTER (WHERE created_at >= NOW() - make_interval(days => $1::int))::int AS period,
                    COUNT(*) FILTER (WHERE created_at >= NOW() - make_interval(days => ($1::int * 2))
                                       AND created_at <  NOW() - make_interval(days => $1::int))::int AS previous
                 FROM users WHERE role = 'user'`,
                [days]
            ),
            pool.query(
                `SELECT
                    COUNT(*)::int AS total,
                    COUNT(*) FILTER (WHERE status = 'unread')::int AS unread,
                    COUNT(*) FILTER (WHERE created_at >= NOW() - make_interval(days => $1::int))::int AS period,
                    COUNT(*) FILTER (WHERE created_at >= NOW() - make_interval(days => ($1::int * 2))
                                       AND created_at <  NOW() - make_interval(days => $1::int))::int AS previous
                 FROM contact_messages`,
                [days]
            ),
            pool.query(
                `SELECT status, COUNT(*)::int AS count
                 FROM testimonials GROUP BY status`
            ),
            pool.query(
                `SELECT status, COUNT(*)::int AS count,
                        COALESCE(SUM(amount_kes), 0)::bigint AS amount
                 FROM coffee_payments
                 WHERE created_at >= NOW() - make_interval(days => $1::int)
                 GROUP BY status`,
                [days]
            ),
            pool.query(
                `SELECT payment_provider AS provider,
                        COUNT(*)::int AS count,
                        COALESCE(SUM(amount_kes), 0)::bigint AS amount
                 FROM coffee_payments
                 WHERE status = 'success'
                   AND COALESCE(paid_at, created_at) >= NOW() - make_interval(days => $1::int)
                 GROUP BY payment_provider`,
                [days]
            ),
            pool.query(
                `SELECT status, COUNT(*)::int AS count
                 FROM contact_messages GROUP BY status`
            ),
            pool.query(
                `SELECT customer_email AS email,
                        COUNT(*)::int AS count,
                        SUM(amount_kes)::bigint AS amount
                 FROM coffee_payments
                 WHERE status = 'success'
                   AND COALESCE(paid_at, created_at) >= NOW() - make_interval(days => $1::int)
                 GROUP BY customer_email
                 ORDER BY amount DESC
                 LIMIT 5`,
                [days]
            ),
            pool.query(
                `WITH d AS (
                    SELECT generate_series(${nairobiToday} - ($1::int - 1), ${nairobiToday}, '1 day')::date AS day
                 )
                 SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
                        COALESCE(SUM(p.amount_kes), 0)::int AS revenue,
                        COUNT(p.id)::int AS count
                 FROM d
                 LEFT JOIN coffee_payments p
                   ON p.status = 'success'
                  AND (COALESCE(p.paid_at, p.created_at) AT TIME ZONE 'Africa/Nairobi')::date = d.day
                 GROUP BY d.day ORDER BY d.day`,
                [days]
            ),
            pool.query(
                `WITH d AS (
                    SELECT generate_series(${nairobiToday} - ($1::int - 1), ${nairobiToday}, '1 day')::date AS day
                 )
                 SELECT to_char(d.day, 'YYYY-MM-DD') AS day, COUNT(u.id)::int AS count
                 FROM d
                 LEFT JOIN users u
                   ON u.role = 'user'
                  AND (u.created_at AT TIME ZONE 'Africa/Nairobi')::date = d.day
                 GROUP BY d.day ORDER BY d.day`,
                [days]
            ),
            pool.query(
                `WITH d AS (
                    SELECT generate_series(${nairobiToday} - ($1::int - 1), ${nairobiToday}, '1 day')::date AS day
                 )
                 SELECT to_char(d.day, 'YYYY-MM-DD') AS day, COUNT(m.id)::int AS count
                 FROM d
                 LEFT JOIN contact_messages m
                   ON (m.created_at AT TIME ZONE 'Africa/Nairobi')::date = d.day
                 GROUP BY d.day ORDER BY d.day`,
                [days]
            ),
            pool.query(
                `(SELECT 'contribution' AS type,
                         'KES ' || amount_kes || ' via ' || payment_provider || ' (' || status || ')' AS label,
                         customer_email AS actor, created_at AS occurred_at
                  FROM coffee_payments ORDER BY created_at DESC LIMIT 10)
                 UNION ALL
                 (SELECT 'message', subject, email, created_at
                  FROM contact_messages ORDER BY created_at DESC LIMIT 10)
                 UNION ALL
                 (SELECT 'user', 'New account registered', email, created_at
                  FROM users WHERE role = 'user' ORDER BY created_at DESC LIMIT 10)
                 UNION ALL
                 (SELECT 'testimonial', 'Testimonial (' || status || ')', client_name, created_at
                  FROM testimonials ORDER BY created_at DESC LIMIT 10)
                 ORDER BY occurred_at DESC
                 LIMIT 15`
            )
        ]);

        const pay = payments.rows[0];
        const periodAttempts =
            Number(pay.period_success) + Number(pay.period_unsuccessful);

        const toMap = (rows: any[]) =>
            Object.fromEntries(rows.map((r) => [r.status, Number(r.count)]));

        res.status(200).json({
            success: true,
            days,
            generatedAt: new Date().toISOString(),
            kpis: {
                totalRevenue: Number(pay.total_revenue),
                periodRevenue: Number(pay.period_revenue),
                previousRevenue: Number(pay.previous_revenue),
                periodContributions: Number(pay.period_success),
                averageContribution: Number(pay.period_success) > 0
                    ? Math.round(Number(pay.period_revenue) / Number(pay.period_success))
                    : 0,
                successRate: periodAttempts > 0
                    ? Math.round((Number(pay.period_success) / periodAttempts) * 100)
                    : null,
                pendingPayments: Number(pay.pending),
                totalUsers: users.rows[0].total,
                newUsers: users.rows[0].period,
                previousUsers: users.rows[0].previous,
                totalMessages: messages.rows[0].total,
                unreadMessages: messages.rows[0].unread,
                newMessages: messages.rows[0].period,
                previousMessages: messages.rows[0].previous,
                pendingTestimonials: toMap(testimonials.rows).pending ?? 0
            },
            series: {
                revenue: revenueSeries.rows,
                users: userSeries.rows,
                messages: messageSeries.rows
            },
            breakdowns: {
                paymentStatus: paymentStatus.rows.map((r) => ({
                    status: r.status,
                    count: Number(r.count),
                    amount: Number(r.amount)
                })),
                providerRevenue: providerRevenue.rows.map((r) => ({
                    provider: r.provider,
                    count: Number(r.count),
                    amount: Number(r.amount)
                })),
                messageStatus: toMap(messageStatus.rows),
                testimonialStatus: toMap(testimonials.rows),
                topContributors: topContributors.rows.map((r) => ({
                    email: r.email,
                    count: Number(r.count),
                    amount: Number(r.amount)
                }))
            },
            activity: activity.rows
        });
    }));

    // Run the payment reconciliation job immediately
    router.post(
        "/api/admin/reconcile",
        adminActionLimiter,
        requireAdmin,
        requirePermission("manage_contributions"),
        handle(async (_req, res) => {
            const completed = await deps.reconcile();
            if (!completed) {
                res.status(409).json({
                    success: false,
                    message: "Payment reconciliation is already running."
                });
                return;
            }
            res.status(200).json({
                success: true,
                message: "Payment reconciliation completed."
            });
        })
    );

    // CSV exports: enforce separate permissions for each export category.
    const exportPermissions: Record<string, AdminPermission> = {
        contributions: "manage_contributions",
        messages: "manage_messages",
        users: "manage_users",
        testimonials: "manage_testimonials"
    };

    const requireExportPermission = (
        req: Request,
        res: Response,
        next: NextFunction
    ): void => {
        const permission = exportPermissions[String(req.params.type)];

        if (!permission) {
            res.status(404).json({
                success: false,
                message: "Unknown export type."
            });
            return;
        }

        requirePermission(permission)(req, res, next);
    };

    // CSV exports
    router.get(
        "/api/admin/export/:type",
        adminActionLimiter,
        requireAdmin,
        requireExportPermission,
        handle(async (req, res) => {
            const definition = CSV_EXPORTS[String(req.params.type)];

            if (!definition) {
                res.status(404).json({ success: false, message: "Unknown export type." });
                return;
            }


            const result = await pool.query(definition.sql);
            const headers = result.fields.map((field) => field.name);

            const lines = [
                headers.map(csvCell).join(","),
                ...result.rows.map((row) =>
                    headers.map((name) => csvCell(row[name])).join(",")
                )
            ];

            const stamp = new Date().toISOString().slice(0, 10);

            res.setHeader("Content-Type", "text/csv; charset=utf-8");
            res.setHeader(
                "Content-Disposition",
                `attachment; filename="${definition.filename}-${stamp}.csv"`
            );
            res.setHeader("Cache-Control", "no-store");
            res.status(200).send("\uFEFF" + lines.join("\r\n"));
        })
    );

    /* =========================================
       ADMIN: SERVICES (full list incl. inactive)
    ========================================= */

    router.get("/api/admin/services", requireAdmin, requirePermission("manage_services"), handle(async (_req, res) => {
        const result = await pool.query(
            "SELECT * FROM services ORDER BY id ASC"
        );

        res.status(200).json({ success: true, services: result.rows });
    }));

    /* =========================================
       VISITOR: PROFILE
    ========================================= */

    router.patch("/api/account/profile", requireUser, handle(async (req, res) => {
        const fullName = req.body?.full_name;

        if (
            typeof fullName !== "string" ||
            fullName.trim().length < 2 ||
            fullName.trim().length > 100
        ) {
            res.status(400).json({
                success: false,
                message: "Your name must contain between 2 and 100 characters."
            });
            return;
        }

        const result = await pool.query(
            `UPDATE users
             SET full_name = $1, updated_at = CURRENT_TIMESTAMP
             WHERE id = $2 AND role = 'user'
             RETURNING id, full_name, email`,
            [fullName.trim().replace(/\s+/g, " "), req.session.userId]
        );

        res.status(200).json({
            success: true,
            message: "Your profile has been updated.",
            user: result.rows[0]
        });
    }));

    /* =========================================
       VISITOR: EMAIL VERIFICATION
    ========================================= */

    router.post(
        "/api/account/send-verification",
        emailActionLimiter,
        requireUser,
        handle(async (req, res) => {
            const frontendUrl = process.env.FRONTEND_URL?.replace(/\/+$/, "");

            if (!frontendUrl) {
                res.status(503).json({
                    success: false,
                    message: "Email verification is not configured yet."
                });
                return;
            }

            const userResult = await pool.query(
                `SELECT id, full_name, email, email_verified_at
                 FROM users WHERE id = $1`,
                [req.session.userId]
            );

            const user = userResult.rows[0];

            if (user.email_verified_at) {
                res.status(200).json({
                    success: true,
                    message: "Your email address is already verified."
                });
                return;
            }

            const token = randomBytes(32).toString("hex");

            await pool.query(
                `UPDATE email_verification_tokens
                 SET used_at = NOW()
                 WHERE user_id = $1 AND used_at IS NULL`,
                [user.id]
            );

            await pool.query(
                `INSERT INTO email_verification_tokens (user_id, token_hash, expires_at)
                 VALUES ($1, $2, NOW() + INTERVAL '24 hours')`,
                [user.id, sha256(token)]
            );

            const { error } = await deps.resend.emails.send({
                from: deps.fromEmail,
                to: [user.email],
                subject: "Verify your email address – MSW Portfolio",
                text: [
                    `Hello ${user.full_name},`,
                    "",
                    "Please confirm your email address using the link below (valid for 24 hours):",
                    `${frontendUrl}/verify-email.html?token=${token}`,
                    "",
                    "If you did not create this account, you can ignore this email."
                ].join("\n")
            });

            if (error) {
                console.error("Verification email failed:", error.message);
                res.status(502).json({
                    success: false,
                    message: "We could not send the verification email. Please try again later."
                });
                return;
            }

            res.status(200).json({
                success: true,
                message: "Verification email sent. Please check your inbox."
            });
        })
    );

    // Token-based (works even if the link is opened in another browser)
    router.post(
        "/api/account/verify-email",
        sensitiveActionLimiter,
        handle(async (req, res) => {
            const token = req.body?.token;

            if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) {
                res.status(400).json({
                    success: false,
                    message: "This verification link is invalid or has expired."
                });
                return;
            }

            const client = await pool.connect();

            try {
                await client.query("BEGIN");

                const claimed = await client.query(
                    `UPDATE email_verification_tokens
                     SET used_at = NOW()
                     WHERE token_hash = $1
                       AND used_at IS NULL
                       AND expires_at > NOW()
                     RETURNING user_id`,
                    [sha256(token)]
                );

                if (claimed.rowCount === 0) {
                    await client.query("ROLLBACK");
                    res.status(400).json({
                        success: false,
                        message: "This verification link is invalid or has expired."
                    });
                    return;
                }

                await client.query(
                    `UPDATE users
                     SET email_verified_at = COALESCE(email_verified_at, NOW())
                     WHERE id = $1`,
                    [claimed.rows[0].user_id]
                );

                await client.query("COMMIT");

                res.status(200).json({
                    success: true,
                    message: "Your email address has been verified."
                });
            } catch (error) {
                await client.query("ROLLBACK").catch(() => undefined);
                throw error;
            } finally {
                client.release();
            }
        })
    );

    /* =========================================
       VISITOR: DASHBOARD SUMMARY
    ========================================= */

    router.get("/api/account/summary", requireUser, handle(async (req, res) => {
        const userResult = await pool.query(
            `SELECT email, email_verified_at, created_at FROM users WHERE id = $1`,
            [req.session.userId]
        );

        const user = userResult.rows[0];
        const verified = Boolean(user.email_verified_at);

        const testimonialRows = await pool.query(
            `SELECT status, COUNT(*)::int AS count
             FROM testimonials WHERE user_id = $1 GROUP BY status`,
            [req.session.userId]
        );

        const testimonials = { pending: 0, approved: 0, rejected: 0 } as Record<string, number>;
        for (const row of testimonialRows.rows) {
            testimonials[row.status] = row.count;
        }

        let messages: number | null = null;
        let contributions: { count: number; total: number } | null = null;

        if (verified) {
            const [m, c] = await Promise.all([
                pool.query(
                    `SELECT COUNT(*)::int AS count
                     FROM contact_messages WHERE LOWER(email) = LOWER($1)`,
                    [user.email]
                ),
                pool.query(
                    `SELECT COUNT(*)::int AS count,
                            COALESCE(SUM(amount_kes), 0)::bigint AS total
                     FROM coffee_payments
                     WHERE LOWER(customer_email) = LOWER($1) AND status = 'success'`,
                    [user.email]
                )
            ]);

            messages = m.rows[0].count;
            contributions = {
                count: c.rows[0].count,
                total: Number(c.rows[0].total)
            };
        }

        res.status(200).json({
            success: true,
            summary: {
                emailVerified: verified,
                memberSince: user.created_at,
                testimonials,
                messages,
                contributions
            }
        });
    }));

    /* =========================================
       VISITOR: MY TESTIMONIALS
    ========================================= */

    router.get("/api/account/testimonials", requireUser, handle(async (req, res) => {
        const result = await pool.query(
            `SELECT id, client_position, testimonial, status, created_at
             FROM testimonials
             WHERE user_id = $1
             ORDER BY created_at DESC`,
            [req.session.userId]
        );

        res.status(200).json({ success: true, testimonials: result.rows });
    }));

    router.put("/api/account/testimonials/:id", requireUser, handle(async (req, res) => {
        const id = req.params.id;
        const { testimonial, client_position } = req.body ?? {};

        if (!isId(id)) {
            res.status(400).json({ success: false, message: "Invalid testimonial." });
            return;
        }

        if (
            typeof testimonial !== "string" ||
            testimonial.trim().length < 20 ||
            testimonial.trim().length > 2000
        ) {
            res.status(400).json({
                success: false,
                message: "Your testimonial must contain between 20 and 2,000 characters."
            });
            return;
        }

        if (
            client_position != null &&
            (typeof client_position !== "string" || client_position.trim().length > 120)
        ) {
            res.status(400).json({
                success: false,
                message: "Your position cannot exceed 120 characters."
            });
            return;
        }

        // An edited testimonial must be approved again before it is public.
        const result = await pool.query(
            `UPDATE testimonials
             SET testimonial = $1,
                 client_position = $2,
                 status = 'pending'
             WHERE id = $3 AND user_id = $4
             RETURNING id, client_position, testimonial, status, created_at`,
            [
                testimonial.trim(),
                typeof client_position === "string" && client_position.trim()
                    ? client_position.trim()
                    : null,
                id,
                req.session.userId
            ]
        );

        if (result.rowCount === 0) {
            res.status(404).json({ success: false, message: "Testimonial not found." });
            return;
        }

        res.status(200).json({
            success: true,
            message: "Testimonial updated. It will be reviewed again before it is shown publicly.",
            testimonial: result.rows[0]
        });
    }));

    router.delete("/api/account/testimonials/:id", requireUser, handle(async (req, res) => {
        const id = req.params.id;

        if (!isId(id)) {
            res.status(400).json({ success: false, message: "Invalid testimonial." });
            return;
        }

        const result = await pool.query(
            `DELETE FROM testimonials WHERE id = $1 AND user_id = $2`,
            [id, req.session.userId]
        );

        if (result.rowCount === 0) {
            res.status(404).json({ success: false, message: "Testimonial not found." });
            return;
        }

        res.status(200).json({ success: true, message: "Testimonial deleted." });
    }));

    /* =========================================
       VISITOR: MESSAGES + CONTRIBUTIONS
       (only for verified email addresses, so nobody can read another
       person's history by registering with their address)
    ========================================= */

    async function verifiedEmail(req: Request, res: Response): Promise<string | null> {
        const result = await pool.query(
            `SELECT email, email_verified_at FROM users WHERE id = $1`,
            [req.session.userId]
        );

        const user = result.rows[0];

        if (!user?.email_verified_at) {
            res.status(403).json({
                success: false,
                code: "EMAIL_NOT_VERIFIED",
                message: "Please verify your email address to view this."
            });
            return null;
        }

        return user.email as string;
    }

    router.get("/api/account/messages", requireUser, handle(async (req, res) => {
        const email = await verifiedEmail(req, res);
        if (!email) return;

        const messages = await pool.query(
            `SELECT id, subject, message, status, created_at
             FROM contact_messages
             WHERE LOWER(email) = LOWER($1)
             ORDER BY created_at DESC
             LIMIT 50`,
            [email]
        );

        const ids = messages.rows.map((row) => String(row.id));
        const repliesByMessage: Record<string, any[]> = {};

        if (ids.length > 0) {
            const replies = await pool.query(
                `SELECT message_id, subject, reply_body, sent_at, created_at
                 FROM message_replies
                 WHERE message_id = ANY($1::bigint[])
                   AND delivery_status IN ('sent', 'delivered', 'delivery_delayed')
                 ORDER BY created_at ASC`,
                [ids]
            );

            for (const reply of replies.rows) {
                const key = String(reply.message_id);
                (repliesByMessage[key] ||= []).push({
                    subject: reply.subject,
                    body: reply.reply_body,
                    sent_at: reply.sent_at ?? reply.created_at
                });
            }
        }

        res.status(200).json({
            success: true,
            messages: messages.rows.map((row) => ({
                ...row,
                replies: repliesByMessage[String(row.id)] ?? []
            }))
        });
    }));

    router.get("/api/account/contributions", requireUser, handle(async (req, res) => {
        const email = await verifiedEmail(req, res);
        if (!email) return;

        const result = await pool.query(
            `SELECT reference, amount_kes, currency, payment_provider, status,
                    mpesa_receipt_number, created_at, paid_at
             FROM coffee_payments
             WHERE LOWER(customer_email) = LOWER($1)
             ORDER BY created_at DESC
             LIMIT 50`,
            [email]
        );

        res.status(200).json({ success: true, contributions: result.rows });
    }));

    /* =========================================
       VISITOR: SECURITY
    ========================================= */

    router.post("/api/account/logout-others", requireUser, handle(async (req, res) => {
        const result = await pool.query(
            `DELETE FROM user_sessions
             WHERE sess ->> 'userId' = $1 AND sid <> $2`,
            [String(req.session.userId), req.sessionID]
        );

        res.status(200).json({
            success: true,
            message: result.rowCount
                ? `Signed out of ${result.rowCount} other device(s).`
                : "No other devices were signed in."
        });
    }));

    router.delete(
        "/api/account",
        sensitiveActionLimiter,
        requireUser,
        handle(async (req, res) => {
            const password = req.body?.password;

            if (typeof password !== "string" || !password) {
                res.status(400).json({
                    success: false,
                    message: "Please enter your password to delete your account."
                });
                return;
            }

            const userResult = await pool.query(
                "SELECT password_hash FROM users WHERE id = $1 AND role = 'user'",
                [req.session.userId]
            );

            const hash = userResult.rows[0]?.password_hash;

            if (!hash || !(await bcrypt.compare(password, hash))) {
                res.status(401).json({
                    success: false,
                    message: "Your password is incorrect."
                });
                return;
            }

            const userId = req.session.userId;
            const client = await pool.connect();

            try {
                await client.query("BEGIN");
                await client.query("DELETE FROM testimonials WHERE user_id = $1", [userId]);
                await client.query("DELETE FROM password_reset_tokens WHERE user_id = $1", [userId]);
                await client.query("DELETE FROM email_verification_tokens WHERE user_id = $1", [userId]);
                await client.query(
                    "DELETE FROM user_sessions WHERE sess ->> 'userId' = $1",
                    [String(userId)]
                );
                await client.query("DELETE FROM users WHERE id = $1 AND role = 'user'", [userId]);
                await client.query("COMMIT");
            } catch (error) {
                await client.query("ROLLBACK").catch(() => undefined);
                throw error;
            } finally {
                client.release();
            }

            res.clearCookie("msw.sid");
            res.status(200).json({
                success: true,
                message: "Your account has been deleted."
            });
        })
    );

    return router;
}
