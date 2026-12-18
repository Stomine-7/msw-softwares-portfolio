
import { Router, Request, Response } from "express";
import { PoolClient } from "pg";
import { pool } from "./db";
import { requireAdmin, requireSuperAdmin } from "./auth";

import { randomUUID } from "node:crypto";
import { mkdir, writeFile, unlink, readFile } from "node:fs/promises";
import path from "node:path";
import multer from "multer";
import sharp from "sharp";
import { rateLimit } from "express-rate-limit";
import * as yauzl from "yauzl";

const router = Router();
// All Chat endpoints require an active administrator.
router.use("/api/chat", requireAdmin);
 // Private storage: outside all public static directories.
const PROFILE_PICTURE_DIRECTORY = path.resolve(
    process.cwd(),
    "..",
    "private-uploads",
    "chat-profile-pictures"
);
// Group pictures are stored separately from administrator profile pictures.
const GROUP_PICTURE_DIRECTORY = path.resolve(
    process.cwd(),
    "..",
    "private-uploads",
    "chat-group-pictures"
);
// Chat attachments are stored outside public static directories.
const CHAT_ATTACHMENT_DIRECTORY = path.resolve(
    process.cwd(),
    "..",
    "private-uploads",
    "chat-attachments"
);

const MAX_CHAT_ATTACHMENT_SIZE = 25 * 1024 * 1024;
const MAX_CHAT_ATTACHMENT_COUNT = 5;
const MAX_CHAT_ATTACHMENT_TOTAL_SIZE = 50 * 1024 * 1024;

const chatAttachmentUpload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: MAX_CHAT_ATTACHMENT_SIZE,
        files: MAX_CHAT_ATTACHMENT_COUNT,
        fields: 1,
        fieldSize: 5000
    }
});
const chatAttachmentRateLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
        success: false,
        message: "Too many attachment messages. Please try again later."
    }
});
const chatPresenceRateLimit = rateLimit({
    windowMs: 60 * 1000,
    limit: 30,
    keyGenerator: req => `admin:${currentUserId(req)}`,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
        success: false,
        message: "Too many presence updates. Please try again later."
    }
});

const MAX_PROFILE_PICTURE_SIZE = 2 * 1024 * 1024;

const profilePictureUpload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: MAX_PROFILE_PICTURE_SIZE,
        files: 1
    },
    fileFilter: (_req, file, callback) => {
        const allowedTypes = [
            "image/jpeg",
            "image/png",
            "image/webp"
        ];

        if (!allowedTypes.includes(file.mimetype)) {
            callback(new Error("Only JPEG, PNG and WebP images are allowed."));
            return;
        }

        callback(null, true);
    }
});

// Group pictures have separate upload limits and storage handling.
const MAX_GROUP_PICTURE_SIZE = 2 * 1024 * 1024;

const groupPictureUpload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: MAX_GROUP_PICTURE_SIZE,
        files: 1
    },
    fileFilter: (_req, file, callback) => {
        const allowedTypes = [
            "image/jpeg",
            "image/png",
            "image/webp"
        ];

        if (!allowedTypes.includes(file.mimetype)) {
            callback(new Error(
                "Only JPEG, PNG, and WebP group pictures are allowed."
            ));
            return;
        }

        callback(null, true);
    }
});


const validId = (value: unknown): value is string =>
    typeof value === "string" && /^[1-9]\d{0,18}$/.test(value);

const currentUserId = (req: Request): string =>
    String(req.session.userId);

async function isConversationMember(
    conversationId: string,
    userId: string
): Promise<boolean> {
    const result = await pool.query(
        `SELECT 1
         FROM chat_conversation_members
         WHERE conversation_id = $1
           AND user_id = $2
           AND left_at IS NULL`,
        [conversationId, userId]
    );

    return result.rowCount === 1;
}

async function rollback(client: PoolClient): Promise<void> {
    try {
        await client.query("ROLLBACK");
    } catch (error) {
        console.error("MSW Chat rollback failed:", error);
    }
}
// =========================================

// =========================================
type ChatAttachmentType = {
    extension: string;
    mimeType: string;
    previewable: boolean;
};

const CHAT_ATTACHMENT_TYPES: Record<string, ChatAttachmentType> = {
    ".jpg": { extension: ".jpg", mimeType: "image/jpeg", previewable: true },
    ".jpeg": { extension: ".jpeg", mimeType: "image/jpeg", previewable: true },
    ".png": { extension: ".png", mimeType: "image/png", previewable: true },
    ".webp": { extension: ".webp", mimeType: "image/webp", previewable: true },
    ".gif": { extension: ".gif", mimeType: "image/gif", previewable: true },
    ".mp4": { extension: ".mp4", mimeType: "video/mp4", previewable: true },
    ".webm": { extension: ".webm", mimeType: "video/webm", previewable: true },
    ".mp3": { extension: ".mp3", mimeType: "audio/mpeg", previewable: true },
    ".wav": { extension: ".wav", mimeType: "audio/wav", previewable: true },
    ".ogg": { extension: ".ogg", mimeType: "audio/ogg", previewable: true },
    ".pdf": { extension: ".pdf", mimeType: "application/pdf", previewable: true },
    ".docx": { extension: ".docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", previewable: false },
    ".xlsx": { extension: ".xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", previewable: false },
    ".pptx": { extension: ".pptx", mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", previewable: false },
    ".txt": { extension: ".txt", mimeType: "text/plain", previewable: false },
    ".csv": { extension: ".csv", mimeType: "text/csv", previewable: false }
};

function hasSignature(buffer: Buffer, signature: number[], offset = 0): boolean {
    return buffer.length >= offset + signature.length &&
        signature.every((byte, index) => buffer[offset + index] === byte);
}

function hasValidTextContent(buffer: Buffer): boolean {
    if (buffer.length === 0 || buffer.includes(0)) return false;

    const decoded = buffer.toString("utf8");

    return !decoded.includes("\uFFFD") &&
        !/[\u0001-\u0008\u000B\u000C\u000E-\u001F]/.test(decoded);
}

async function validateOfficePackage(
    buffer: Buffer,
    extension: string
): Promise<boolean> {
    let zipfile: yauzl.ZipFile | undefined;

    try {
        zipfile = await yauzl.fromBufferPromise(buffer, {
            lazyEntries: true,
            decodeStrings: true,
            validateEntrySizes: true,
            strictFileNames: true
        });

        const requiredEntries: Record<string, string> = {
            ".docx": "word/document.xml",
            ".xlsx": "xl/workbook.xml",
            ".pptx": "ppt/presentation.xml"
        };

        const names = new Set<string>();
        let contentTypesEntry: yauzl.Entry | undefined;
        let entryCount = 0;
        let totalExpandedSize = 0;

        for await (const entry of zipfile.eachEntry()) {
            entryCount++;

            if (entryCount > 2000 || entry.isEncrypted()) return false;

            const name = entry.fileName.replace(/\\/g, "/");

            if (
                name.startsWith("/") ||
                name.split("/").some(part => part === "..") ||
                name.includes("\0")
            ) {
                return false;
            }

            if (/vbaProject\.bin$/i.test(name)) return false;

            if (!name.endsWith("/")) {
                names.add(name);

                if (name === "[Content_Types].xml") {
                    contentTypesEntry = entry;
                }

                totalExpandedSize += entry.uncompressedSize;

                if (
                    !Number.isFinite(entry.uncompressedSize) ||
                    entry.uncompressedSize < 0 ||
                    totalExpandedSize > 100 * 1024 * 1024 ||
                    entry.uncompressedSize > 100 * 1024 * 1024
                ) {
                    return false;
                }

                if (entry.compressedSize === 0 && entry.uncompressedSize > 0) {
                    return false;
                }

                if (
                    entry.compressedSize > 0 &&
                    entry.uncompressedSize / entry.compressedSize > 100
                ) {
                    return false;
                }
            }
        }

        if (
            !contentTypesEntry ||
            !names.has("_rels/.rels") ||
            !names.has(requiredEntries[extension])
        ) {
            return false;
        }

        const contentTypesStream = await zipfile.openReadStreamPromise(contentTypesEntry);
        const contentTypeChunks: Buffer[] = [];
        let contentTypesSize = 0;

        for await (const chunk of contentTypesStream) {
            const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            contentTypesSize += part.length;

            if (contentTypesSize > 1024 * 1024) {
                contentTypesStream.destroy();
                return false;
            }

            contentTypeChunks.push(part);
        }

        const contentTypesXml = Buffer.concat(contentTypeChunks).toString("utf8");

        const expectedContentTypes: Record<string, string> = {
            ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml",
            ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
            ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"
        };

        const expectedPartNames: Record<string, string> = {
            ".docx": "/word/document.xml",
            ".xlsx": "/xl/workbook.xml",
            ".pptx": "/ppt/presentation.xml"
        };

        const overrides = contentTypesXml.match(/<Override\\b[^>]*>/g) || [];

        return overrides.some(tag => {
            const partName = tag.match(/\\bPartName=["']([^"']+)["']/i)?.[1];
            const contentType = tag.match(/\\bContentType=["']([^"']+)["']/i)?.[1];

            return partName === expectedPartNames[extension] &&
                contentType === expectedContentTypes[extension];
        });
    } catch {
        return false;
    } finally {
        zipfile?.close();
    }
}

async function validateChatAttachment(
    file: Express.Multer.File
): Promise<ChatAttachmentType | null> {
    const originalName = path.basename(file.originalname);
    const extension = path.extname(originalName).toLowerCase();
    const type = CHAT_ATTACHMENT_TYPES[extension];

    if (!type || file.mimetype.toLowerCase() !== type.mimeType) {
        return null;
    }

    const buffer = file.buffer;

    if (!buffer.length || buffer.length > MAX_CHAT_ATTACHMENT_SIZE) {
        return null;
    }

    if (
        extension === ".jpg" ||
        extension === ".jpeg" ||
        extension === ".png" ||
        extension === ".webp" ||
        extension === ".gif"
    ) {
        try {
            const image = sharp(buffer, {
                limitInputPixels: 40_000_000
            });

            const metadata = await image.metadata();

            if (
                !metadata.width ||
                !metadata.height ||
                metadata.width * metadata.height > 40_000_000
            ) {
                return null;
            }

            await sharp(buffer, {
                limitInputPixels: 40_000_000
            }).stats();

            return type;
        } catch {
            return null;
        }
    }

    if (extension === ".mp4") {
        return buffer.length >= 12 &&
            buffer.toString("ascii", 4, 8) === "ftyp" ? type : null;
    }

    if (extension === ".webm") {
        return hasSignature(buffer, [0x1A, 0x45, 0xDF, 0xA3]) ? type : null;
    }

    if (extension === ".mp3") {
        return buffer.toString("ascii", 0, 3) === "ID3" ||
            (buffer.length > 1 && buffer[0] === 0xFF && (buffer[1] & 0xE0) === 0xE0)
            ? type : null;
    }

    if (extension === ".wav") {
        return buffer.toString("ascii", 0, 4) === "RIFF" &&
            buffer.toString("ascii", 8, 12) === "WAVE" ? type : null;
    }

    if (extension === ".ogg") {
        return buffer.toString("ascii", 0, 4) === "OggS" ? type : null;
    }

    if (extension === ".pdf") {
        return buffer.subarray(0, 1024).includes(Buffer.from("%PDF-")) ? type : null;
    }

    if (extension === ".docx" || extension === ".xlsx" || extension === ".pptx") {
        return await validateOfficePackage(buffer, extension) ? type : null;
    }

    if (extension === ".txt" || extension === ".csv") {
        return hasValidTextContent(buffer) ? type : null;
    }

    return null;
}

function sanitizeChatAttachmentName(value: string): string {
    return path.basename(value)
        .replace(/[\u0000-\u001F\u007F]/g, "")
        .replace(/[\\/]/g, "_")
        .trim()
        .slice(0, 255) || "attachment";
}
function handleChatAttachmentUpload(
    req: Request,
    res: Response,
    callback: (error?: unknown) => void
): void {
    chatAttachmentUpload.array("attachments", MAX_CHAT_ATTACHMENT_COUNT)(
        req,
        res,
        (error: unknown) => {
            if (!error) {
                callback();
                return;
            }

            if (error instanceof multer.MulterError) {
                const status = error.code === "LIMIT_FILE_SIZE" ||
                    error.code === "LIMIT_FILE_COUNT"
                    ? 413
                    : 400;

                res.status(status).json({
                    success: false,
                    message: error.code === "LIMIT_FILE_SIZE"
                        ? "Each attachment must be 25 MB or smaller."
                        : error.code === "LIMIT_FILE_COUNT"
                            ? "You can attach up to five files."
                            : "The attachment upload is invalid."
                });
                return;
            }

            callback(error);
        }
    );
}
// ADMINISTRATOR PROFILE PICTURE ROUTES
// =========================================

function isSafeProfilePictureFilename(value: unknown): value is string {
    return typeof value === "string" &&
        /^[0-9a-f-]{36}\.webp$/i.test(value);
}

async function removeStoredProfilePicture(value: unknown): Promise<void> {
    if (!isSafeProfilePictureFilename(value)) return;

    try {
        await unlink(path.join(PROFILE_PICTURE_DIRECTORY, value));
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
            console.error("Could not remove stored profile picture:", error);
        }
    }
}

