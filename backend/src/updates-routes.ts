import { Router, Request, Response, RequestHandler } from "express";
import multer, { MulterError } from "multer";
import rateLimit from "express-rate-limit";
import sharp from "sharp";
import { constants as fsConstants } from "node:fs";
import { copyFile, mkdir, open, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { PoolClient } from "pg";
import { pool } from "./db";
import { requireAdmin, requirePermission } from "./auth";

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const MAX_CONTENT_LENGTH = 12000;
const MEDIA_DIRECTORY = path.resolve(process.cwd(), "..", "assets", "updates");
const UPLOAD_DIRECTORY = path.resolve(process.cwd(), ".tmp", "homepage-updates");
const MEDIA_URL_PATTERN =
    /^\/assets\/updates\/update-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:webp|mp4|webm)$/i;

class UpdatesInputError extends Error {}

type StoredMedia = {
    url: string;
    type: "image" | "video";
};

type UpdatesHandler = (req: Request, res: Response) => Promise<void>;

async function removeTemporaryUpload(file: Express.Multer.File | undefined): Promise<void> {
    if (!file?.path) return;
    if (path.dirname(file.path) !== UPLOAD_DIRECTORY) {
        console.error("Skipped cleanup for an unexpected temporary upload path.");
        return;
    }

    try {
        await unlink(file.path);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
            console.error("Could not remove a temporary homepage media upload:", error);
        }
    }
}

function handleAsync(handler: UpdatesHandler): RequestHandler {
    return (req, res) => {
        void handler(req, res).catch(async error => {
            await removeTemporaryUpload(req.file);
            if (error instanceof UpdatesInputError) {
                res.status(400).json({ success: false, message: error.message });
                return;
            }

            console.error(`Homepage updates request failed (${req.method} ${req.path}):`, error);
            if (!res.headersSent) {
                res.status(500).json({
                    success: false,
                    message: "The homepage update could not be loaded or saved."
                });
            }
        });
    };
}

const mediaUpload = multer({
    storage: multer.diskStorage({
        destination: (_req, _file, callback) => {
            void mkdir(UPLOAD_DIRECTORY, { recursive: true })
                .then(() => callback(null, UPLOAD_DIRECTORY))
                .catch(error => callback(
                    error instanceof Error ? error : new Error("Could not prepare temporary upload storage."),
                    ""
                ));
        },
        filename: (_req, _file, callback) => {
            callback(null, `incoming-${randomUUID()}.upload`);
        }
    }),
    fileFilter: (_req, file, callback) => {
        const allowedTypes = [
            "image/png",
            "image/jpeg",
            "image/webp",
            "video/mp4",
            "video/webm"
        ];
        if (!allowedTypes.includes(file.mimetype)) {
            callback(new UpdatesInputError(
                "Choose a PNG, JPEG, or WebP image, or an MP4 or WebM video."
            ));
            return;
        }
        callback(null, true);
    },
    limits: {
        fileSize: MAX_VIDEO_BYTES,
        files: 1,
        fields: 4,
        fieldSize: 50000
    }
});

const handleMediaUpload: RequestHandler = (req, res, next) => {
    mediaUpload.single("media")(req, res, error => {
        if (!error) {
            next();
            return;
        }

        const tooLarge = error instanceof MulterError &&
            (error.code === "LIMIT_FILE_SIZE" || error.code === "LIMIT_FIELD_VALUE");
        const isInputError = error instanceof UpdatesInputError;
        res.status(tooLarge ? 413 : 400).json({
            success: false,
            message: isInputError
                ? error.message
                : tooLarge
                ? "The video must be 50 MB or smaller and the update text must be within its limit."
                : "A single update media file could not be received."
        });
    });
};

function validateUpdateFields(body: unknown): {
    title: string;
    content: string;
    published: boolean;
    removeMedia: boolean;
} {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new UpdatesInputError("Update details must be provided.");
    }

    const fields = body as Record<string, unknown>;
    const title = typeof fields.title === "string"
        ? fields.title.trim().replace(/\s+/g, " ")
        : "";
    const content = typeof fields.content === "string"
        ? fields.content.trim()
        : "";

    if (title.length < 1 || title.length > 160) {
        throw new UpdatesInputError("The title must contain between 1 and 160 characters.");
    }

    if (content.length < 1 || content.length > MAX_CONTENT_LENGTH) {
        throw new UpdatesInputError(
            `Update text must contain between 1 and ${MAX_CONTENT_LENGTH} characters.`
        );
    }

    if (fields.published !== "true" && fields.published !== "false") {
        throw new UpdatesInputError("Choose whether the update should be published.");
    }

    if (
        fields.removeMedia !== undefined &&
        fields.removeMedia !== "true" &&
        fields.removeMedia !== "false"
    ) {
        throw new UpdatesInputError("The media removal value is invalid.");
    }

    return {
        title,
        content,
        published: fields.published === "true",
        removeMedia: fields.removeMedia === "true"
    };
}

function isMp4(buffer: Buffer): boolean {
    return buffer.length >= 12 && buffer.toString("ascii", 4, 8) === "ftyp";
}

