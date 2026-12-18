import { Router, Request, Response, RequestHandler } from "express";
import multer, { MulterError } from "multer";
import sharp from "sharp";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { pool } from "./db";
import { requireAdmin, requireSuperAdmin } from "./auth";

const SOCIAL_PLATFORMS = ["facebook", "x", "tiktok", "linkedin"] as const;
const HOMEPAGE_SECTIONS = [
    "about",
    "services",
    "pricing",
    "testimonials",
    "updates",
    "contact",
    "account",
    "support",
    "social"
] as const;

type SocialPlatform = typeof SOCIAL_PLATFORMS[number];
type HomepageSection = typeof HOMEPAGE_SECTIONS[number];
type SiteSettings = {
    socialLinks: Record<SocialPlatform, string>;
    logoUrl: string | null;
    mapLocation: string;
    homepageSections: Record<HomepageSection, boolean>;
};
type SiteSettingsPatch = {
    socialLinks?: Partial<SiteSettings["socialLinks"]>;
    logoUrl?: string | null;
    mapLocation?: string;
    homepageSections?: Partial<SiteSettings["homepageSections"]>;
};

const DEFAULT_SETTINGS: SiteSettings = {
    socialLinks: {
        facebook: "https://www.facebook.com/profile.php?id=100092368886156",
        x: "https://x.com/Bright5447",
        tiktok: "https://www.tiktok.com/@stomine7?is_from_webapp=1&sender_device=pc",
        linkedin: "https://www.linkedin.com/in/mark-stomine-7899bb2a3"
    },
    logoUrl: null,
    mapLocation: "Uganda Road, Kisumu Street, Eldoret, Kenya",
    homepageSections: {
        about: true,
        services: true,
        pricing: true,
        testimonials: true,
        updates: true,
        contact: true,
        account: true,
        support: true,
        social: true
    }
};

class SettingsInputError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeHttpUrl(value: unknown, fallback: string): string {
    if (typeof value !== "string") return fallback;
    if (value.trim() === "") return "";

    try {
        const url = new URL(value);
        return ["http:", "https:"].includes(url.protocol) ? url.href : fallback;
    } catch {
        return fallback;
    }
}

function normalizeSettings(value: unknown): SiteSettings {
    const stored = isRecord(value) ? value : {};
    const storedLinks = isRecord(stored.socialLinks) ? stored.socialLinks : {};
    const storedSections = isRecord(stored.homepageSections)
        ? stored.homepageSections
        : {};
    const socialLinks = { ...DEFAULT_SETTINGS.socialLinks };
    const homepageSections = { ...DEFAULT_SETTINGS.homepageSections };

    SOCIAL_PLATFORMS.forEach(platform => {
        socialLinks[platform] = normalizeHttpUrl(
            storedLinks[platform],
            DEFAULT_SETTINGS.socialLinks[platform]
        );
    });

    HOMEPAGE_SECTIONS.forEach(section => {
        if (typeof storedSections[section] === "boolean") {
            homepageSections[section] = storedSections[section] as boolean;
        }
    });

    const logoUrl = typeof stored.logoUrl === "string" &&
        /^\/assets\/site-settings\/site-logo-[a-f0-9-]+\.webp$/.test(stored.logoUrl)
        ? stored.logoUrl
        : null;

    return {
        socialLinks,
        logoUrl,
        mapLocation: typeof stored.mapLocation === "string" &&
            stored.mapLocation.trim() !== ""
            ? stored.mapLocation.trim().slice(0, 300)
            : DEFAULT_SETTINGS.mapLocation,
        homepageSections
    };
}