function isSafeGroupPictureFilename(value: unknown): value is string {
    return (
        typeof value === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$/i.test(value)
    );
}

async function removeStoredGroupPicture(value: unknown): Promise<void> {
    if (!isSafeGroupPictureFilename(value)) {
        return;
    }

    try {
        await unlink(path.join(GROUP_PICTURE_DIRECTORY, value));
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
            console.error("Could not remove stored group picture:", error);
        }
    }
}
// Upload or replace the current administrator's profile picture.
router.post("/api/chat/profile-picture", (req, res) => {
    profilePictureUpload.single("profilePicture")(req, res, async (uploadError) => {
        if (uploadError) {
            const status = (uploadError as multer.MulterError).code === "LIMIT_FILE_SIZE"
                ? 413
                : 400;

            res.status(status).json({
                success: false,
                message: status === 413
                    ? "Profile picture must not exceed 2 MB."
                    : uploadError.message || "Invalid profile picture upload."
            });
            return;
        }

        let newFilename: string | null = null;

        try {
            if (!req.file) {
                res.status(400).json({
                    success: false,
                    message: "Please select a profile picture."
                });
                return;
            }

            const image = sharp(req.file.buffer, {
                limitInputPixels: 20_000_000
            });

            const metadata = await image.metadata();

            if (
                !metadata.format ||
                !["jpeg", "png", "webp"].includes(metadata.format) ||
                !metadata.width ||
                !metadata.height ||
                metadata.width > 6000 ||
                metadata.height > 6000
            ) {
                res.status(400).json({
                    success: false,
                    message: "The selected file is not a supported image."
                });
                return;
            }

            const processedImage = await sharp(req.file.buffer, {
                limitInputPixels: 20_000_000
            })
                .rotate()
                .resize(512, 512, {
                    fit: "cover",
                    position: "attention"
                })
                .webp({ quality: 82 })
                .toBuffer();

            await mkdir(PROFILE_PICTURE_DIRECTORY, {
                recursive: true,
                mode: 0o700
            });

            newFilename = `${randomUUID()}.webp`;

            await writeFile(
                path.join(PROFILE_PICTURE_DIRECTORY, newFilename),
                processedImage,
                {
                    flag: "wx",
                    mode: 0o600
                }
            );

            const existing = await pool.query(
                `SELECT profile_picture_path
                 FROM users
                 WHERE id = $1
                   AND role = 'admin'
                   AND status = 'active'
                   AND EXISTS (
                       SELECT 1
                       FROM admin_accounts aa
                       WHERE aa.user_id = users.id
                   )`,
                [currentUserId(req)]
            );

            if (existing.rowCount === 0) {
                await removeStoredProfilePicture(newFilename);
                newFilename = null;

                res.status(403).json({
                    success: false,
                    message: "Active administrator access is required."
                });
                return;
            }

            const updated = await pool.query(
                `UPDATE users
                 SET profile_picture_path = $1,
                     updated_at = NOW()
                 WHERE id = $2
                   AND role = 'admin'
                   AND status = 'active'
                   AND EXISTS (
                       SELECT 1
                       FROM admin_accounts aa
                       WHERE aa.user_id = users.id
                   )
                 RETURNING id`,
                [newFilename, currentUserId(req)]
            );

            if (updated.rowCount === 0) {
                await removeStoredProfilePicture(newFilename);
                newFilename = null;

                res.status(403).json({
                    success: false,
                    message: "Your administrator access is no longer active."
                });
                return;
            }

            const oldFilename = existing.rows[0].profile_picture_path;

            await removeStoredProfilePicture(oldFilename);

            res.status(200).json({
                success: true,
                profile_picture_url:
                    `/api/chat/profile-picture/${currentUserId(req)}`
            });
        } catch (error) {
            if (newFilename) {
                await removeStoredProfilePicture(newFilename);
            }

            console.error("Profile picture upload failed:", error);

            if (!res.headersSent) {
                res.status(500).json({
                    success: false,
                    message: "Could not save the profile picture."
                });
            }
        }
    });
});

