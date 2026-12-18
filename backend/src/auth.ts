import { Request, Response, NextFunction } from "express";
import { pool } from "./db";

// =========================================
// ADMINISTRATOR PERMISSION TYPES
// =========================================

export type AdminPermission =
    | "manage_messages"
    | "manage_users"
    | "manage_testimonials"
    | "manage_contributions"
    | "manage_services"
    | "manage_updates"
    | "view_analytics";

export type AdminAccess = {
    admin_type: "super_admin" | "delegated";
    permissions: string[];
};

// Always retrieve administrator classification and permissions
// from the database. Never trust browser-submitted permissions.
export async function getAdminAccess(
    userId: number | string
): Promise<AdminAccess | null> {
    const result = await pool.query(
        `SELECT
            aa.admin_type,
            COALESCE(
                ARRAY_AGG(ap.permission_key)
                    FILTER (WHERE ap.permission_key IS NOT NULL),
                ARRAY[]::text[]
            ) AS permissions
         FROM admin_accounts aa
         LEFT JOIN admin_permissions ap
            ON ap.user_id = aa.user_id
         WHERE aa.user_id = $1
         GROUP BY aa.user_id, aa.admin_type`,
        [userId]
    );

    return result.rows[0] ?? null;
}


// =========================================
// ADMINISTRATOR AUTHENTICATION
// =========================================

export async function requireAdmin(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const userId = req.session.userId;

        if (!userId) {
            res.status(401).json({
                success: false,
                message: "Authentication required. Please log in."
            });
            return;
        }

        const result = await pool.query(
            `SELECT id, full_name, email, role, status
             FROM users
             WHERE id = $1`,
            [userId]
        );

        const row = result.rows[0];

        if (!row || row.status !== "active") {
            req.session.destroy(() => {});

            res.status(401).json({
                success: false,
                message: "Your session is no longer valid. Please log in again."
            });
            return;
        }

        if (row.role !== "admin") {
            res.status(403).json({
                success: false,
                message: "Administrator access denied."
            });
            return;
        }

        next();

    } catch (error) {
        console.error("Administrator authentication error:", error);

        res.status(500).json({
            success: false,
            message: "Unable to verify administrator access."
        });
    }
}


// =========================================
// SUPER ADMIN AUTHORIZATION
// =========================================

export async function requireSuperAdmin(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const userId = req.session.userId;

        if (!userId) {
            res.status(401).json({
                success: false,
                message: "Authentication required. Please log in."
            });
            return;
        }

        const access = await getAdminAccess(userId);

        if (!access || access.admin_type !== "super_admin") {
            res.status(403).json({
                success: false,
                message: "Super Administrator access required."
            });
            return;
        }

        next();

    } catch (error) {
        console.error("Super Administrator authorization error:", error);

        res.status(500).json({
            success: false,
            message: "Unable to verify Super Administrator access."
        });
    }
}


// =========================================
// DELEGATED ADMIN PERMISSION AUTHORIZATION
// =========================================

export function requirePermission(
    permission: AdminPermission
) {
    return async (
        req: Request,
        res: Response,
        next: NextFunction
    ): Promise<void> => {
        try {
            const userId = req.session.userId;

            if (!userId) {
                res.status(401).json({
                    success: false,
                    message: "Authentication required. Please log in."
                });
                return;
            }

            const account = await pool.query(
    `SELECT role, status
     FROM users
     WHERE id = $1`,
    [userId]
);

const user = account.rows[0];

if (!user || user.status !== "active") {
    req.session.destroy(() => {});

    res.status(401).json({
        success: false,
        message: "Your session is no longer valid. Please log in again."
    });
    return;
}

if (user.role !== "admin") {
    res.status(403).json({
        success: false,
        message: "Administrator access denied."
    });
    return;
}

const access = await getAdminAccess(userId);

if (!access) {
                res.status(403).json({
                    success: false,
                    message: "Administrator classification not found."
                });
                return;
            }

            // Super Admin automatically has every administrative permission.
            if (access.admin_type === "super_admin") {
                next();
                return;
            }

            if (!access.permissions.includes(permission)) {
                res.status(403).json({
                    success: false,
                    message: "You do not have permission to perform this action."
                });
                return;
            }

            next();

        } catch (error) {
            console.error("Administrator permission verification error:", error);

            res.status(500).json({
                success: false,
                message: "Unable to verify administrator permissions."
            });
        }
    };
}


// =========================================
// REGISTERED USER AUTHORIZATION
// =========================================

export async function requireUser(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const userId = req.session.userId;

        if (!userId) {
            res.status(401).json({
                success: false,
                message: "Please log in to access this resource."
            });
            return;
        }

        const result = await pool.query(
            `SELECT id, full_name, email, role, status
             FROM users
             WHERE id = $1`,
            [userId]
        );

        const row = result.rows[0];

        if (!row || row.status !== "active") {
            req.session.destroy(() => {});

            res.status(401).json({
                success: false,
                message: "Your session is no longer valid. Please log in again."
            });
            return;
        }

        if (row.role !== "user") {
            res.status(403).json({
                success: false,
                message: "Active registered user access required."
            });
            return;
        }

        next();

    } catch (error) {
        console.error("User authentication error:", error);

        res.status(500).json({
            success: false,
            message: "Unable to verify user access."
        });
    }
}