function isWebm(buffer: Buffer): boolean {
    return buffer.length >= 4 &&
        buffer[0] === 0x1a &&
        buffer[1] === 0x45 &&
        buffer[2] === 0xdf &&
        buffer[3] === 0xa3;
}

async function storeMedia(file: Express.Multer.File): Promise<StoredMedia> {
    try {
        if (file.mimetype === "video/mp4" || file.mimetype === "video/webm") {
            const fileHandle = await open(file.path, "r");
            let signature: Buffer;
            try {
                signature = Buffer.alloc(12);
                const { bytesRead } = await fileHandle.read(signature, 0, signature.length, 0);
                signature = signature.subarray(0, bytesRead);
            } finally {
                await fileHandle.close();
            }

            const isMp4Upload = file.mimetype === "video/mp4" && isMp4(signature);
            const isWebmUpload = file.mimetype === "video/webm" && isWebm(signature);
            if (!isMp4Upload && !isWebmUpload) {
                throw new UpdatesInputError(
                    "The uploaded file does not match a supported video format."
                );
            }

            const extension = isMp4Upload ? "mp4" : "webm";
            const filename = `update-${randomUUID()}.${extension}`;
            await mkdir(MEDIA_DIRECTORY, { recursive: true });
            await copyFile(
                file.path,
                path.join(MEDIA_DIRECTORY, filename),
                fsConstants.COPYFILE_EXCL
            );
            return {
                url: `/assets/updates/${filename}`,
                type: "video"
            };
        }

        const buffer = await readFile(file.path);
        let data: Buffer;
        let extension: string;

        if (["image/png", "image/jpeg", "image/webp"].includes(file.mimetype)) {
            if (file.size > MAX_IMAGE_BYTES) {
                throw new UpdatesInputError("Images must be 8 MB or smaller.");
            }

            let metadata: sharp.Metadata;
            try {
                metadata = await sharp(buffer, {
                    limitInputPixels: 20_000_000
                }).metadata();
            } catch {
                throw new UpdatesInputError("The uploaded image is not readable.");
            }

            if (
                !["png", "jpeg", "webp"].includes(metadata.format || "") ||
                !metadata.width ||
                !metadata.height ||
                metadata.width > 4000 ||
                metadata.height > 4000 ||
                metadata.width * metadata.height > 20_000_000
            ) {
                throw new UpdatesInputError(
                    "Images must be PNG, JPEG, or WebP and no larger than 4000 by 4000 pixels."
                );
            }

            data = await sharp(buffer, { limitInputPixels: 20_000_000 })
                .rotate()
                .resize(1600, 1200, { fit: "inside", withoutEnlargement: true })
                .webp({ quality: 84 })
                .toBuffer();
            extension = "webp";
        } else {
            throw new UpdatesInputError(
                "The uploaded file does not match a supported image or video format."
            );
        }

        const filename = `update-${randomUUID()}.${extension}`;
        await mkdir(MEDIA_DIRECTORY, { recursive: true });
        await writeFile(path.join(MEDIA_DIRECTORY, filename), data, { flag: "wx" });

        return {
            url: `/assets/updates/${filename}`,
            type: "image"
        };
    } finally {
        await removeTemporaryUpload(file);
    }
}

async function removeStoredMedia(mediaUrl: unknown): Promise<void> {
    if (typeof mediaUrl !== "string" || mediaUrl === "") return;
    if (!MEDIA_URL_PATTERN.test(mediaUrl)) {
        console.error("Skipped cleanup for an invalid homepage update media path.");
        return;
    }

    try {
        await unlink(path.join(MEDIA_DIRECTORY, path.basename(mediaUrl)));
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
            console.error("Could not remove a homepage update media file:", error);
        }
    }
}