// Retrieve an active administrator's picture through an authenticated route.
router.get("/api/chat/profile-picture/:userId", async (req, res) => {
    try {
        if (!validId(req.params.userId)) {
            res.status(400).json({
                success: false,
                message: "Invalid administrator ID."
            });
            return;
        }

        const result = await pool.query(
            `SELECT profile_picture_path
             FROM users
             WHERE id = $1
               AND role = 'admin'
               AND status = 'active'
               AND EXISTS (
                   SELECT 1
                   FROM admin_accounts aa
                   WHERE aa.user_id = users.id
               )`,
            [req.params.userId]
        );

        if (
            result.rowCount === 0 ||
            !isSafeProfilePictureFilename(result.rows[0].profile_picture_path)
        ) {
            res.status(404).json({
                success: false,
                message: "Profile picture not found."
            });
            return;
        }

        const picture = await readFile(
            path.join(
                PROFILE_PICTURE_DIRECTORY,
                result.rows[0].profile_picture_path
            )
        );

        res.set({
            "Content-Type": "image/webp",
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff"
        });

        res.status(200).send(picture);
    } catch (error) {
        console.error("Profile picture retrieval failed:", error);

        if (!res.headersSent) {
            res.status(500).json({
                success: false,
                message: "Could not retrieve the profile picture."
            });
        }
    }
});

// Remove the current administrator's profile picture.
router.delete("/api/chat/profile-picture", async (req, res) => {
    try {
        const previous = await pool.query(
            `SELECT profile_picture_path
             FROM users
             WHERE id = $1
               AND role = 'admin'
               AND status = 'active'
               AND EXISTS (
                   SELECT 1
                   FROM admin_accounts aa
                   WHERE aa.user_id = users.id
               )`,
            [currentUserId(req)]
        );

        if (previous.rowCount === 0) {
            res.status(403).json({
                success: false,
                message: "Active administrator access is required."
            });
            return;
        }

        await pool.query(
            `UPDATE users
             SET profile_picture_path = NULL,
                 updated_at = NOW()
             WHERE id = $1
               AND role = 'admin'
               AND status = 'active'
               AND EXISTS (
                   SELECT 1
                   FROM admin_accounts aa
                   WHERE aa.user_id = users.id
               )`,
            [currentUserId(req)]
        );

        await removeStoredProfilePicture(
            previous.rows[0].profile_picture_path
        );

        res.status(200).json({
            success: true,
            message: "Profile picture removed."
        });
    } catch (error) {
        console.error("Profile picture removal failed:", error);

        res.status(500).json({
            success: false,
            message: "Could not remove the profile picture."
        });
    }
});


 // Upload or replace a group's custom picture.
router.post(
    "/api/chat/conversations/:conversationId/group-picture",
    (req, res) => {
        groupPictureUpload.single("groupPicture")(
            req,
            res,
            async (uploadError) => {
                if (uploadError) {
                    const isTooLarge =
                        uploadError instanceof multer.MulterError &&
                        uploadError.code === "LIMIT_FILE_SIZE";

                    res.status(isTooLarge ? 413 : 400).json({
                        success: false,
                        message: isTooLarge
                            ? "Group picture must not exceed 2 MB."
                            : uploadError.message ||
                              "Invalid group picture upload."
                    });
                    return;
                }

                let newFilename: string | null = null;
                let saved = false;

                try {
                    const conversationId = req.params.conversationId;
                    const userId = currentUserId(req);

                    if (!validId(conversationId)) {
                        res.status(400).json({
                            success: false,
                            message: "Invalid group ID."
                        });
                        return;
                    }

                    if (!req.file) {
                        res.status(400).json({
                            success: false,
                            message: "Please select a group picture."
                        });
                        return;
                    }

                    const group = await pool.query(
                        `SELECT c.group_picture_path
                         FROM chat_conversations c
                         INNER JOIN chat_conversation_members cm
                            ON cm.conversation_id = c.id
                         WHERE c.id = $1
                           AND c.conversation_type = 'group'
                           AND cm.user_id = $2
                           AND cm.left_at IS NULL`,
                        [conversationId, userId]
                    );

                    if (group.rowCount === 0) {
                        res.status(404).json({
                            success: false,
                            message: "Group not found or access denied."
                        });
                        return;
                    }

                    const image = sharp(req.file.buffer, {
                        limitInputPixels: 20_000_000
                    });

                    const metadata = await image.metadata();

                    if (
                        !["jpeg", "png", "webp"].includes(
                            metadata.format || ""
                        ) ||
                        !metadata.width ||
                        !metadata.height ||
                        metadata.width > 6000 ||
                        metadata.height > 6000
                    ) {
                        res.status(400).json({
                            success: false,
                            message: "Invalid image. Use a valid JPEG, PNG, or WebP image up to 6000 � 6000 pixels."
                        });
                        return;
                    }

                    const processedImage = await image
                        .rotate()
                        .resize(512, 512, {
                            fit: "cover",
                            position: "attention"
                        })
                        .webp({ quality: 82 })
                        .toBuffer();

                    await mkdir(GROUP_PICTURE_DIRECTORY, {
                        recursive: true,
                        mode: 0o700
                    });

                    newFilename = `${randomUUID()}.webp`;

                    await writeFile(
                        path.join(GROUP_PICTURE_DIRECTORY, newFilename),
                        processedImage,
                        {
                            flag: "wx",
                            mode: 0o600
                        }
                    );

                    const updated = await pool.query(
                        `UPDATE chat_conversations c
                         SET group_picture_path = $1,
                             updated_at = NOW()
                         WHERE c.id = $2
                           AND c.conversation_type = 'group'
                           AND EXISTS (
                               SELECT 1
                               FROM chat_conversation_members cm
                               WHERE cm.conversation_id = c.id
                                 AND cm.user_id = $3
                                 AND cm.left_at IS NULL
                           )
                         RETURNING id`,
                        [newFilename, conversationId, userId]
                    );

                    if (updated.rowCount === 0) {
                        res.status(404).json({
                            success: false,
                            message: "Group not found or access denied."
                        });
                        return;
                    }

                    saved = true;

                    await removeStoredGroupPicture(
                        group.rows[0].group_picture_path
                    );

                    res.status(200).json({
                        success: true,
                        message: "Group picture updated.",
                        group_picture_url:
                            `/api/chat/group-picture/${conversationId}`
                    });
                } catch (error) {
                    console.error("Group picture upload failed:", error);

                    res.status(500).json({
                        success: false,
                        message: "Could not update the group picture."
                    });
                } finally {
                    if (newFilename && !saved) {
                        await removeStoredGroupPicture(newFilename);
                    }
                }
            }
        );
    }
);


// Retrieve a group's custom picture for its active members.
router.get(
    "/api/chat/group-picture/:conversationId",
    async (req, res) => {
        try {
            const conversationId = req.params.conversationId;

            if (!validId(conversationId)) {
                res.status(400).json({
                    success: false,
                    message: "Invalid group ID."
                });
                return;
            }

            const result = await pool.query(
                `SELECT c.group_picture_path
                 FROM chat_conversations c
                 WHERE c.id = $1
                   AND c.conversation_type = 'group'
                   AND c.group_picture_path IS NOT NULL
                   AND EXISTS (
                       SELECT 1
                       FROM chat_conversation_members cm
                       WHERE cm.conversation_id = c.id
                         AND cm.user_id = $2
                         AND cm.left_at IS NULL
                   )`,
                [conversationId, currentUserId(req)]
            );

            if (result.rowCount === 0) {
                res.status(404).json({
                    success: false,
                    message: "Group picture not found."
                });
                return;
            }

            const filename = result.rows[0].group_picture_path;

            if (!isSafeGroupPictureFilename(filename)) {
                res.status(404).json({
                    success: false,
                    message: "Group picture not found."
                });
                return;
            }

            const image = await readFile(
                path.join(GROUP_PICTURE_DIRECTORY, filename)
            );

            res.setHeader("Content-Type", "image/webp");
            res.setHeader("Cache-Control", "private, no-store");
            res.setHeader("X-Content-Type-Options", "nosniff");

            res.status(200).send(image);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") {
                res.status(404).json({
                    success: false,
                    message: "Group picture not found."
                });
                return;
            }

            console.error("Group picture retrieval failed:", error);

            res.status(500).json({
                success: false,
                message: "Could not retrieve the group picture."
            });
        }
    }
);


 // Remove a group's custom picture and restore its default avatar.
router.delete(
    "/api/chat/conversations/:conversationId/group-picture",
    async (req, res) => {
        const conversationId = req.params.conversationId;

        if (!validId(conversationId)) {
            res.status(400).json({
                success: false,
                message: "Invalid group ID."
            });
            return;
        }

        const client = await pool.connect();

        try {
            await client.query("BEGIN");

            const group = await client.query(
                `SELECT c.group_picture_path
                 FROM chat_conversations c
                 WHERE c.id = $1
                   AND c.conversation_type = 'group'
                   AND EXISTS (
                       SELECT 1
                       FROM chat_conversation_members cm
                       WHERE cm.conversation_id = c.id
                         AND cm.user_id = $2
                         AND cm.left_at IS NULL
                   )
                 FOR UPDATE`,
                [conversationId, currentUserId(req)]
            );

            if (group.rowCount === 0) {
                await client.query("ROLLBACK");

                res.status(404).json({
                    success: false,
                    message: "Group not found or access denied."
                });
                return;
            }

            const previousFilename =
                group.rows[0].group_picture_path;

            await client.query(
                `UPDATE chat_conversations
                 SET group_picture_path = NULL,
                     updated_at = NOW()
                 WHERE id = $1
                   AND conversation_type = 'group'`,
                [conversationId]
            );

            await client.query("COMMIT");

            await removeStoredGroupPicture(previousFilename);

            res.status(200).json({
                success: true,
                message: "Group picture removed."
            });
        } catch (error) {
            await rollback(client);

            console.error("Group picture removal failed:", error);

            res.status(500).json({
                success: false,
                message: "Could not remove the group picture."
            });
        } finally {
            client.release();
        }
    }
);