function validateSettingsPatch(value: unknown): SiteSettingsPatch {
    if (!isRecord(value)) {
        throw new SettingsInputError("Settings data must be an object.");
    }

    const allowedKeys = ["socialLinks", "mapLocation", "homepageSections"];
    if (Object.keys(value).some(key => !allowedKeys.includes(key))) {
        throw new SettingsInputError("The settings request contains an unsupported field.");
    }

    const patch: SiteSettingsPatch = {};

    if (Object.hasOwn(value, "socialLinks")) {
        if (!isRecord(value.socialLinks)) {
            throw new SettingsInputError("Social links must be provided as an object.");
        }

        const links: Partial<SiteSettings["socialLinks"]> = {};
        for (const [platform, link] of Object.entries(value.socialLinks)) {
            if (!SOCIAL_PLATFORMS.includes(platform as SocialPlatform)) {
                throw new SettingsInputError("An unsupported social platform was provided.");
            }

            if (typeof link !== "string" || link.length > 2048) {
                throw new SettingsInputError("Social links must be valid HTTP or HTTPS URLs.");
            }

            const trimmed = link.trim();
            if (trimmed !== "") {
                let url: URL;
                try {
                    url = new URL(trimmed);
                } catch {
                    throw new SettingsInputError("Social links must be valid HTTP or HTTPS URLs.");
                }

                if (!["http:", "https:"].includes(url.protocol)) {
                    throw new SettingsInputError("Social links must use HTTP or HTTPS.");
                }
            }

            links[platform as SocialPlatform] = trimmed;
        }

        patch.socialLinks = links;
    }

    if (Object.hasOwn(value, "mapLocation")) {
        if (
            typeof value.mapLocation !== "string" ||
            value.mapLocation.trim() === "" ||
            value.mapLocation.trim().length > 300
        ) {
            throw new SettingsInputError("Enter a map location of 1 to 300 characters.");
        }

        patch.mapLocation = value.mapLocation.trim();
    }

    if (Object.hasOwn(value, "homepageSections")) {
        if (!isRecord(value.homepageSections)) {
            throw new SettingsInputError("Homepage visibility settings must be an object.");
        }

        const sections: Partial<SiteSettings["homepageSections"]> = {};
        for (const [section, visible] of Object.entries(value.homepageSections)) {
            if (!HOMEPAGE_SECTIONS.includes(section as HomepageSection)) {
                throw new SettingsInputError("An unsupported homepage section was provided.");
            }

            if (typeof visible !== "boolean") {
                throw new SettingsInputError("Homepage visibility values must be true or false.");
            }

            sections[section as HomepageSection] = visible;
        }

        patch.homepageSections = sections;
    }

    if (Object.keys(patch).length === 0) {
        throw new SettingsInputError("Provide at least one site setting to update.");
    }

    return patch;
}

async function updateSettings(
    patch: SiteSettingsPatch
): Promise<SiteSettings> {
    const client = await pool.connect();

    try {
        await client.query("BEGIN");
        const selected = await client.query(
            "SELECT settings FROM public_site_settings WHERE id = 1 FOR UPDATE"
        );
        const current = normalizeSettings(selected.rows[0]?.settings);
        const next: SiteSettings = {
            ...current,
            ...patch,
            socialLinks: {
                ...current.socialLinks,
                ...patch.socialLinks
            },
            homepageSections: {
                ...current.homepageSections,
                ...patch.homepageSections
            }
        };

        await client.query(
            `INSERT INTO public_site_settings (id, settings, updated_at)
             VALUES (1, $1::jsonb, NOW())
             ON CONFLICT (id) DO UPDATE
             SET settings = EXCLUDED.settings, updated_at = NOW()`,
            [JSON.stringify(next)]
        );
        await client.query("COMMIT");
        return next;
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

async function readSettings(): Promise<SiteSettings> {
    const result = await pool.query(
        "SELECT settings FROM public_site_settings WHERE id = 1"
    );

    return normalizeSettings(result.rows[0]?.settings);
}

export async function getPublicSiteLogoPath(): Promise<string | null> {
    const settings = await readSettings();
    return settings.logoUrl;
}

type AsyncHandler = (req: Request, res: Response) => Promise<void>;

function handleAsync(handler: AsyncHandler) {
    return async (req: Request, res: Response): Promise<void> => {
        try {
            await handler(req, res);
        } catch (error) {
            if (error instanceof SettingsInputError) {
                res.status(400).json({ success: false, message: error.message });
                return;
            }

            console.error(`Site settings request failed (${req.method} ${req.path}):`, error);
            if (!res.headersSent) {
                res.status(500).json({
                    success: false,
                    message: "Site settings could not be loaded or saved."
                });
            }
        }
    };
}

const logoUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 4 * 1024 * 1024, files: 1 }
});