export function createUpdatesRouter(): Router {
    const router = Router();
    const writeLimiter = rateLimit({
        windowMs: 60 * 1000,
        limit: 30,
        standardHeaders: "draft-8",
        legacyHeaders: false,
        message: { success: false, message: "Too many update requests. Please slow down." }
    });
    const uploadLimiter = rateLimit({
        windowMs: 10 * 60 * 1000,
        limit: 6,
        standardHeaders: "draft-8",
        legacyHeaders: false,
        message: { success: false, message: "Too many media uploads. Please try again later." }
    });
    const limitMediaUploads: RequestHandler = (req, res, next) => {
        if (!req.file) {
            next();
            return;
        }

        const cleanup = () => {
            void removeTemporaryUpload(req.file);
        };
        res.once("finish", cleanup);
        res.once("close", cleanup);
        uploadLimiter(req, res, next);
    };

    router.get("/api/updates", handleAsync(async (_req, res) => {
        const result = await pool.query(
            `SELECT id, title, content, media_url, media_type, published_at
             FROM homepage_updates
             WHERE is_published = TRUE
             ORDER BY published_at DESC NULLS LAST, id DESC
             LIMIT 30`
        );
        res.setHeader("Cache-Control", "no-store");
        res.json({ success: true, updates: result.rows });
    }));

    router.get(
        "/api/admin/updates",
        requireAdmin,
        requirePermission("manage_updates"),
        handleAsync(async (_req, res) => {
            const result = await pool.query(
                `SELECT id, title, content, media_url, media_type, is_published,
                        created_at, updated_at, published_at
                 FROM homepage_updates
                 ORDER BY updated_at DESC, id DESC`
            );
            res.setHeader("Cache-Control", "no-store");
            res.json({ success: true, updates: result.rows });
        })
    );

    router.post(
        "/api/admin/updates",
        requireAdmin,
        requirePermission("manage_updates"),
        writeLimiter,
        handleMediaUpload,
        limitMediaUploads,
        handleAsync(async (req, res) => {
            const fields = validateUpdateFields(req.body);
            const media = req.file ? await storeMedia(req.file) : null;

            try {
                const result = await pool.query(
                    `INSERT INTO homepage_updates
                        (title, content, media_url, media_type, is_published,
                         created_by, published_at)
                     VALUES ($1, $2, $3, $4, $5, $6,
                             CASE WHEN $5 THEN NOW() ELSE NULL END)
                     RETURNING id, title, content, media_url, media_type,
                               is_published, created_at, updated_at, published_at`,
                    [
                        fields.title,
                        fields.content,
                        media?.url ?? null,
                        media?.type ?? null,
                        fields.published,
                        req.session.userId
                    ]
                );
                res.status(201).json({
                    success: true,
                    message: fields.published ? "Update published." : "Draft saved.",
                    update: result.rows[0]
                });
            } catch (error) {
                if (media) await removeStoredMedia(media.url);
                throw error;
            }
        })
    );

    router.put(
        "/api/admin/updates/:id",
        requireAdmin,
        requirePermission("manage_updates"),
        writeLimiter,
        handleMediaUpload,
        limitMediaUploads,
        handleAsync(async (req, res) => {
            const updateId = typeof req.params.id === "string" ? req.params.id : "";
            if (!/^[1-9]\d{0,17}$/.test(updateId)) {
                await removeTemporaryUpload(req.file);
                res.status(400).json({ success: false, message: "Invalid update ID." });
                return;
            }

            const fields = validateUpdateFields(req.body);
            if (req.file && fields.removeMedia) {
                throw new UpdatesInputError("Choose a new media file or remove the current one, not both.");
            }

            const media = req.file ? await storeMedia(req.file) : null;
            let client: PoolClient | null = null;
            let previousMediaUrl: string | null = null;

            try {
                client = await pool.connect();
                await client.query("BEGIN");
                const existing = await client.query(
                    `SELECT media_url, is_published
                     FROM homepage_updates
                     WHERE id = $1
                     FOR UPDATE`,
                    [updateId]
                );

                if (existing.rowCount === 0) {
                    await client.query("ROLLBACK");
                    if (media) await removeStoredMedia(media.url);
                    res.status(404).json({ success: false, message: "Update not found." });
                    return;
                }

                const current = existing.rows[0];
                const replaceMedia = Boolean(media) || fields.removeMedia;
                previousMediaUrl = replaceMedia ? current.media_url : null;

                const result = await client.query(
                    `UPDATE homepage_updates
                     SET title = $2,
                         content = $3,
                         media_url = CASE WHEN $4 THEN $5 ELSE media_url END,
                         media_type = CASE WHEN $4 THEN $6 ELSE media_type END,
                         is_published = $7,
                         published_at = CASE
                             WHEN $7 THEN CASE
                                 WHEN is_published THEN published_at
                                 ELSE NOW()
                             END
                             ELSE NULL
                         END,
                         updated_at = NOW()
                     WHERE id = $1
                     RETURNING id, title, content, media_url, media_type,
                               is_published, created_at, updated_at, published_at`,
                    [
                        updateId,
                        fields.title,
                        fields.content,
                        replaceMedia,
                        media?.url ?? null,
                        media?.type ?? null,
                        fields.published
                    ]
                );

                await client.query("COMMIT");
                if (previousMediaUrl) await removeStoredMedia(previousMediaUrl);
                res.json({
                    success: true,
                    message: fields.published ? "Update saved and published." : "Update saved as a draft.",
                    update: result.rows[0]
                });
            } catch (error) {
                if (client) await client.query("ROLLBACK");
                if (media) await removeStoredMedia(media.url);
                throw error;
            } finally {
                client?.release();
            }
        })
    );

    router.delete(
        "/api/admin/updates/:id",
        requireAdmin,
        requirePermission("manage_updates"),
        writeLimiter,
        handleAsync(async (req, res) => {
            const updateId = typeof req.params.id === "string" ? req.params.id : "";
            if (!/^[1-9]\d{0,17}$/.test(updateId)) {
                res.status(400).json({ success: false, message: "Invalid update ID." });
                return;
            }

            const result = await pool.query(
                `DELETE FROM homepage_updates
                 WHERE id = $1
                 RETURNING media_url`,
                [updateId]
            );

            if (result.rowCount === 0) {
                res.status(404).json({ success: false, message: "Update not found." });
                return;
            }

            await removeStoredMedia(result.rows[0].media_url);
            res.json({ success: true, message: "Update deleted." });
        })
    );

    return router;
}