// LIST ACTIVE MEMBERS OF A GROUP
// Available to active members of that group.
// =========================================

router.get(
    "/api/chat/conversations/:conversationId/members",
    async (req, res) => {
        try {
            const { conversationId } = req.params;

            if (!validId(conversationId)) {
                res.status(400).json({
                    success: false,
                    message: "Invalid conversation ID."
                });
                return;
            }

            const result = await pool.query(
                `SELECT
                    u.id,
                    u.full_name,
                    aa.admin_type,
                    CASE
                        WHEN u.profile_picture_path IS NOT NULL
                        THEN '/api/chat/profile-picture/' || u.id::text
                        ELSE NULL
                    END AS profile_picture_url
                 FROM chat_conversation_members cm
                 INNER JOIN chat_conversations c
                    ON c.id = cm.conversation_id
                 INNER JOIN users u
                    ON u.id = cm.user_id
                 INNER JOIN admin_accounts aa
                    ON aa.user_id = u.id
                 WHERE cm.conversation_id = $1
                   AND cm.left_at IS NULL
                   AND c.conversation_type = 'group'
                   AND u.role = 'admin'
                   AND u.status = 'active'
                   AND EXISTS (
                       SELECT 1
                       FROM chat_conversation_members requester
                       WHERE requester.conversation_id = c.id
                         AND requester.user_id = $2
                         AND requester.left_at IS NULL
                   )
                 ORDER BY
                    CASE WHEN aa.admin_type = 'super_admin' THEN 0 ELSE 1 END,
                    u.full_name ASC`,
                [conversationId, currentUserId(req)]
            );

            res.json({
                success: true,
                members: result.rows
            });
        } catch (error) {
            console.error("Group members retrieval failed:", error);

            res.status(500).json({
                success: false,
                message: "Could not retrieve group members."
            });
        }
    }
);
// LIST ACTIVE ADMINISTRATORS FOR MSW CHAT
// Available to every active administrator.
// =========================================

router.post("/api/chat/presence", chatPresenceRateLimit, async (req, res) => {
    try {
        const presenceUpdate = await pool.query(
            `UPDATE user_sessions
             SET sess = jsonb_set(
                 sess::jsonb,
                 '{chatPresenceAt}',
                 to_jsonb($1::bigint),
                 true
             )::json
             WHERE sid = $2
               AND expire > NOW()
             RETURNING sid`,
            [Date.now(), req.sessionID]
        );

        if (!presenceUpdate.rowCount) {
            res.status(401).json({
                success: false,
                message: "An active administrator session is required."
            });
            return;
        }

        const result = await pool.query(
            `WITH stored_presence AS (
                SELECT
                    CASE
                        WHEN sess->>'userId' ~ '^[1-9][0-9]{0,17}$'
                        THEN (sess->>'userId')::bigint
                    END AS user_id,
                    CASE
                        WHEN sess->>'chatPresenceAt' ~ '^[0-9]{13}$'
                        THEN to_timestamp(
                            (sess->>'chatPresenceAt')::double precision / 1000
                        )
                    END AS last_seen_at
                FROM user_sessions
                WHERE expire > NOW()
             ),
             online_presence AS (
                SELECT user_id, MAX(last_seen_at) AS last_seen_at
                FROM stored_presence
                WHERE user_id IS NOT NULL
                  AND last_seen_at >= NOW() - INTERVAL '90 seconds'
                GROUP BY user_id
             )
             SELECT
                u.id,
                u.full_name,
                aa.admin_type,
                CASE
                    WHEN u.profile_picture_path IS NOT NULL
                    THEN '/api/chat/profile-picture/' || u.id::text
                    ELSE NULL
                END AS profile_picture_url
             FROM online_presence
             INNER JOIN users u ON u.id = online_presence.user_id
             INNER JOIN admin_accounts aa ON aa.user_id = u.id
             WHERE u.role = 'admin'
               AND u.status = 'active'
             ORDER BY u.full_name ASC`
        );

        res.setHeader("Cache-Control", "no-store");
        res.json({
            success: true,
            onlineAdministrators: result.rows
        });
    } catch (error) {
        console.error("MSW Chat presence update failed:", error);
        res.status(500).json({
            success: false,
            message: "Unable to update administrator presence."
        });
    }
});

router.get("/api/chat/administrators", async (_req, res) => {
    try {
        const result = await pool.query(
            `SELECT
                u.id,
                u.full_name,
                aa.admin_type,
                CASE
                    WHEN u.profile_picture_path IS NOT NULL
                    THEN '/api/chat/profile-picture/' || u.id::text
                    ELSE NULL
                END AS profile_picture_url
             FROM users u
             INNER JOIN admin_accounts aa
                ON aa.user_id = u.id
             WHERE u.role = 'admin'
               AND u.status = 'active'
             ORDER BY
                CASE
                    WHEN aa.admin_type = 'super_admin' THEN 0
                    ELSE 1
                END,
                u.full_name ASC`
        );

        res.json({
            success: true,
            administrators: result.rows
        });
    } catch (error) {
        console.error("MSW Chat administrator listing failed:", error);

        res.status(500).json({
            success: false,
            message: "Unable to load active administrators."
        });
    }
});

// =========================================
// LIST CONVERSATIONS
// =========================================