const handleLogoUpload: RequestHandler = (req, res, next) => {
    logoUpload.single("logo")(req, res, error => {
        if (!error) {
            next();
            return;
        }

        const status = error instanceof MulterError &&
            error.code === "LIMIT_FILE_SIZE"
            ? 413
            : 400;

        res.status(status).json({
            success: false,
            message: status === 413
                ? "The logo file must be 4 MB or smaller."
                : "A single logo image could not be received."
        });
    });
};

export function createSiteSettingsRouter(): Router {
    const router = Router();

    router.get("/api/site-settings", handleAsync(async (_req, res) => {
        const settings = await readSettings();
        res.setHeader("Cache-Control", "no-store");
        res.json({ success: true, settings });
    }));

    router.get(
        "/api/admin/site-settings",
        requireAdmin,
        requireSuperAdmin,
        handleAsync(async (_req, res) => {
            const settings = await readSettings();
            res.setHeader("Cache-Control", "no-store");
            res.json({ success: true, settings });
        })
    );

    router.put(
        "/api/admin/site-settings",
        requireAdmin,
        requireSuperAdmin,
        handleAsync(async (req, res) => {
            const patch = validateSettingsPatch(req.body);
            const settings = await updateSettings(patch);
            res.json({
                success: true,
                message: "Website settings saved.",
                settings
            });
        })
    );

    router.post(
        "/api/admin/site-settings/logo",
        requireAdmin,
        requireSuperAdmin,
        handleLogoUpload,
        handleAsync(async (req, res) => {
            if (!req.file) {
                throw new SettingsInputError("Choose a PNG, JPEG, or WebP logo to upload.");
            }

            if (!["image/png", "image/jpeg", "image/webp"].includes(req.file.mimetype)) {
                throw new SettingsInputError("Logo uploads must be PNG, JPEG, or WebP images.");
            }

            let metadata: sharp.Metadata;
            try {
                metadata = await sharp(req.file.buffer, {
                    limitInputPixels: 16_000_000
                }).metadata();
            } catch {
                throw new SettingsInputError("The uploaded file is not a readable image.");
            }

            if (
                !["png", "jpeg", "webp"].includes(metadata.format || "") ||
                !metadata.width ||
                !metadata.height ||
                metadata.width > 4000 ||
                metadata.height > 4000
            ) {
                throw new SettingsInputError(
                    "Upload a PNG, JPEG, or WebP logo no larger than 4000 by 4000 pixels."
                );
            }

            const directory = path.resolve(
                process.cwd(),
                "..",
                "assets",
                "site-settings"
            );
            const filename = `site-logo-${randomUUID()}.webp`;
            const filePath = path.join(directory, filename);
            const publicUrl = `/assets/site-settings/${filename}`;

            await mkdir(directory, { recursive: true });
            const output = await sharp(req.file.buffer, {
                limitInputPixels: 16_000_000
            })
                .rotate()
                .resize(1200, 1200, { fit: "inside", withoutEnlargement: true })
                .webp({ quality: 88 })
                .toBuffer();

            await writeFile(filePath, output, { flag: "wx" });

            try {
                const settings = await updateSettings({ logoUrl: publicUrl });
                res.json({
                    success: true,
                    message: "Website logo uploaded and published.",
                    settings
                });
            } catch (error) {
                await unlink(filePath).catch(cleanupError => {
                    console.error("Could not remove an unreferenced logo upload:", cleanupError);
                });
                throw error;
            }
        })
    );

    router.delete(
        "/api/admin/site-settings/logo",
        requireAdmin,
        requireSuperAdmin,
        handleAsync(async (_req, res) => {
            const settings = await updateSettings({ logoUrl: null });
            res.json({
                success: true,
                message: "The placeholder website logo has been restored.",
                settings
            });
        })
    );

    return router;
}