router.get("/api/chat/conversations", async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT
                c.id,
                c.conversation_type,
                c.title,
                c.description,
                CASE
                    WHEN c.conversation_type = 'group'
                     AND c.group_picture_path IS NOT NULL
                    THEN '/api/chat/group-picture/' || c.id::text
                    ELSE NULL
                END AS group_picture_url,
                c.created_at,
                c.updated_at,
                other_admin.other_admin_id,
                other_admin.other_admin_name,
                other_admin.other_admin_type,
                other_admin.other_admin_profile_picture_url,
                (
                    SELECT COUNT(*)::int
                    FROM chat_conversation_members cm2
                    WHERE cm2.conversation_id = c.id
                      AND cm2.left_at IS NULL
                ) AS member_count,
                (
                    SELECT COUNT(*)::int
                    FROM chat_message_receipts unread_r
                    INNER JOIN chat_messages unread_m
                        ON unread_m.id = unread_r.message_id
                    WHERE unread_r.recipient_id = cm.user_id
                      AND unread_r.read_at IS NULL
                      AND unread_m.conversation_id = c.id
                      AND unread_m.deleted_at IS NULL
                      AND unread_m.sender_id <> cm.user_id
                ) AS unread_count,
                lm.body AS last_message,
                lm.message_type AS last_message_type,
                lm.created_at AS last_message_at
             FROM chat_conversations c
             INNER JOIN chat_conversation_members cm
                ON cm.conversation_id = c.id
             LEFT JOIN LATERAL (
                 SELECT
                     u.id AS other_admin_id,
                     u.full_name AS other_admin_name,
                     aa.admin_type AS other_admin_type,
                     CASE
                         WHEN u.profile_picture_path IS NOT NULL
                         THEN '/api/chat/profile-picture/' || u.id::text
                         ELSE NULL
                     END AS other_admin_profile_picture_url
                 FROM chat_conversation_members other_cm
                 INNER JOIN users u ON u.id = other_cm.user_id
                 INNER JOIN admin_accounts aa ON aa.user_id = u.id
                 WHERE other_cm.conversation_id = c.id
                   AND other_cm.user_id <> cm.user_id
                   AND other_cm.left_at IS NULL
                 LIMIT 1
             ) other_admin ON c.conversation_type = 'private'
             LEFT JOIN LATERAL (
                SELECT body, message_type, created_at
                FROM chat_messages
                WHERE conversation_id = c.id
                  AND deleted_at IS NULL
                ORDER BY created_at DESC, id DESC
                LIMIT 1
             ) lm ON TRUE
             WHERE cm.user_id = $1
               AND cm.left_at IS NULL
             ORDER BY COALESCE(lm.created_at, c.updated_at) DESC`,
            [currentUserId(req)]
        );

        res.json({
            success: true,
            conversations: result.rows
        });
    } catch (error) {
        console.error("MSW Chat conversation listing failed:", error);
        res.status(500).json({
            success: false,
            message: "Unable to load conversations."
        });
    }
});


// =========================================
// UPDATE GROUP NAME AND DESCRIPTION
// Available to active members of the group.
// =========================================

router.patch(
    "/api/chat/conversations/:conversationId",
    async (req, res) => {
        try {
            const { conversationId } = req.params;

            const title =
                typeof req.body?.title === "string"
                    ? req.body.title.trim()
                    : "";

            const description =
                typeof req.body?.description === "string"
                    ? req.body.description.trim()
                    : "";

            if (!validId(conversationId)) {
                res.status(400).json({
                    success: false,
                    message: "Invalid conversation ID."
                });
                return;
            }

            if (!title || title.length > 120) {
                res.status(400).json({
                    success: false,
                    message: "Group name must be between 1 and 120 characters."
                });
                return;
            }

            if (description.length > 500) {
                res.status(400).json({
                    success: false,
                    message: "Group description cannot exceed 500 characters."
                });
                return;
            }

            const result = await pool.query(
                `UPDATE chat_conversations c
                 SET
                    title = $1,
                    description = $2,
                    updated_at = NOW()
                 WHERE c.id = $3
                   AND c.conversation_type = 'group'
                   AND EXISTS (
                       SELECT 1
                       FROM chat_conversation_members cm
                       WHERE cm.conversation_id = c.id
                         AND cm.user_id = $4
                         AND cm.left_at IS NULL
                   )
                 RETURNING
                    c.id,
                    c.conversation_type,
                    c.title,
                    c.description,
                    c.updated_at`,
                [
                    title,
                    description || null,
                    conversationId,
                    currentUserId(req)
                ]
            );

            if (result.rows.length === 0) {
                res.status(404).json({
                    success: false,
                    message: "Group not found or you are not an active member."
                });
                return;
            }

            res.json({
                success: true,
                conversation: result.rows[0]
            });
        } catch (error) {
            console.error("Group details update failed:", error);

            res.status(500).json({
                success: false,
                message: "Could not update group details."
            });
        }
    }
);
// PERMANENTLY DELETE A GROUP
// Super Admin only. Removes group history and its stored files.
// =========================================

router.delete(
    "/api/chat/conversations/group/:conversationId",
    requireSuperAdmin,
    async (req, res) => {
        const { conversationId } = req.params;

        if (!validId(conversationId)) {
            res.status(400).json({
                success: false,
                message: "Invalid conversation ID."
            });
            return;
        }

        const client = await pool.connect();
        let transactionStarted = false;

        try {
            await client.query("BEGIN");
            transactionStarted = true;

            // Lock the group to prevent concurrent modifications.
            const groupResult = await client.query(
                `SELECT group_picture_path
                 FROM chat_conversations
                 WHERE id = $1
                   AND conversation_type = 'group'
                 FOR UPDATE`,
                [conversationId]
            );

            if (groupResult.rows.length === 0) {
                await rollback(client);
                transactionStarted = false;

                res.status(404).json({
                    success: false,
                    message: "Group not found."
                });
                return;
            }

            const groupPictureFilename =
                groupResult.rows[0].group_picture_path;

            // Collect attachment filenames before deleting their records.
            const attachmentResult = await client.query(
                `SELECT
                    a.stored_name,
                    a.storage_key
                 FROM chat_attachments a
                 INNER JOIN chat_messages m
                    ON m.id = a.message_id
                 WHERE m.conversation_id = $1`,
                [conversationId]
            );

            const storedNamePattern =
                /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp|gif|mp4|webm|mp3|wav|ogg|pdf|docx|xlsx|pptx|txt|csv)$/i;

            const attachmentFiles: string[] = [];

            for (const attachment of attachmentResult.rows) {
                if (
                    typeof attachment.stored_name !== "string" ||
                    typeof attachment.storage_key !== "string" ||
                    !storedNamePattern.test(attachment.stored_name) ||
                    attachment.storage_key !== attachment.stored_name
                ) {
                    console.error(
                        "Skipped unsafe attachment reference during group deletion."
                    );
                    continue;
                }

                const filePath = path.resolve(
                    CHAT_ATTACHMENT_DIRECTORY,
                    attachment.storage_key
                );

                if (
                    path.dirname(filePath) !==
                    path.resolve(CHAT_ATTACHMENT_DIRECTORY)
                ) {
                    console.error(
                        "Skipped attachment outside the chat storage directory."
                    );
                    continue;
                }

                attachmentFiles.push(filePath);
            }

            // Remove attachment records before their parent messages.
            await client.query(
                `DELETE FROM chat_attachments a
                 USING chat_messages m
                 WHERE a.message_id = m.id
                   AND m.conversation_id = $1`,
                [conversationId]
            );

            // Message reactions and receipts are removed by their
            // existing foreign-key cascade rules.
            await client.query(
                `DELETE FROM chat_messages
                 WHERE conversation_id = $1`,
                [conversationId]
            );

            await client.query(
                `DELETE FROM chat_conversation_members
                 WHERE conversation_id = $1`,
                [conversationId]
            );

            await client.query(
                `DELETE FROM chat_conversations
                 WHERE id = $1
                   AND conversation_type = 'group'`,
                [conversationId]
            );

            await client.query("COMMIT");
            transactionStarted = false;

            // Remove files only after the database transaction commits.
            for (const filePath of attachmentFiles) {
                try {
                    await unlink(filePath);
                } catch (error) {
                    if (
                        (error as NodeJS.ErrnoException).code !== "ENOENT"
                    ) {
                        console.error(
                            "Could not remove group attachment:",
                            error
                        );
                    }
                }
            }

            await removeStoredGroupPicture(groupPictureFilename);

            res.status(200).json({
                success: true,
                message: "Group and its history permanently deleted."
            });
        } catch (error) {
            if (transactionStarted) {
                await rollback(client);
            }

            console.error("Permanent group deletion failed:", error);

            res.status(500).json({
                success: false,
                message: "Could not permanently delete the group."
            });
        } finally {
            client.release();
        }
    }
);
// CREATE GROUP
// Automatically includes all active admins.
// =========================================

router.post("/api/chat/conversations/group", async (req, res) => {
    const title =
        typeof req.body?.title === "string"
            ? req.body.title.trim()
            : "";

        const description =
        typeof req.body?.description === "string"
            ? req.body.description.trim()
            : "";

    if (description.length > 500) {
        res.status(400).json({
            success: false,
            message: "Group description must not exceed 500 characters."
        });
        return;
    }

    if (!title || title.length > 120) {
        res.status(400).json({
            success: false,
        message: "Group title must contain 1-120 characters."
        });
        return;
    }

    const client = await pool.connect();

    try {
        await client.query("BEGIN");
            await client.query(
        "SELECT pg_advisory_xact_lock(731942, 1)"
    );

        const creatorId = currentUserId(req);

            const created = await client.query(
            `INSERT INTO chat_conversations
                (conversation_type, title, description, created_by)
             VALUES ('group', $1, $2, $3)
             RETURNING
                id,
                conversation_type,
                title,
                description,
                created_at`,
            [title, description || null, creatorId]
        );

     const conversation = created.rows[0];

        await client.query(
            `INSERT INTO chat_conversation_members
                (conversation_id, user_id, added_by)
             SELECT $1, u.id, $2
             FROM users u
             INNER JOIN admin_accounts aa ON aa.user_id = u.id
             WHERE u.role = 'admin'
               AND u.status = 'active'
             ON CONFLICT (conversation_id, user_id) DO NOTHING`,
            [conversation.id, creatorId]
        );

        const creator = await client.query(
            `SELECT full_name
             FROM users
             WHERE id = $1`,
            [creatorId]
        );

        await client.query(
            `INSERT INTO chat_messages
                (conversation_id, sender_id, message_type, body, metadata)
             VALUES ($1, NULL, 'system', $2, $3)`,
            [
                conversation.id,
                `${creator.rows[0].full_name} created this group.`,
                JSON.stringify({ event: "group_created" })
            ]
        );

        await client.query("COMMIT");

        res.status(201).json({
            success: true,
            conversation
        });
    } catch (error) {
        await rollback(client);
        console.error("MSW Chat group creation failed:", error);

        res.status(500).json({
            success: false,
            message: "Unable to create the group."
        });
    } finally {
        client.release();
    }
});


// =========================================
// CREATE OR OPEN PRIVATE CONVERSATION
// =========================================

router.post("/api/chat/conversations/private", async (req, res) => {
    const targetId = req.body?.userId;

    if (!validId(targetId)) {
        res.status(400).json({
            success: false,
            message: "A valid administrator ID is required."
        });
        return;
    }

    const userId = currentUserId(req);

    if (targetId === userId) {
        res.status(400).json({
            success: false,
            message: "You cannot start a private conversation with yourself."
        });
        return;
    }

    const pairKey = [userId, targetId]
        .sort((a, b) => BigInt(a) < BigInt(b) ? -1 : 1)
        .join(":");

    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        const target = await client.query(
            `SELECT u.id
             FROM users u
             INNER JOIN admin_accounts aa ON aa.user_id = u.id
             WHERE u.id = $1
               AND u.role = 'admin'
               AND u.status = 'active'`,
            [targetId]
        );

        if (target.rowCount !== 1) {
            await rollback(client);
            res.status(404).json({
                success: false,
                message: "Active administrator not found."
            });
            return;
        }

        const created = await client.query(
            `INSERT INTO chat_conversations
                (conversation_type, private_pair_key, created_by)
             VALUES ('private', $1, $2)
             ON CONFLICT (private_pair_key) DO NOTHING
             RETURNING id, conversation_type, title, created_at`,
            [pairKey, userId]
        );

        let conversation = created.rows[0];
        const isNew = Boolean(conversation);

        if (!conversation) {
            const existing = await client.query(
                `SELECT id, conversation_type, title, created_at
                 FROM chat_conversations
                 WHERE private_pair_key = $1
                 FOR UPDATE`,
                [pairKey]
            );

            conversation = existing.rows[0];
        }

        if (!conversation) {
            throw new Error("Private conversation could not be retrieved.");
        }

        await client.query(
            `INSERT INTO chat_conversation_members
                (conversation_id, user_id, added_by)
             VALUES ($1, $2, $3), ($1, $4, $3)
             ON CONFLICT (conversation_id, user_id) DO NOTHING`,
            [conversation.id, userId, userId, targetId]
        );

        await client.query("COMMIT");

        res.status(isNew ? 201 : 200).json({
            success: true,
            conversation
        });
    } catch (error) {
        await rollback(client);
        console.error("MSW Chat private conversation failed:", error);

        res.status(500).json({
            success: false,
            message: "Unable to open the private conversation."
        });
    } finally {
        client.release();
    }
});


// =========================================
// RETRIEVE CONVERSATION MESSAGES
// =========================================

router.get(
    "/api/chat/conversations/:id/messages",
    async (req, res) => {
        const conversationId = req.params.id;

        if (!validId(conversationId)) {
            res.status(400).json({
                success: false,
                message: "Invalid conversation ID."
            });
            return;
        }

        try {
            const userId = currentUserId(req);

            if (!await isConversationMember(conversationId, userId)) {
                res.status(404).json({
                    success: false,
                    message: "Conversation not found."
                });
                return;
            }

            const beforeId = req.query.beforeId;

            if (
                beforeId !== undefined &&
                (typeof beforeId !== "string" || !validId(beforeId))
            ) {
                res.status(400).json({
                    success: false,
                    message: "Invalid message cursor."
                });
                return;
            }

            // Mark the latest retrieved incoming messages as delivered first.
            await pool.query(
                `WITH selected_messages AS (
                    SELECT id, sender_id
                    FROM chat_messages
                    WHERE conversation_id = $1
                      AND deleted_at IS NULL
                      AND ($2::bigint IS NULL OR id < $2)
                    ORDER BY id DESC
                    LIMIT 50
                )
                UPDATE chat_message_receipts r
                SET delivered_at = COALESCE(r.delivered_at, NOW())
                FROM selected_messages sm
                WHERE r.message_id = sm.id
                  AND r.recipient_id = $3
                  AND sm.sender_id <> $3`,
                [conversationId, beforeId ?? null, userId]
            );
            const result = await pool.query(
                `SELECT
                    m.id,
                    m.conversation_id,
                    m.sender_id,
                    m.message_type,
                    m.body,
                    m.metadata,
                    m.created_at,
                    m.edited_at,
                    m.deleted_at,
                    u.full_name AS sender_name,
                    aa.admin_type AS sender_admin_type,
                    CASE
                        WHEN u.profile_picture_path IS NOT NULL
                        THEN '/api/chat/profile-picture/' || u.id::text
                        ELSE NULL
                    END AS sender_profile_picture_url,
                    receipt_summary.recipient_count AS receipt_recipient_count,
                    receipt_summary.delivered_count AS receipt_delivered_count,
                    receipt_summary.read_count AS receipt_read_count
                 FROM chat_messages m
                 LEFT JOIN users u ON u.id = m.sender_id
                 LEFT JOIN admin_accounts aa ON aa.user_id = m.sender_id
                 LEFT JOIN LATERAL (
                     SELECT
                         COUNT(*)::int AS recipient_count,
                         COUNT(*) FILTER (
                             WHERE r.delivered_at IS NOT NULL
                         )::int AS delivered_count,
                         COUNT(*) FILTER (
                             WHERE r.read_at IS NOT NULL
                         )::int AS read_count
                     FROM chat_message_receipts r
                     WHERE r.message_id = m.id
                 ) receipt_summary ON TRUE
                 WHERE m.conversation_id = $1
                   AND ($2::bigint IS NULL OR m.id < $2)
                 ORDER BY m.id DESC
                 LIMIT 50`,
                [conversationId, beforeId ?? null]
            );

            const messageRows = result.rows.reverse();


            const messageIds = messageRows.map(
                (message: { id: string | number }) => String(message.id)
            );

            const attachmentsResult = messageIds.length
                ? await pool.query(
                    `SELECT
                        a.id,
                        a.message_id,
                        a.original_name,
                        a.mime_type,
                        a.file_size,
                        a.created_at
                     FROM chat_attachments a
                     INNER JOIN chat_messages m ON m.id = a.message_id
                     WHERE a.message_id = ANY($1::bigint[])
                       AND m.deleted_at IS NULL
                     ORDER BY a.created_at ASC, a.id ASC`,
                    [messageIds]
                )
                : { rows: [] };

            const attachmentsByMessage = new Map<string, typeof attachmentsResult.rows>();

            for (const attachment of attachmentsResult.rows) {
                const messageId = String(attachment.message_id);
                const existing = attachmentsByMessage.get(messageId) || [];
                existing.push(attachment);
                attachmentsByMessage.set(messageId, existing);
            }

            const reactionResult = messageIds.length
                ? await pool.query(
                    `SELECT
                        r.message_id,
                        r.emoji,
                        COUNT(*)::int AS count,
                        BOOL_OR(r.user_id = $2) AS reacted_by_me
                     FROM chat_message_reactions r
                     INNER JOIN chat_messages m ON m.id = r.message_id
                     WHERE r.message_id = ANY($1::bigint[])
                       AND m.deleted_at IS NULL
                     GROUP BY r.message_id, r.emoji
                     ORDER BY r.message_id, r.emoji`,
                    [messageIds, userId]
                )
                : { rows: [] };

            const reactionsByMessage = new Map<string, typeof reactionResult.rows>();

            for (const reaction of reactionResult.rows) {
                const messageId = String(reaction.message_id);
                const existing = reactionsByMessage.get(messageId) || [];
                existing.push(reaction);
                reactionsByMessage.set(messageId, existing);
            }

            res.json({
                success: true,
                messages: messageRows.map(message => ({
                    ...message,
                    reactions: (reactionsByMessage.get(String(message.id)) || []).map(reaction => ({
                        emoji: reaction.emoji,
                        count: reaction.count,
                        reacted_by_me: reaction.reacted_by_me
                    })),
                    attachments: (attachmentsByMessage.get(String(message.id)) || []).map(attachment => ({
                        id: attachment.id,
                        original_name: attachment.original_name,
                        mime_type: attachment.mime_type,
                        file_size: attachment.file_size,
                        created_at: attachment.created_at,
                        attachment_url: `/api/chat/attachments/${attachment.id}`
                    }))
                }))
            });
        } catch (error) {
            console.error("MSW Chat message retrieval failed:", error);

            res.status(500).json({
                success: false,
                message: "Unable to load messages."
            });
        }
    }
);


// =========================================
// SEND MESSAGE
// =========================================

// =========================================
// RETRIEVE CHAT ATTACHMENT
// =========================================

router.get("/api/chat/attachments/:id", async (req, res) => {
    const attachmentId = req.params.id;

    if (!validId(attachmentId)) {
        res.status(400).json({
            success: false,
            message: "Invalid attachment ID."
        });
        return;
    }

    try {
        const userId = currentUserId(req);

        const result = await pool.query(
            `SELECT
                a.original_name,
                a.stored_name,
                a.storage_key,
                a.mime_type,
                a.file_size
             FROM chat_attachments a
             INNER JOIN chat_messages m
                ON m.id = a.message_id
             INNER JOIN chat_conversation_members cm
                ON cm.conversation_id = m.conversation_id
             WHERE a.id = $1
               AND cm.user_id = $2
               AND cm.left_at IS NULL
               AND m.deleted_at IS NULL
             LIMIT 1`,
            [attachmentId, userId]
        );

        if (result.rowCount !== 1) {
            res.status(404).json({
                success: false,
                message: "Attachment not found."
            });
            return;
        }

        const attachment = result.rows[0] as {
            original_name: string;
            stored_name: string;
            storage_key: string;
            mime_type: string;
            file_size: string | number;
        };

        const storedNamePattern =
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp|gif|mp4|webm|mp3|wav|ogg|pdf|docx|xlsx|pptx|txt|csv)$/i;

        if (
            !storedNamePattern.test(attachment.stored_name) ||
            attachment.storage_key !== attachment.stored_name
        ) {
            console.error("MSW Chat attachment has an invalid storage reference.");
            res.status(404).json({
                success: false,
                message: "Attachment not found."
            });
            return;
        }

        const extension = path.extname(attachment.stored_name).toLowerCase();
        const attachmentType = CHAT_ATTACHMENT_TYPES[extension];

        if (!attachmentType || attachmentType.mimeType !== attachment.mime_type) {
            res.status(404).json({
                success: false,
                message: "Attachment not found."
            });
            return;
        }

        const storageDirectory = path.resolve(CHAT_ATTACHMENT_DIRECTORY);
        const filePath = path.resolve(storageDirectory, attachment.storage_key);

        if (path.dirname(filePath) !== storageDirectory) {
            res.status(404).json({
                success: false,
                message: "Attachment not found."
            });
            return;
        }

        const file = await readFile(filePath);

        if (
            file.length === 0 ||
            file.length !== Number(attachment.file_size) ||
            file.length > MAX_CHAT_ATTACHMENT_SIZE
        ) {
            console.error("MSW Chat attachment size verification failed.");
            res.status(404).json({
                success: false,
                message: "Attachment not found."
            });
            return;
        }

        const inlineTypes = new Set([
            "image/jpeg",
            "image/png",
            "image/webp",
            "image/gif",
            "video/mp4",
            "audio/mpeg",
            "audio/wav"
        ]);

        res.setHeader("Content-Type", attachment.mime_type);
        res.setHeader("Content-Length", String(file.length));
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Cache-Control", "private, no-store");
        res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
        res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'");

        if (inlineTypes.has(attachment.mime_type)) {
            res.setHeader("Content-Disposition", "inline");
        } else {
            const safeName = sanitizeChatAttachmentName(attachment.original_name);

            res.setHeader(
                "Content-Disposition",
                `attachment; filename="attachment"; filename*=UTF-8''${encodeURIComponent(safeName)}`
            );
        }

        res.status(200).send(file);
    } catch (error) {
        console.error("MSW Chat attachment retrieval failed:", error);

        if (!res.headersSent) {
            res.status(500).json({
                success: false,
                message: "Unable to retrieve attachment."
            });
        }
    }
});


// =========================================
// MARK CONVERSATION MESSAGES AS READ
// =========================================

router.post(
    "/api/chat/conversations/:id/read",
    async (req, res) => {
        const conversationId = req.params.id;

        if (!validId(conversationId)) {
            res.status(400).json({
                success: false,
                message: "Invalid conversation ID."
            });
            return;
        }

        const messageIds = req.body?.messageIds;

        if (
            !Array.isArray(messageIds) ||
            messageIds.length > 50 ||
            messageIds.some((id: unknown) => !validId(id)) ||
            new Set(messageIds).size !== messageIds.length
        ) {
            res.status(400).json({
                success: false,
                message: "Provide up to 50 unique valid message IDs."
            });
            return;
        }

        if (messageIds.length === 0) {
            res.json({
                success: true,
                updatedCount: 0
            });
            return;
        }

        try {
            const userId = currentUserId(req);

            if (!await isConversationMember(conversationId, userId)) {
                res.status(404).json({
                    success: false,
                    message: "Conversation not found."
                });
                return;
            }

            const result = await pool.query(
                `UPDATE chat_message_receipts r
                 SET
                    delivered_at = COALESCE(r.delivered_at, NOW()),
                    read_at = COALESCE(r.read_at, NOW())
                 FROM chat_messages m
                 WHERE r.message_id = m.id
                   AND r.message_id = ANY($1::bigint[])
                   AND r.recipient_id = $2
                   AND m.conversation_id = $3
                   AND m.sender_id <> $2
                   AND m.deleted_at IS NULL`,
                [messageIds, userId, conversationId]
            );

            res.json({
                success: true,
                updatedCount: result.rowCount ?? 0
            });
        } catch (error) {
            console.error("MSW Chat read receipt update failed:", error);

            res.status(500).json({
                success: false,
                message: "Unable to update read receipts."
            });
        }
    }
);

// =========================================
// SEND MESSAGE
// =========================================
router.post(
    "/api/chat/conversations/:id/messages",
    (req, res, next) => {
        if (req.is("multipart/form-data")) {
            chatAttachmentRateLimit(req, res, next);
            return;
        }

        next();
    },
    async (req, res) => {
        const conversationId = req.params.id;

        if (!validId(conversationId)) {
            res.status(400).json({
                success: false,
                message: "Invalid conversation ID."
            });
            return;
        }

        const userId = currentUserId(req);

        try {
            if (!await isConversationMember(conversationId, userId)) {
                res.status(404).json({
                    success: false,
                    message: "Conversation not found."
                });
                return;
            }

            const isMultipart = Boolean(req.is("multipart/form-data"));

            if (isMultipart) {
                await new Promise<void>((resolve, reject) => {
                    handleChatAttachmentUpload(req, res, (error) => {
                        if (error) {
                            reject(error);
                        } else {
                            resolve();
                        }
                    });
                });

                if (res.headersSent) {
                    return;
                }
            } else if (!req.is("application/json")) {
                res.status(415).json({
                    success: false,
                    message: "Unsupported message content type."
                });
                return;
            }

            const requestBody = req.body &&
                typeof req.body === "object"
                ? req.body
                : {};

            if (Object.keys(requestBody).some((key) => key !== "body")) {
                res.status(400).json({
                    success: false,
                    message: "Unexpected message fields."
                });
                return;
            }

            if (
                requestBody.body !== undefined &&
                typeof requestBody.body !== "string"
            ) {
                res.status(400).json({
                    success: false,
                    message: "Invalid message text."
                });
                return;
            }

            const body = typeof requestBody.body === "string"
                ? requestBody.body.trim()
                : "";

            if (body.length > 5000) {
                res.status(400).json({
                    success: false,
                    message: "Messages cannot exceed 5000 characters."
                });
                return;
            }

            const attachmentFiles = (req.files ?? []) as Express.Multer.File[];

            if (!body && attachmentFiles.length === 0) {
                res.status(400).json({
                    success: false,
                    message: "Write a message or attach at least one file."
                });
                return;
            }

            const totalSize = attachmentFiles.reduce(
                (total, file) => total + file.size,
                0
            );

            if (totalSize > MAX_CHAT_ATTACHMENT_TOTAL_SIZE) {
                res.status(413).json({
                    success: false,
                    message: "Attachments cannot exceed 50 MB in total."
                });
                return;
            }

            const validatedTypes: ChatAttachmentType[] = [];

            for (const file of attachmentFiles) {
                const validatedType = await validateChatAttachment(file);

                if (!validatedType) {
                    res.status(400).json({
                        success: false,
                        message: "One or more attachments have an unsupported or invalid file format."
                    });
                    return;
                }

                validatedTypes.push(validatedType);
            }

            const writtenPaths: string[] = [];
            let client: PoolClient | null = null;
            let transactionStarted = false;

            try {
                client = await pool.connect();

                await client.query("BEGIN");
                transactionStarted = true;

                const membership = await client.query(
                    `SELECT 1
                     FROM chat_conversation_members
                     WHERE conversation_id = $1
                       AND user_id = $2
                       AND left_at IS NULL
                     FOR SHARE`,
                    [conversationId, userId]
                );

                if (membership.rowCount !== 1) {
                    await rollback(client);
                    transactionStarted = false;

                    res.status(404).json({
                        success: false,
                        message: "Conversation not found."
                    });
                    return;
                }

                const messageResult = await client.query(
                    `INSERT INTO chat_messages
                        (conversation_id, sender_id, message_type, body)
                     VALUES ($1, $2, $3, $4)
                     RETURNING
                        id,
                        conversation_id,
                        sender_id,
                        message_type,
                        body,
                        created_at`,
                    [
                        conversationId,
                        userId,
                        attachmentFiles.length > 0 && !body
                            ? "attachment"
                            : "text",
                        body || null
                    ]
                );

                const message = messageResult.rows[0];

                // Create an individual delivery receipt for every other
                // active administrator in this conversation.
                await client.query(
                    `INSERT INTO chat_message_receipts
                        (message_id, recipient_id)
                     SELECT $1, cm.user_id
                     FROM chat_conversation_members cm
                     WHERE cm.conversation_id = $2
                       AND cm.left_at IS NULL
                       AND cm.user_id <> $3
                     ON CONFLICT (message_id, recipient_id) DO NOTHING`,
                    [message.id, conversationId, userId]
                );
                const attachments = [];

                if (attachmentFiles.length > 0) {
                    await mkdir(CHAT_ATTACHMENT_DIRECTORY, {
                        recursive: true,
                        mode: 0o700
                    });

                    for (let index = 0; index < attachmentFiles.length; index++) {
                        const file = attachmentFiles[index];
                        const validatedType = validatedTypes[index];
                        const originalName = sanitizeChatAttachmentName(
                            file.originalname
                        );
                        const storedName =
                            `${randomUUID()}${validatedType.extension}`;
                        const fullPath = path.join(
                            CHAT_ATTACHMENT_DIRECTORY,
                            storedName
                        );

                        await writeFile(fullPath, file.buffer, {
                            flag: "wx",
                            mode: 0o600
                        });

                        writtenPaths.push(fullPath);

                        const attachmentResult = await client.query(
                            `INSERT INTO chat_attachments
                                (
                                    message_id,
                                    uploaded_by,
                                    original_name,
                                    stored_name,
                                    mime_type,
                                    file_size,
                                    storage_key
                                )
                             VALUES ($1, $2, $3, $4, $5, $6, $7)
                             RETURNING
                                id,
                                original_name,
                                mime_type,
                                file_size,
                                created_at`,
                            [
                                message.id,
                                userId,
                                originalName,
                                storedName,
                                validatedType.mimeType,
                                file.size,
                                storedName
                            ]
                        );

                        attachments.push(attachmentResult.rows[0]);
                    }
                }

                const conversationUpdate = await client.query(
                    `UPDATE chat_conversations
                     SET updated_at = NOW()
                     WHERE id = $1`,
                    [conversationId]
                );

                if (conversationUpdate.rowCount !== 1) {
                    throw new Error("Conversation update failed.");
                }

                await client.query("COMMIT");
                transactionStarted = false;

                res.status(201).json({
                    success: true,
                    message: {
                        ...message,
                        attachments
                    }
                });
            } catch (error) {
                if (client && transactionStarted) {
                    await rollback(client);
                }

                if (writtenPaths.length > 0) {
                    const cleanupResults = await Promise.allSettled(
                        writtenPaths.map((filePath) => unlink(filePath))
                    );

                    for (const result of cleanupResults) {
                        if (result.status === "rejected") {
                            console.error(
                                "MSW Chat attachment cleanup failed:",
                                result.reason
                            );
                        }
                    }
                }

                throw error;
            } finally {
                client?.release();
            }
        } catch (error) {
            console.error("MSW Chat message sending failed:", error);

            if (!res.headersSent) {
                res.status(500).json({
                    success: false,
                    message: "Unable to send message."
                });
            }
        }
    }
);


// =========================================
// EDIT CHAT MESSAGE
// =========================================

router.patch("/api/chat/messages/:id", async (req, res) => {
    const messageId = req.params.id;
    const userId = currentUserId(req);
    const body = req.body?.body;

    if (!validId(messageId)) {
        res.status(400).json({
            success: false,
            message: "Invalid message ID."
        });
        return;
    }

    if (typeof body !== "string" || !body.trim() || body.trim().length > 5000) {
        res.status(400).json({
            success: false,
            message: "Message must contain between 1 and 5000 characters."
        });
        return;
    }

    try {
        const result = await pool.query(
            `UPDATE chat_messages m
             SET body = $1,
                 edited_at = NOW()
             WHERE m.id = $2
               AND m.sender_id = $3
               AND m.message_type = 'text'
               AND m.deleted_at IS NULL
               AND EXISTS (
                   SELECT 1
                   FROM chat_conversation_members cm
                   WHERE cm.conversation_id = m.conversation_id
                     AND cm.user_id = $3
                     AND cm.left_at IS NULL
               )
             RETURNING m.id, m.body, m.edited_at`,
            [body.trim(), messageId, userId]
        );

        if (result.rowCount !== 1) {
            res.status(404).json({
                success: false,
                message: "Message not found or you cannot edit it."
            });
            return;
        }

        res.json({
            success: true,
            message: result.rows[0]
        });
    } catch (error) {
        console.error("MSW Chat message edit failed:", error);
        res.status(500).json({
            success: false,
            message: "Unable to edit message."
        });
    }
});


// =========================================
// SOFT DELETE CHAT MESSAGE
// =========================================

router.delete("/api/chat/messages/:id", async (req, res) => {
    const messageId = req.params.id;
    const userId = currentUserId(req);

    if (!validId(messageId)) {
        res.status(400).json({
            success: false,
            message: "Invalid message ID."
        });
        return;
    }

    try {
        const result = await pool.query(
            `UPDATE chat_messages m
             SET deleted_at = NOW(),
                 body = NULL
             WHERE m.id = $1
               AND m.sender_id = $2
               AND m.message_type <> 'system'
               AND m.deleted_at IS NULL
               AND EXISTS (
                   SELECT 1
                   FROM chat_conversation_members cm
                   WHERE cm.conversation_id = m.conversation_id
                     AND cm.user_id = $2
                     AND cm.left_at IS NULL
               )
             RETURNING m.id`,
            [messageId, userId]
        );

        if (result.rowCount !== 1) {
            res.status(404).json({
                success: false,
                message: "Message not found or you cannot delete it."
            });
            return;
        }

        res.json({
            success: true,
            message: "Message deleted."
        });
    } catch (error) {
        console.error("MSW Chat message deletion failed:", error);
        res.status(500).json({
            success: false,
            message: "Unable to delete message."
        });
    }
});


// =========================================
// ADD MESSAGE REACTION
// =========================================

const allowedChatReactions = ["\u{1F44D}", "\u2764\uFE0F", "\u{1F602}", "\u{1F62E}", "\u{1F622}", "\u{1F64F}"];

router.post("/api/chat/messages/:id/reactions", async (req, res) => {
    const messageId = req.params.id;
    const userId = currentUserId(req);
    const emoji = req.body?.emoji;

    if (!validId(messageId)) {
        res.status(400).json({
            success: false,
            message: "Invalid message ID."
        });
        return;
    }

    if (
        typeof emoji !== "string" ||
        !allowedChatReactions.includes(emoji)
    ) {
        res.status(400).json({
            success: false,
            message: "Unsupported reaction."
        });
        return;
    }

    try {
        const result = await pool.query(
            `INSERT INTO chat_message_reactions (message_id, user_id, emoji)
             SELECT m.id, $2, $3
             FROM chat_messages m
             WHERE m.id = $1
               AND m.deleted_at IS NULL
               AND m.message_type <> 'system'
               AND EXISTS (
                   SELECT 1
                   FROM chat_conversation_members cm
                   WHERE cm.conversation_id = m.conversation_id
                     AND cm.user_id = $2
                     AND cm.left_at IS NULL
               )
             ON CONFLICT (message_id, user_id, emoji) DO NOTHING
             RETURNING id`,
            [messageId, userId, emoji]
        );

        if (result.rowCount === 0) {
            const check = await pool.query(
                `SELECT 1
                 FROM chat_messages m
                 INNER JOIN chat_conversation_members cm
                    ON cm.conversation_id = m.conversation_id
                 WHERE m.id = $1
                   AND m.deleted_at IS NULL
                   AND m.message_type <> 'system'
                   AND cm.user_id = $2
                   AND cm.left_at IS NULL`,
                [messageId, userId]
            );

            if (check.rowCount !== 1) {
                res.status(404).json({
                    success: false,
                    message: "Message not found."
                });
                return;
            }
        }

        res.json({ success: true });
    } catch (error) {
        console.error("MSW Chat reaction add failed:", error);
        res.status(500).json({
            success: false,
            message: "Unable to add reaction."
        });
    }
});


// =========================================
// REMOVE OWN MESSAGE REACTION
// =========================================

router.delete("/api/chat/messages/:id/reactions", async (req, res) => {
    const messageId = req.params.id;
    const userId = currentUserId(req);
    const emoji = req.body?.emoji;

    if (!validId(messageId)) {
        res.status(400).json({
            success: false,
            message: "Invalid message ID."
        });
        return;
    }

    if (
        typeof emoji !== "string" ||
        !allowedChatReactions.includes(emoji)
    ) {
        res.status(400).json({
            success: false,
            message: "Unsupported reaction."
        });
        return;
    }

    try {
        const result = await pool.query(
            `DELETE FROM chat_message_reactions r
             USING chat_messages m
             WHERE r.message_id = m.id
               AND m.id = $1
               AND r.user_id = $2
               AND m.deleted_at IS NULL
               AND EXISTS (
                   SELECT 1
                   FROM chat_conversation_members cm
                   WHERE cm.conversation_id = m.conversation_id
                     AND cm.user_id = $2
                     AND cm.left_at IS NULL
               )
             RETURNING r.id`,
            [messageId, userId]
        );

        res.json({
            success: true,
            removed: (result.rowCount ?? 0) > 0
        });
    } catch (error) {
        console.error("MSW Chat reaction removal failed:", error);
        res.status(500).json({
            success: false,
            message: "Unable to remove reaction."
        });
    }
});

export function createChatRouter() {
    return router;
}
