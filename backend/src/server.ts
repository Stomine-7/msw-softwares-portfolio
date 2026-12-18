

import "dotenv/config";

import express, { NextFunction, Request, Response } from "express";
import cors from "cors";
import helmet from "helmet";
import session from "express-session";
import connectPgSimple from "connect-pg-simple";
import rateLimit from "express-rate-limit";
import bcrypt from "bcryptjs";
import { Resend } from "resend";
import { requireAdmin, requireUser, requirePermission, getAdminAccess } from "./auth";
import { createExtraRouter } from "./extra-routes";
import { createChatRouter } from "./chat-routes";
import {
    createSiteSettingsRouter,
    getPublicSiteLogoPath
} from "./site-settings-routes";
import { createUpdatesRouter } from "./updates-routes";

import {
    initiateDarajaStkPush,
    normalizeDarajaPhone,
    queryDarajaStkPush
} from "./daraja";
import {
    classifyDarajaQueryResult,
    classifyDarajaResultCode,
    extractDarajaSenderFirstName,
    maskPhoneNumber,
    validateDarajaCallbackMetadata
} from "./mpesa-payment";

import path from "node:path";
import { createHash, createHmac, timingSafeEqual, randomBytes, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { pool } from "./db";


// Resend email configuration
const resendApiKey = process.env.RESEND_API_KEY;
const resendFromEmail = process.env.RESEND_FROM_EMAIL;

if (!resendApiKey || !resendFromEmail) {
    throw new Error("Resend email configuration is missing.");
}

const resend = new Resend(resendApiKey);

// Valid bcrypt hash used to equalize login timing for unknown accounts.
const DUMMY_PASSWORD_HASH = bcrypt.hashSync("timing-equalizer-password", 12);

/** Constant-time string comparison. */
function safeEqual(a: string, b: string): boolean {
    const hashA = createHash("sha256").update(a).digest();
    const hashB = createHash("sha256").update(b).digest();
    return timingSafeEqual(hashA, hashB);
}

/** Ask Safaricom directly what happened to an STK push. */
async function confirmDarajaPayment(
    checkoutRequestId: string,
    merchantRequestId: string
): Promise<"success" | "failed" | "pending"> {
    try {
        const q = await queryDarajaStkPush(checkoutRequestId);
        return classifyDarajaQueryResult(
            q,
            checkoutRequestId,
            merchantRequestId
        );
    } catch (error) {
        console.error("Daraja confirmation query failed:", error);
        return "pending";
    }
}

function getDarajaSenderFirstName(gatewayResponse: unknown): string | null {
    try {
        const response = typeof gatewayResponse === "string"
            ? JSON.parse(gatewayResponse)
            : gatewayResponse;

        if (response?.source !== "daraja_callback") return null;
        return extractDarajaSenderFirstName(response.metadata);
    } catch {
        return null;
    }
}

function getReceiptLogoUrl(logoPath: string | null): string | null {
    if (
        !logoPath ||
        !/^\/assets\/site-settings\/site-logo-[a-f0-9-]+\.webp$/.test(logoPath)
    ) {
        return null;
    }

    const configuredOrigins = [
        process.env.API_PUBLIC_URL?.trim(),
        process.env.MPESA_CALLBACK_URL?.trim(),
        process.env.FRONTEND_URL?.trim()
    ].filter((value): value is string => Boolean(value));

    for (const configuredOrigin of configuredOrigins) {
        try {
            const origin = new URL(configuredOrigin);
            if (
                !["http:", "https:"].includes(origin.protocol) ||
                origin.username ||
                origin.password
            ) {
                throw new Error("The public asset origin must be an HTTP(S) URL without credentials.");
            }
            const logoUrl = new URL(logoPath, origin.origin);
            logoUrl.searchParams.set("v", "2");
            return logoUrl.href;
        } catch (error) {
            console.error(
                "Could not use a configured public origin for the contribution receipt logo:",
                error instanceof Error ? error.message : "Invalid URL."
            );
        }
    }

    if (configuredOrigins.length === 0) {
        console.error(
            "Contribution receipt logo omitted; configure API_PUBLIC_URL for the backend asset origin."
        );
    }
    return null;
}

/**
 * Send one receipt for a confirmed contribution.
 * The database claim prevents concurrent callbacks/verification requests
 * from sending duplicate messages. Resend idempotency protects retries.
 */
async function sendContributionReceipt(paymentId: number | string): Promise<void> {
    let claimedPayment: any = null;

    try {
        const claim = await pool.query(
            `UPDATE coffee_payments
             SET receipt_email_status = 'sending',
                 receipt_email_attempted_at = NOW(),
                 receipt_email_error = NULL,
                 updated_at = NOW()
             WHERE id = $1
               AND status = 'success'
               AND (
                    payment_provider <> 'daraja'
                    OR NULLIF(mpesa_receipt_number, '') IS NOT NULL
               )
               AND (
                    receipt_email_status IN ('pending', 'failed')
                    OR (
                        receipt_email_status = 'sending'
                        AND receipt_email_attempted_at <
                            NOW() - INTERVAL '15 minutes'
                    )
               )
             RETURNING
                id,
                reference,
                customer_email,
                customer_phone,
                amount_kes,
                payment_provider,
                mpesa_receipt_number,
                gateway_response,
                paid_at`,
            [paymentId]
        );

        if (claim.rowCount === 0) {
            return;
        }

        claimedPayment = claim.rows[0];

        const providerName =
            claimedPayment.payment_provider === "daraja"
                ? "M-Pesa (Safaricom Daraja)"
                : "Paystack";

        const amount = Number(claimedPayment.amount_kes).toLocaleString(
            "en-KE",
            { maximumFractionDigits: 0 }
        );

        const receiptLine = claimedPayment.mpesa_receipt_number
            ? `M-Pesa receipt: ${claimedPayment.mpesa_receipt_number}`
            : "";
        const senderFirstName = claimedPayment.payment_provider === "daraja"
            ? getDarajaSenderFirstName(claimedPayment.gateway_response)
            : null;
        const thankYou = senderFirstName
            ? `Thank you, ${senderFirstName}.`
            : "Thank you for your contribution.";
        const maskedPhone = maskPhoneNumber(claimedPayment.customer_phone);

        const htmlEscapes: Record<string, string> = {
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;"
        };
        const safe = (value: unknown): string =>
            String(value ?? "").replace(/[&<>"']/g, (character) =>
                htmlEscapes[character] || character
            );

        let receiptLogoUrl: string | null = null;
        try {
            receiptLogoUrl = getReceiptLogoUrl(await getPublicSiteLogoPath());
        } catch (error) {
            console.error("Could not load the site logo for the contribution receipt:", error);
        }

        const receiptLogoCell = receiptLogoUrl
            ? `<td width="80" align="right" valign="top" style="width:80px;padding-left:16px;"><img src="${safe(receiptLogoUrl)}" alt="MSW Portfolio logo" width="64" height="64" style="display:block;width:64px;height:64px;object-fit:contain;"></td>`
            : "";

        const subject = "Contribution received | MSW Portfolio";
        const text = [
            thankYou,
            "",
            `Amount: KES ${amount}`,
            `Phone number: ${maskedPhone}`,
            `Payment method: ${providerName}`,
            `Payment reference: ${claimedPayment.reference}`,
            receiptLine,
            "",
            "Your payment was received successfully.",
            "MSW Portfolio"
        ].filter(Boolean).join("\n");

        const { data, error } = await resend.emails.send(
            {
                from: resendFromEmail!,
                to: [claimedPayment.customer_email],
                subject,
                text,
                html: `
<!DOCTYPE html>
<html>
<body style="margin:0;padding:32px 16px;background:#f5f7fa;font-family:Arial,Helvetica,sans-serif;color:#253044;">
 <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:560px;margin:0 auto;background:#ffffff;">
   <tr>
     <td style="padding:28px 30px 20px;border-bottom:1px solid #e7ebf0;">
       <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
         <tr>
           <td valign="top">
             <p style="margin:0;color:#334155;font-size:14px;font-weight:700;letter-spacing:0.04em;">MSW PORTFOLIO</p>
             <h1 style="margin:20px 0 8px;color:#172033;font-size:23px;line-height:1.3;font-weight:600;">Contribution received</h1>
             <p style="margin:0;color:#586579;font-size:15px;line-height:1.6;">${safe(thankYou)} Your payment was received successfully.</p>
           </td>
           ${receiptLogoCell}
         </tr>
       </table>
     </td>
   </tr>
   <tr>
     <td style="padding:22px 30px 26px;">
       <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="font-size:14px;line-height:1.5;">
         <tr>
           <td style="padding:9px 12px 9px 0;color:#647084;">Amount</td>
           <td align="right" style="padding:9px 0;color:#172033;font-weight:600;">KES ${safe(amount)}</td>
         </tr>
         <tr>
           <td style="padding:9px 12px 9px 0;color:#647084;border-top:1px solid #edf0f4;">Phone number</td>
           <td align="right" style="padding:9px 0;color:#253044;border-top:1px solid #edf0f4;">${safe(maskedPhone)}</td>
         </tr>
         <tr>
           <td style="padding:9px 12px 9px 0;color:#647084;border-top:1px solid #edf0f4;">Payment method</td>
           <td align="right" style="padding:9px 0;color:#253044;border-top:1px solid #edf0f4;">${safe(providerName)}</td>
         </tr>
         <tr>
           <td style="padding:9px 12px 9px 0;color:#647084;border-top:1px solid #edf0f4;">Payment reference</td>
           <td align="right" style="padding:9px 0;color:#253044;border-top:1px solid #edf0f4;word-break:break-word;">${safe(claimedPayment.reference)}</td>
         </tr>
         ${receiptLine ? `<tr>
           <td style="padding:9px 12px 0 0;color:#647084;border-top:1px solid #edf0f4;">M-Pesa receipt</td>
           <td align="right" style="padding:9px 0 0;color:#253044;border-top:1px solid #edf0f4;">${safe(claimedPayment.mpesa_receipt_number)}</td>
         </tr>` : ""}
       </table>
     </td>
   </tr>
   <tr>
     <td style="padding:16px 30px;border-top:1px solid #e7ebf0;color:#768195;font-size:12px;line-height:1.5;">
       This email confirms your successful contribution. Please keep it for your records.
     </td>
   </tr>
 </table>
</body>
</html>`
            },
            {
                idempotencyKey:
                    claimedPayment.payment_provider === "daraja"
                        ? `coffee-contribution-receipt-${claimedPayment.id}-${claimedPayment.mpesa_receipt_number}`
                        : `coffee-contribution-receipt-${claimedPayment.id}`
            }
        );

        if (error || !data?.id) {
            throw new Error(error?.message || "Resend did not return an email ID.");
        }

        await pool.query(
            `UPDATE coffee_payments
             SET receipt_email_status = 'sent',
                 receipt_email_id = $1,
                 receipt_email_sent_at = NOW(),
                 receipt_email_error = NULL,
                 updated_at = NOW()
             WHERE id = $2
               AND receipt_email_status = 'sending'`,
            [data.id, claimedPayment.id]
        );

    } catch (error) {
        const message = error instanceof Error
            ? error.message
            : "Unknown receipt email error.";

        console.error("Contribution receipt email failed:", {
            paymentId,
            message
        });

        if (claimedPayment?.id) {
            try {
                await pool.query(
                    `UPDATE coffee_payments
                     SET receipt_email_status = 'failed',
                         receipt_email_error = $1,
                         updated_at = NOW()
                     WHERE id = $2
                       AND receipt_email_status = 'sending'`,
                    [message.slice(0, 2000), claimedPayment.id]
                );
            } catch (databaseError) {
                console.error("Could not save contribution receipt failure:", databaseError);
            }
        }
        // Receipt delivery must never reverse or fail a confirmed payment.
    }
}

const resendWebhookSecret = process.env.RESEND_WEBHOOK_SECRET;

if (!resendWebhookSecret) {
    console.warn("RESEND_WEBHOOK_SECRET is not set; Resend delivery webhooks are disabled.");
}

// Ensure the session secret is configured
if (!process.env.SESSION_SECRET) {
    throw new Error("SESSION_SECRET is missing from the .env file.");
}

const app = express();
const PORT = Number(process.env.PORT || 3000);

// Trust the production reverse proxy when deployed
if (process.env.NODE_ENV === "production") {
    app.set("trust proxy", Number(process.env.TRUST_PROXY_HOPS || 1));
}

// PostgreSQL session store
const PgSession = connectPgSimple(session);

const sessionStore = new PgSession({
    pool,
    tableName: "user_sessions",
    createTableIfMissing: true
});

// Security headers
app.use(helmet());

// Cross-Origin Resource Sharing.
// Set CORS_ORIGINS in .env as a comma-separated list of exact origins,
// e.g. CORS_ORIGINS=https://www.example.com,https://example.com
const allowedOrigins = (
    process.env.CORS_ORIGINS ??
    "http://127.0.0.1:5500,http://localhost:5500"
)
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

app.use(cors((req, callback) => {
    const publicFileReadPath = ["/api/site-settings", "/api/updates"].includes(req.path);
    const origin = req.get("Origin");
    let isLocalOrigin = false;
    if (origin && origin !== "null") {
        try {
            const parsedOrigin = new URL(origin);
            isLocalOrigin =
                ["http:", "https:"].includes(parsedOrigin.protocol) &&
                ["localhost", "127.0.0.1", "[::1]"].includes(parsedOrigin.hostname);
        } catch {
            isLocalOrigin = false;
        }
    }

    const publicFileRead =
        (origin === "null" || isLocalOrigin) &&
        publicFileReadPath &&
        (
            req.method === "GET" ||
            (
                req.method === "OPTIONS" &&
                req.get("Access-Control-Request-Method") === "GET"
            )
        );

    callback(null, publicFileRead
        ? {
            origin: origin!,
            methods: ["GET"],
            allowedHeaders: ["Cache-Control", "Pragma"],
            credentials: false
        }
        : {
            origin: allowedOrigins,
            methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
            allowedHeaders: ["Content-Type", "Idempotency-Key"],
            credentials: true
        });
}));


// =============================================
// RESEND EMAIL DELIVERY WEBHOOK
// =============================================

app.post(
    "/api/webhooks/resend",
    express.raw({
        type: "application/json",
        limit: "1mb"
    }),
    async (req: Request, res: Response) => {

        if (!resendWebhookSecret) {
            res.status(503).json({
                success: false,
                message: "Webhook verification is not configured."
            });
            return;
        }

        const webhookId = req.get("svix-id");
        const webhookTimestamp = req.get("svix-timestamp");
        const webhookSignature = req.get("svix-signature");

        if (
            !webhookId ||
            !webhookTimestamp ||
            !webhookSignature ||
            !Buffer.isBuffer(req.body)
        ) {
            res.status(400).json({
                success: false,
                message: "Invalid webhook request."
            });
            return;
        }

        // Verify the original, unmodified request body.
        let event;

        try {
            event = resend.webhooks.verify({
                payload: req.body.toString("utf8"),
                headers: {
                    id: webhookId,
                    timestamp: webhookTimestamp,
                    signature: webhookSignature
                },
                webhookSecret: resendWebhookSecret
            });
        } catch {
            console.warn("Rejected invalid Resend webhook signature.");

            res.status(400).json({
                success: false,
                message: "Webhook signature verification failed."
            });
            return;
        }

        // Extract the Resend email ID where available.
        const emailId =
            "email_id" in event.data &&
            typeof event.data.email_id === "string"
                ? event.data.email_id
                : null;

        let newStatus: string | null = null;
        let statusDetails: string | null = null;

        // Map Resend events to our database statuses.
        switch (event.type) {

            case "email.delivered":
                newStatus = "delivered";
                break;

            case "email.delivery_delayed":
                newStatus = "delivery_delayed";
                break;

            case "email.bounced":
                newStatus = "bounced";
                statusDetails = event.data.bounce.message;
                break;

            case "email.complained":
                newStatus = "complained";
                statusDetails = "Recipient reported the email as spam.";
                break;

            case "email.failed":
                newStatus = "failed";
                statusDetails = event.data.failed.reason;
                break;

            case "email.suppressed":
                newStatus = "failed";
                statusDetails = "Email was suppressed by Resend.";
                break;

            default:
                // Other verified events are recorded but do not
                // change the delivery status.
                break;
        }

        let client;

        try {
            client = await pool.connect();

            await client.query("BEGIN");

            // Save each event only once.
            const savedEvent = await client.query(
                `INSERT INTO resend_webhook_events
                    (event_id, event_type, resend_email_id)
                 VALUES ($1, $2, $3)
                 ON CONFLICT (event_id) DO NOTHING
                 RETURNING id`,
                [webhookId, event.type, emailId]
            );

            // Resend may retry the same event.
            if (savedEvent.rowCount === 0) {
                await client.query("COMMIT");

                res.status(200).json({
                    success: true,
                    duplicate: true
                });
                return;
            }

            if (emailId && newStatus) {

                await client.query(
                    `UPDATE message_replies
                     SET delivery_status = CASE

                         WHEN $2 = 'complained'
                             THEN 'complained'

                         WHEN $2 = 'bounced'
                              AND delivery_status <> 'complained'
                             THEN 'bounced'

                         WHEN $2 = 'delivered'
                              AND delivery_status NOT IN
                                  ('bounced', 'complained', 'failed')
                             THEN 'delivered'

                         WHEN $2 = 'delivery_delayed'
                              AND delivery_status IN
                                  ('pending', 'sent', 'delivery_delayed')
                             THEN 'delivery_delayed'

                         WHEN $2 = 'failed'
                              AND delivery_status NOT IN
                                  ('delivered', 'bounced', 'complained')
                             THEN 'failed'

                         ELSE delivery_status
                     END,

                     error_message = CASE
    WHEN $3::text IS NOT NULL THEN $3::text
    WHEN $2 = 'delivered' THEN NULL
    ELSE error_message
END

                     WHERE resend_email_id = $1`,
                    [emailId, newStatus, statusDetails]
                );
            }

            await client.query("COMMIT");

            res.status(200).json({
                success: true,
                processed: true
            });

        } catch (error) {

    if (client) {
        try {
            await client.query("ROLLBACK");
        } catch (rollbackError) {
            console.error(
                "Webhook rollback failed:",
                rollbackError
            );
        }
    }

    console.error(
        "RESEND WEBHOOK DATABASE/PROCESSING ERROR:",
        error instanceof Error
            ? {
                name: error.name,
                message: error.message,
                stack: error.stack
            }
            : error
    );

    res.status(500).json({
        success: false,
        message: "Webhook processing failed."
    });

} finally {
    client?.release();
}
    }
);

// =============================================
// END RESEND WEBHOOK
// =============================================

// =============================================
// PAYSTACK PAYMENT WEBHOOK
// =============================================


app.post(
    "/api/webhooks/paystack",
    express.raw({
        type: "application/json",
        limit: "1mb"
    }),
    async (req: Request, res: Response) => {
        const secretKey = process.env.PAYSTACK_SECRET_KEY;
        const signature = req.get("x-paystack-signature");

        if (!secretKey) {
            res.status(503).json({
                success: false,
                message: "Paystack configuration is missing."
            });
            return;
        }

        if (!Buffer.isBuffer(req.body) || !signature) {
            res.status(401).json({
                success: false,
                message: "Invalid webhook request."
            });
            return;
        }

        try {
            const expectedSignature = createHmac(
                "sha512",
                secretKey
            )
                .update(req.body)
                .digest();

            if (
                !/^[a-f0-9]{128}$/i.test(signature) ||
                !timingSafeEqual(
                    expectedSignature,
                    Buffer.from(signature, "hex")
                )
            ) {
                res.status(401).json({
                    success: false,
                    message: "Invalid webhook signature."
                });
                return;
            }

            const event = JSON.parse(req.body.toString("utf8"));

            if (event.event !== "charge.success") {
                res.sendStatus(200);
                return;
            }

            const payment = event.data;

            if (
                payment.status !== "success" ||
                !payment.reference ||
                payment.currency !== "KES" ||
                !Number.isSafeInteger(payment.amount)
            ) {
                res.sendStatus(200);
                return;
            }

            // Finalize a pending payment or safely process
            // a duplicate/late notification for a successful payment.
            const updateResult = await pool.query(
                `WITH original AS (
                    SELECT id, status
                    FROM coffee_payments
                    WHERE reference = $3
                      AND amount_kes * 100 = $4
                      AND currency = $5
                      AND payment_provider = 'paystack'
                      AND status IN ('pending', 'success')
                    FOR UPDATE
                ),
                updated AS (
                    UPDATE coffee_payments AS cp
                    SET
                        status = 'success',
                        paystack_status = $1,
                        gateway_response = COALESCE(
                            $2,
                            cp.gateway_response
                        ),
                        paid_at = COALESCE(cp.paid_at, NOW()),
                        updated_at = NOW()
                    FROM original AS o
                    WHERE cp.id = o.id
                    RETURNING cp.id
                )
                SELECT
                    updated.id,
                    original.status AS previous_status
                FROM updated
                JOIN original ON original.id = updated.id`,
                [
                    payment.status,
                    payment.gateway_response || null,
                    payment.reference,
                    payment.amount,
                    payment.currency
                ]
            );

            if (updateResult.rows.length === 0) {
                console.warn(
                    "Paystack webhook received but no matching payment was updated:",
                    payment.reference
                );

                res.sendStatus(200);
                return;
            }

            const updatedPayment = updateResult.rows[0];

            if (updatedPayment.previous_status === "pending") {
                console.log(
                    "Paystack payment successfully verified:",
                    payment.reference
                );

                void sendContributionReceipt(updatedPayment.id).catch(error => {
                    console.error(
                        "Paystack receipt email failed:",
                        error
                    );
                });
            } else {
                console.log(
                    "Duplicate or late Paystack notification processed:",
                    payment.reference
                );
            }

            res.sendStatus(200);

        } catch (error) {
            console.error("Paystack webhook processing error:", error);

            res.status(500).json({
                success: false,
                message: "Webhook processing failed."
            });
        }
    }
);


// =============================================
// END PAYSTACK PAYMENT WEBHOOK
// =============================================


// Request body parsing
app.use(express.json({ limit: "20kb" }));

// Administrator dashboard (static files, same origin as the API)
app.use(
    "/admin",
    express.static(path.resolve(process.cwd(), "src", "admin"), {
        index: "index.html",
        maxAge: "5m"
    })
);

// Public static assets required by the administrator dashboard.
// The uploaded site logo is intentionally embedded by pages on the public
// frontend, which may be served from a different origin than this API.
app.use("/assets/site-settings", (_req, res, next) => {
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    next();
});

app.use(
    "/assets",
    express.static(path.resolve(process.cwd(), "..", "assets"), {
        maxAge: "1h",
        dotfiles: "deny"
    })
);

app.use(
    "/js",
    express.static(path.resolve(process.cwd(), "..", "js"), {
        maxAge: "5m",
        dotfiles: "deny"
    })
);

// Serve the shared notification stylesheet.
app.get("/notifications.css", (_req, res) => {
    res.sendFile(
        path.resolve(process.cwd(), "..", "notifications.css")
    );
});
// =============================================
// DARAJA M-PESA PAYMENT CALLBACK
// =============================================

app.post(
    "/api/webhooks/daraja",
    async (req: Request, res: Response) => {
        try {
            // Safaricom does not sign callbacks, so the callback URL itself
            // carries a secret: MPESA_CALLBACK_URL=https://host/api/webhooks/daraja?token=<MPESA_CALLBACK_SECRET>
            const callbackSecret = process.env.MPESA_CALLBACK_SECRET;

            if (!callbackSecret) {
                console.error("MPESA_CALLBACK_SECRET is not set; rejecting Daraja callback.");
                res.sendStatus(503);
                return;
            }

            const suppliedToken =
                typeof req.query.token === "string" ? req.query.token : "";

            if (!safeEqual(suppliedToken, callbackSecret)) {
                console.warn("Rejected Daraja callback with an invalid token.");
                res.sendStatus(403);
                return;
            }

            const callback = req.body?.Body?.stkCallback;

            if (!callback) {
                res.status(400).json({
                    success: false,
                    message: "Invalid Daraja callback payload."
                });
                return;
            }

            const merchantRequestId = callback.MerchantRequestID;
            const checkoutRequestId = callback.CheckoutRequestID;
            const resultCode = String(callback.ResultCode ?? "");
            const resultDescription = String(callback.ResultDesc || "");

            if (
                typeof merchantRequestId !== "string" ||
                typeof checkoutRequestId !== "string" ||
                !/^\d+$/.test(resultCode) ||
                !/^ws_CO_[A-Za-z0-9]+$/.test(checkoutRequestId)
            ) {
                res.status(400).json({
                    success: false,
                    message: "Invalid Daraja callback identifiers."
                });
                return;
            }

            const paymentResult = await pool.query(
                `SELECT id, amount_kes, customer_phone, status
                 FROM coffee_payments
                 WHERE payment_provider = 'daraja'
                   AND checkout_request_id = $1
                   AND merchant_request_id = $2
                 LIMIT 1`,
                [checkoutRequestId, merchantRequestId]
            );

            if (paymentResult.rowCount === 0) {
                console.warn("Unmatched Daraja callback:", checkoutRequestId);
                res.sendStatus(200);
                return;
            }

            const payment = paymentResult.rows[0];

            if (
                payment.status !== "pending" &&
                payment.status !== "success"
            ) {
                res.sendStatus(200);
                return;
            }

            const callbackMetadata = callback.CallbackMetadata?.Item ?? null;

            const gatewayResponse = JSON.stringify({
                source: "daraja_callback",
                merchantRequestId,
                checkoutRequestId,
                resultCode,
                resultDescription,
                metadata: callbackMetadata
            });

            const callbackOutcome = classifyDarajaResultCode(resultCode);

            if (callbackOutcome === "pending") {
                await pool.query(
                    `UPDATE coffee_payments
                     SET result_code = $1,
                         result_description = $2,
                         gateway_response = $3,
                         updated_at = NOW()
                     WHERE id = $4
                       AND status = 'pending'
                       AND payment_provider = 'daraja'`,
                    [resultCode, resultDescription, gatewayResponse, payment.id]
                );

                res.sendStatus(200);
                return;
            }

            // Final unsuccessful callback.
            if (callbackOutcome === "failed") {
                await pool.query(
                    `UPDATE coffee_payments
                     SET status = 'failed',
                         result_code = $1,
                         result_description = $2,
                         gateway_response = $3,
                         updated_at = NOW()
                     WHERE id = $4
                       AND status = 'pending'
                       AND payment_provider = 'daraja'
                       AND checkout_request_id = $5
                       AND merchant_request_id = $6`,
                    [
                        resultCode,
                        resultDescription,
                        gatewayResponse,
                        payment.id,
                        checkoutRequestId,
                        merchantRequestId
                    ]
                );

                console.log("Daraja payment failed:", checkoutRequestId);
                res.sendStatus(200);
                return;
            }

            // A successful callback must include transaction metadata.
            if (!Array.isArray(callbackMetadata)) {
                console.warn("Daraja success callback has no metadata:", checkoutRequestId);
                res.sendStatus(200);
                return;
            }

            const receiptNumber = validateDarajaCallbackMetadata(
                callbackMetadata,
                Number(payment.amount_kes),
                normalizeDarajaPhone(payment.customer_phone) ?? "",
                normalizeDarajaPhone
            );

            if (!receiptNumber) {
                console.error(
                    "Daraja callback metadata validation failed:",
                    checkoutRequestId
                );

                await pool.query(
                    `UPDATE coffee_payments
                     SET result_code = $1,
                         result_description = $2,
                         gateway_response = $3,
                         updated_at = NOW()
                     WHERE id = $4
                       AND status = 'pending'
                       AND payment_provider = 'daraja'`,
                    [
                        resultCode,
                        "Successful callback received, but metadata validation failed.",
                        gatewayResponse,
                        payment.id
                    ]
                );

                res.sendStatus(200);
                return;
            }

            // Never trust a callback alone: confirm the result directly
            // with Safaricom before recording money as received.
            const confirmation = await confirmDarajaPayment(
                checkoutRequestId,
                merchantRequestId
            );

            if (confirmation !== "success") {
                console.warn(
                    "Daraja callback could not be confirmed yet:",
                    checkoutRequestId,
                    confirmation
                );

                // Keep the callback data; the verification endpoint or the
                // background reconciler finalizes the payment later.
                await pool.query(
                    `UPDATE coffee_payments
                     SET result_code = $1,
                         result_description = $2,
                         gateway_response = $3,
                         updated_at = NOW()
                     WHERE id = $4
                       AND status = 'pending'
                       AND payment_provider = 'daraja'`,
                    [
                        resultCode,
                        "Callback received; awaiting confirmation from Safaricom.",
                        gatewayResponse,
                        payment.id
                    ]
                );

                res.sendStatus(200);
                return;
            }

// Finalize a pending payment or save a late receipt
// for a payment already confirmed by reconciliation.
const updateResult = await pool.query(
    `WITH original AS (
         SELECT id, status
         FROM coffee_payments
         WHERE id = $4
           AND payment_provider = 'daraja'
           AND status IN ('pending', 'success')
           AND checkout_request_id = $5
           AND merchant_request_id = $6
         FOR UPDATE
     ),
     updated AS (
         UPDATE coffee_payments AS cp
         SET status = 'success',
             mpesa_receipt_number = COALESCE(
                 NULLIF(cp.mpesa_receipt_number, ''),
                 $1
             ),
             receipt_email_status = CASE
                 WHEN cp.receipt_email_status = 'sent'
                      AND NULLIF(cp.mpesa_receipt_number, '') IS NULL
                 THEN 'pending'
                 ELSE cp.receipt_email_status
             END,
             result_code = '0',
             result_description = $2,
             gateway_response = $3,
             paid_at = COALESCE(cp.paid_at, NOW()),
             updated_at = NOW()
         FROM original AS o
         WHERE cp.id = o.id
         RETURNING cp.id
     )
     SELECT updated.id, original.status AS previous_status
     FROM updated
     JOIN original ON original.id = updated.id`,
    [
        receiptNumber,
        resultDescription,
        gatewayResponse,
        payment.id,
        checkoutRequestId,
        merchantRequestId
    ]
);

if (updateResult.rowCount === 0) {
    console.warn(
        "Daraja payment could not be updated:",
        checkoutRequestId
    );
    res.sendStatus(200);
    return;
}

console.log(
    updateResult.rows[0].previous_status === "pending"
        ? "Daraja payment successfully verified:"
        : "Late Daraja callback receipt saved:",
    checkoutRequestId,
    receiptNumber
);

void sendContributionReceipt(payment.id).catch(error => {
    console.error("Daraja receipt email failed:", error);
});

res.sendStatus(200);

        } catch (error) {
            console.error("Daraja callback processing error:", error);

            res.status(500).json({
                success: false,
                message: "Daraja callback processing failed."
            });
        }
    }
);

// END DARAJA M-PESA PAYMENT CALLBACK


// Session configuration
app.use(session({
    name: "msw.sid",
    secret: process.env.SESSION_SECRET,
    store: sessionStore,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        maxAge: 30 * 60 * 1000
    }
}));

// Limit repeated authentication attempts
const authRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    skipSuccessfulRequests: true,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
        success: false,
        message: "Too many login attempts. Please try again later."
    }
});


// =============================================
// BUY ME A COFFEE - PAYSTACK M-PESA
// =============================================

// Limit repeated coffee payment requests
const coffeePaymentRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
        success: false,
        message: "Too many payment attempts. Please try again later."
    }
});

// Initiate an M-Pesa STK Push payment
app.post(
    "/api/coffee-payments",
    coffeePaymentRateLimiter,
    async (req: Request, res: Response) => {
        try {
            const secretKey = process.env.PAYSTACK_SECRET_KEY;

            if (!secretKey) {
                res.status(503).json({
                    success: false,
                    message: "Payment service is not configured."
                });
                return;
            }

            const { email, phone, amount } = req.body ?? {};

            // Validate email
            if (
                typeof email !== "string" ||
                email.trim().length > 255 ||
                !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
            ) {
                res.status(400).json({
                    success: false,
                    message: "Please provide a valid email address."
                });
                return;
            }

            // Validate amount in Kenyan shillings
            if (
                !Number.isSafeInteger(amount) ||
                amount < 1 ||
                amount > 50000
            ) {
                res.status(400).json({
                    success: false,
                    message: "Amount must be between KES 1 and KES 50,000."
                });
                return;
            }

            // Accept Kenyan numbers such as 0712345678,
            // 0112345678, 254712345678 or +254712345678.
            if (typeof phone !== "string") {
                res.status(400).json({
                    success: false,
                    message: "Please provide a valid Kenyan M-Pesa number."
                });
                return;
            }

            const normalizedEmail = email.trim().toLowerCase();
            const normalizedDigits = normalizeDarajaPhone(phone);
            const normalizedPhone = normalizedDigits ? `+${normalizedDigits}` : null;

            if (!normalizedPhone) {
                res.status(400).json({
                    success: false,
                    message: "Please enter a valid Kenyan mobile number."
                });
                return;
            }

            // Generate a unique payment reference
            const reference = `MSW-COFFEE-${randomUUID()}`;

            // Save the pending payment before contacting Paystack
            await pool.query(
                `INSERT INTO coffee_payments
                    (
                        reference,
                        customer_email,
                        customer_phone,
                        amount_kes,
                        payment_provider,
                        receipt_email_status
                    )
                 VALUES ($1, $2, $3, $4, 'paystack', 'pending')`,
                [
                    reference,
                    normalizedEmail,
                    normalizedPhone,
                    amount
                ]
            );

            // Initiate Paystack M-Pesa STK Push
            const paystackResponse = await fetch(
                "https://api.paystack.co/charge",
                {
                    method: "POST",
                    headers: {
                        Authorization: `Bearer ${secretKey}`,
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({
                        email: normalizedEmail,
                        amount: amount * 100,
                        currency: "KES",
                        reference,
                        mobile_money: {
                            phone: normalizedPhone,
                            provider: "mpesa"
                        }
                    })
                }
            );

            const paystackData = await paystackResponse.json();

            if (!paystackResponse.ok || !paystackData.status) {
                console.error("Paystack charge initiation response:", {
                    httpStatus: paystackResponse.status,
                    httpOk: paystackResponse.ok,
                    apiStatus: paystackData.status,
                    apiCode: paystackData.code ?? null,
                    apiType: paystackData.type ?? null,
                    apiMessage: paystackData.message ?? null,
                    transactionStatus: paystackData.data?.status ?? null,
                    transactionMessage: paystackData.data?.message ?? null
                });
                await pool.query(
                    `UPDATE coffee_payments
                     SET status = 'failed',
                         paystack_status = 'request_failed',
                         gateway_response = $1,
                         updated_at = NOW()
                     WHERE reference = $2
                       AND status = 'pending'`,
                    [
                        String(paystackData.message || "Payment request failed."),
                        reference
                    ]
                );

                res.status(502).json({
                    success: false,
                    message: "We could not initiate your payment. Please try again."
                });
                return;
            }

            // The STK Push has been initiated, not yet paid.
            res.status(202).json({
                success: true,
                status: paystackData.data?.status || "pending",
                reference,
                message: paystackData.data?.display_text ||
                    "Please check your phone and complete the M-Pesa payment."
            });

        } catch (error) {
            console.error("Coffee payment initiation error:", error);

            res.status(500).json({
                success: false,
                message: "Unable to initiate payment. Please try again."
            });
        }
    }
);

// =============================================
// END BUY ME A COFFEE PAYMENT ENDPOINT
// =============================================


// =============================================
// INITIATE DAR AJA M-PESA STK PUSH
// =============================================

app.post(
    "/api/coffee-payments/daraja",
    coffeePaymentRateLimiter,
    async (req: Request, res: Response) => {
        try {
            const { email, phone, amount } = req.body ?? {};
            const idempotencyKey = req.get("Idempotency-Key") ?? "";

            if (
                !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
                    .test(idempotencyKey)
            ) {
                res.status(400).json({
                    success: false,
                    message: "A valid payment request key is required."
                });
                return;
            }

            // Validate email
            if (
                typeof email !== "string" ||
                email.trim().length > 255 ||
                !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
            ) {
                res.status(400).json({
                    success: false,
                    message: "Please provide a valid email address."
                });
                return;
            }

            // Validate amount in Kenyan shillings
            if (
                !Number.isSafeInteger(amount) ||
                amount < 1 ||
                amount > 50000
            ) {
                res.status(400).json({
                    success: false,
                    message: "Amount must be between KES 1 and KES 50,000."
                });
                return;
            }

            // Normalize and validate Kenyan phone number
            const darajaPhone = normalizeDarajaPhone(phone);

            if (!darajaPhone) {
                res.status(400).json({
                    success: false,
                    message: "Please provide a valid Kenyan M-Pesa number."
                });
                return;
            }

            // Check callback configuration before creating a payment
            if (!process.env.MPESA_CALLBACK_URL) {
                res.status(503).json({
                    success: false,
                    message: "M-Pesa callback URL is not configured."
                });
                return;
            }

            const normalizedEmail = email.trim().toLowerCase();
            const normalizedPhone = `+${darajaPhone}`;

            // Generate our internal payment reference
            const reference = `MSW-COFFEE-${randomUUID()}`;

            // Daraja AccountReference has a 12-character limit
            const accountReference =
                `COFFEE${randomUUID().replace(/-/g, "").slice(0, 6).toUpperCase()}`;

            // Create the payment record before contacting Safaricom. A unique
            // request key makes retries reuse this attempt instead of charging twice.
            const insertResult = await pool.query(
                `INSERT INTO coffee_payments
                    (
                        reference,
                        daraja_idempotency_key,
                        customer_email,
                        customer_phone,
                        amount_kes,
                        payment_provider,
                        receipt_email_status
                    )
                 VALUES ($1, $2, $3, $4, $5, 'daraja', 'pending')
                 ON CONFLICT (daraja_idempotency_key) DO NOTHING
                 RETURNING id, reference`,
                [
                    reference,
                    idempotencyKey,
                    normalizedEmail,
                    normalizedPhone,
                    amount
                ]
            );

            if (insertResult.rowCount === 0) {
                const existingResult = await pool.query(
                    `SELECT id, reference, customer_email, customer_phone,
                            amount_kes, status
                     FROM coffee_payments
                     WHERE daraja_idempotency_key = $1
                     LIMIT 1`,
                    [idempotencyKey]
                );
                const existingPayment = existingResult.rows[0];

                if (!existingPayment) {
                    throw new Error(
                        "Could not retrieve the existing M-Pesa request."
                    );
                }

                if (
                    existingPayment.customer_email !== normalizedEmail ||
                    existingPayment.customer_phone !== normalizedPhone ||
                    Number(existingPayment.amount_kes) !== amount
                ) {
                    res.status(409).json({
                        success: false,
                        reference: existingPayment.reference,
                        message: "This request key belongs to a different payment. Check the original payment status before starting another."
                    });
                    return;
                }

                res.status(202).json({
                    success: true,
                    status: existingPayment.status,
                    provider: "daraja",
                    reference: existingPayment.reference,
                    message: "Reusing the existing M-Pesa payment attempt."
                });
                return;
            }

            try {
                const stkResult = await initiateDarajaStkPush(
                    darajaPhone,
                    amount,
                    accountReference,
                    "CoffeeSupport"
                );

                // Save Safaricom request identifiers
                await pool.query(
                    `UPDATE coffee_payments
                     SET merchant_request_id = $1,
                         checkout_request_id = $2,
                         gateway_response = $3,
                         updated_at = NOW()
                     WHERE reference = $4
                       AND payment_provider = 'daraja'`,
                    [
                        stkResult.merchantRequestId,
                        stkResult.checkoutRequestId,
                        stkResult.responseDescription,
                        reference
                    ]
                );

                res.status(202).json({
                    success: true,
                    status: "pending",
                    provider: "daraja",
                    reference,
                    checkoutRequestId: stkResult.checkoutRequestId,
                    message: stkResult.customerMessage
                });

            } catch (stkError) {
                // Keep the record pending because a network failure
                // may occur after Safaricom has accepted the request.
                console.error("Daraja STK Push initiation error:", stkError);

                await pool.query(
                    `UPDATE coffee_payments
                     SET gateway_response = $1,
                         updated_at = NOW()
                     WHERE reference = $2
                       AND payment_provider = 'daraja'`,
                    [
                        "STK initiation outcome could not be confirmed. Reconciliation required.",
                        reference
                    ]
                );

                res.status(202).json({
                    success: true,
                    status: "pending",
                    provider: "daraja",
                    reference,
                    message: "The M-Pesa request outcome is not yet confirmed. Do not start another payment; check this payment status."
                });
            }

        } catch (error) {
            console.error("Daraja payment endpoint error:", error);

            res.status(500).json({
                success: false,
                message: "Unable to process the M-Pesa payment request."
            });
        }
    }
);

// =============================================
// END DAR AJA M-PESA STK PUSH
// =============================================




// =============================================
// VERIFY BUY ME A COFFEE PAYMENT
// =============================================

const coffeeVerificationRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
        success: false,
        message: "Too many verification requests. Please try again later."
    }
});


app.get(
    "/api/coffee-payments/:reference",
    coffeeVerificationRateLimiter,
    async (req: Request, res: Response) => {
        try {
            const reference = String(req.params.reference ?? "");

            if (!/^MSW-COFFEE-[0-9a-f-]{36}$/i.test(reference)) {
                res.status(400).json({
                    success: false,
                    message: "Invalid payment reference."
                });
                return;
            }

            const paymentResult = await pool.query(
                `SELECT
                    id,
                    reference,
                    amount_kes,
                    currency,
                    status,
                    payment_provider,
                    checkout_request_id,
                    merchant_request_id,
                    customer_phone,
                    mpesa_receipt_number,
                    result_code,
                    result_description,
                    gateway_response,
                    created_at
                 FROM coffee_payments
                 WHERE reference = $1
                 LIMIT 1`,
                [reference]
            );

            if (paymentResult.rows.length === 0) {
                res.status(404).json({
                    success: false,
                    message: "Payment record not found."
                });
                return;
            }

            const payment = paymentResult.rows[0];

            if (
                payment.payment_provider === "daraja" &&
                payment.status === "success" &&
                !payment.mpesa_receipt_number
            ) {
                res.status(200).json({
                    success: true,
                    status: "pending",
                    paymentConfirmed: true,
                    receiptPending: true,
                    reference,
                    message: "Safaricom confirmed the payment. The M-Pesa receipt number is still pending."
                });
                return;
            }

            if (
                payment.status === "success" ||
                payment.status === "failed" ||
                payment.status === "abandoned"
            ) {
                if (payment.status === "success") {
                    await sendContributionReceipt(payment.id);
                }

                res.status(200).json({
                    success: true,
                    status: payment.status,
                    reference,
                    receiptNumber: payment.mpesa_receipt_number ?? null,
                    senderName: payment.payment_provider === "daraja"
                        ? getDarajaSenderFirstName(payment.gateway_response)
                        : null
                });
                return;
            }

            // =====================================
            // DARAJA M-PESA VERIFICATION
            // =====================================

            if (payment.payment_provider === "daraja") {
                if (!payment.checkout_request_id ||
                    !payment.merchant_request_id) {
                    res.status(200).json({
                        success: true,
                        status: "pending",
                        reference,
                        message: "M-Pesa transaction is awaiting provider confirmation."
                    });
                    return;
                }

                let queryResult;

                try {
                    queryResult = await queryDarajaStkPush(
                        payment.checkout_request_id
                    );
                } catch (error) {
                    console.error("Daraja verification query failed:", error);

                    res.status(200).json({
                        success: true,
                        status: "pending",
                        reference,
                        message: "M-Pesa payment verification is still processing."
                    });
                    return;
                }

                const queryOutcome = classifyDarajaQueryResult(
                    queryResult,
                    payment.checkout_request_id,
                    payment.merchant_request_id
                );

                if (queryOutcome === "pending") {
                    res.status(200).json({
                        success: true,
                        status: "pending",
                        reference,
                        message: "M-Pesa payment has not received definitive confirmation."
                    });
                    return;
                }

                if (queryOutcome === "failed") {
                    const failedUpdate = await pool.query(
                        `UPDATE coffee_payments
                         SET status = 'failed',
                             result_code = $1,
                             result_description = $2,
                             gateway_response = $2,
                             updated_at = NOW()
                         WHERE reference = $3
                           AND payment_provider = 'daraja'
                           AND status = 'pending'
                           AND checkout_request_id = $4
                           AND merchant_request_id = $5
                         RETURNING status`,
                        [
                            queryResult.resultCode,
                            queryResult.resultDescription || "M-Pesa transaction failed.",
                            reference,
                            payment.checkout_request_id,
                            payment.merchant_request_id
                        ]
                    );

                    let finalStatus = failedUpdate.rows[0]?.status || "pending";

                    if (failedUpdate.rowCount === 0) {
                        const latest = await pool.query(
                            `SELECT status FROM coffee_payments WHERE reference = $1`,
                            [reference]
                        );
                        finalStatus = latest.rows[0]?.status || "pending";
                    }

                    res.status(200).json({
                        success: true,
                        status: finalStatus,
                        reference
                    });
                    return;
                }

                // A successful query must also be supported by the saved callback metadata.
                let savedCallback: any = null;

                try {
                    const parsedResponse =
                        typeof payment.gateway_response === "string"
                            ? JSON.parse(payment.gateway_response)
                            : payment.gateway_response;

                    if (
                        parsedResponse?.source === "daraja_callback" &&
                        parsedResponse.merchantRequestId === payment.merchant_request_id &&
                        parsedResponse.checkoutRequestId === payment.checkout_request_id &&
                        String(parsedResponse.resultCode) === "0"
                    ) {
                        savedCallback = parsedResponse;
                    }
                } catch (error) {
                    console.error("Could not parse saved Daraja callback:", error);
                }

                const callbackItems = Array.isArray(savedCallback?.metadata)
                    ? savedCallback.metadata
                    : [];

                const callbackReceipt = validateDarajaCallbackMetadata(
                    callbackItems,
                    Number(payment.amount_kes),
                    normalizeDarajaPhone(payment.customer_phone) ?? "",
                    normalizeDarajaPhone
                );
                const callbackDescription =
                    String(savedCallback?.resultDescription || "M-Pesa payment confirmed.");

                const validCallbackMetadata = callbackReceipt !== null;

                // Safaricom itself confirmed success. If the callback never
                // arrived (or was invalid) after a short grace period, finalize
                // from the authenticated query result without a receipt number.
                const paymentAgeMs =
                    Date.now() - new Date(payment.created_at).getTime();

                if (!validCallbackMetadata && paymentAgeMs < 2 * 60 * 1000) {
                    res.status(200).json({
                        success: true,
                        status: "pending",
                        reference,
                        message: "M-Pesa payment is awaiting valid callback metadata."
                    });
                    return;
                }

                const receiptToSave = validCallbackMetadata
                    ? callbackReceipt
                    : null;

                const successUpdate = await pool.query(
                    `UPDATE coffee_payments
                     SET status = 'success',
                         mpesa_receipt_number = COALESCE(
                             NULLIF(mpesa_receipt_number, ''),
                             $1
                         ),
                         result_code = '0',
                         result_description = $2,
                         paid_at = COALESCE(paid_at, NOW()),
                         updated_at = NOW()
                     WHERE reference = $3
                       AND payment_provider = 'daraja'
                       AND status = 'pending'
                       AND checkout_request_id = $4
                       AND merchant_request_id = $5
                     RETURNING status, mpesa_receipt_number`,
                    [
                        receiptToSave,
                        callbackDescription,
                        reference,
                        payment.checkout_request_id,
                        payment.merchant_request_id
                    ]
                );

                if (successUpdate.rows.length > 0) {
                    await sendContributionReceipt(payment.id);

                    const receiptNumber =
                        successUpdate.rows[0].mpesa_receipt_number;
                    res.status(200).json(
                        receiptNumber
                            ? {
                                success: true,
                                status: "success",
                                reference,
                                receiptNumber,
                                senderName: extractDarajaSenderFirstName(
                                    savedCallback?.metadata
                                )
                            }
                            : {
                                success: true,
                                status: "pending",
                                paymentConfirmed: true,
                                receiptPending: true,
                                reference,
                                message: "Safaricom confirmed the payment. The M-Pesa receipt number is still pending."
                            }
                    );
                    return;
                }

                const latestSuccessCheck = await pool.query(
                    `SELECT status, mpesa_receipt_number, gateway_response
                     FROM coffee_payments
                     WHERE reference = $1
                     LIMIT 1`,
                    [reference]
                );

                if (latestSuccessCheck.rows[0]?.status === "success") {
                    await sendContributionReceipt(payment.id);
                }

                const latestStatus =
                    latestSuccessCheck.rows[0]?.status || "pending";
                const latestReceipt =
                    latestSuccessCheck.rows[0]?.mpesa_receipt_number ?? null;
                res.status(200).json(
                    latestStatus === "success" && !latestReceipt
                        ? {
                            success: true,
                            status: "pending",
                            paymentConfirmed: true,
                            receiptPending: true,
                            reference,
                            message: "Safaricom confirmed the payment. The M-Pesa receipt number is still pending."
                        }
                        : {
                            success: true,
                            status: latestStatus,
                            reference,
                            receiptNumber: latestReceipt,
                            senderName: getDarajaSenderFirstName(
                                latestSuccessCheck.rows[0]?.gateway_response
                            )
                        }
                );
                return;

            }

            // =====================================
            // PAYSTACK VERIFICATION
            // =====================================

            if (payment.payment_provider !== "paystack") {
                res.status(409).json({
                    success: false,
                    message: "Unsupported payment provider."
                });
                return;
            }

            const secretKey = process.env.PAYSTACK_SECRET_KEY;

            if (!secretKey) {
                res.status(503).json({
                    success: false,
                    message: "Paystack verification is not configured."
                });
                return;
            }

            const verifyResponse = await fetch(
                "https://api.paystack.co/transaction/verify/" +
                    encodeURIComponent(reference),
                {
                    method: "GET",
                    headers: {
                        Authorization: "Bearer " + secretKey,
                        "Content-Type": "application/json"
                    }
                }
            );

            const verifyData = await verifyResponse.json();

            if (!verifyResponse.ok || !verifyData.status || !verifyData.data) {
                console.error("Paystack transaction verification response:", {
                    httpStatus: verifyResponse.status,
                    httpOk: verifyResponse.ok,
                    apiStatus: verifyData.status,
                    apiCode: verifyData.code ?? null,
                    apiType: verifyData.type ?? null,
                    apiMessage: verifyData.message ?? null
                });

                res.status(502).json({
                    success: false,
                    message: "Unable to verify payment with the payment provider."
                });
                return;
            }

            const transaction = verifyData.data;

            if (
                transaction.reference !== reference ||
                transaction.currency !== "KES" ||
                transaction.amount !== Number(payment.amount_kes) * 100 ||
                typeof transaction.status !== "string"
            ) {
                console.error(
                    "Paystack verification details did not match:",
                    reference
                );

                res.status(409).json({
                    success: false,
                    message: "Payment verification details did not match."
                });
                return;
            }

            const updateResult = await pool.query(
                `UPDATE coffee_payments
                 SET
                    status = CASE
                        WHEN $1 = 'success' THEN 'success'
                        WHEN $1 = 'failed' THEN 'failed'
                        WHEN $1 = 'abandoned' THEN 'abandoned'
                        ELSE status
                    END,
                    paystack_status = $1,
                    gateway_response = $2,
                    paid_at = CASE
                        WHEN $1 = 'success' THEN COALESCE(paid_at, NOW())
                        ELSE paid_at
                    END,
                    updated_at = NOW()
                 WHERE reference = $3
                   AND payment_provider = 'paystack'
                   AND amount_kes * 100 = $4
                   AND currency = 'KES'
                   AND status = 'pending'
                 RETURNING id, status`,
                [
                    transaction.status,
                    transaction.gateway_response || transaction.status,
                    reference,
                    transaction.amount
                ]
            );

            let finalStatus: string;

            if (updateResult.rows.length > 0) {
                finalStatus = updateResult.rows[0].status;

                if (finalStatus === "success") {
                    await sendContributionReceipt(updateResult.rows[0].id);
                }
            } else {
                const latestResult = await pool.query(
                    `SELECT status
                     FROM coffee_payments
                     WHERE reference = $1`,
                    [reference]
                );

                finalStatus = latestResult.rows[0]?.status || "pending";

                if (finalStatus === "success") {
                    await sendContributionReceipt(payment.id);
                }
            }

            res.status(200).json({
                success: true,
                status: finalStatus,
                reference
            });

        } catch (error) {
            console.error("Coffee payment verification error:", error);

            res.status(500).json({
                success: false,
                message: "Unable to verify payment at this time."
            });
        }
    }
);

// =============================================
// END COFFEE PAYMENT VERIFICATION
// =============================================

// Home route
app.get("/", (req: Request, res: Response) => {
    res.status(200).json({
        message: "MSW Portfolio Backend",
        status: "running"
    });
});


// Health check for uptime monitors and load balancers (no internals exposed)
app.get("/healthz", async (_req: Request, res: Response) => {
    try {
        await pool.query("SELECT 1");
        res.status(200).json({ status: "ok" });
    } catch (error) {
        console.error("Health check failed:", error);
        res.status(503).json({ status: "unavailable" });
    }
});

// Administrator-only database diagnostic
app.get("/api/admin/db-test", requireAdmin, async (_req: Request, res: Response) => {
    try {
        const result = await pool.query("SELECT NOW() AS current_time");
        res.status(200).json({ success: true, databaseTime: result.rows[0].current_time });
    } catch (error) {
        console.error("Database connection failed:", error);
        res.status(500).json({ success: false, message: "Database connection failed." });
    }
});

// Validate optional service prices before database insertion or update.
function parseServicePrice(value: unknown): {
    valid: boolean;
    price: number | null;
} {
    if (value === undefined || value === null || value === "") {
        return { valid: true, price: null };
    }

    if (typeof value !== "number" && typeof value !== "string") {
        return { valid: false, price: null };
    }

    const raw = String(value).trim();

    // Supports up to 10 whole-number digits and 2 decimal places.
    if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(raw)) {
        return { valid: false, price: null };
    }

    const price = Number(raw);

    if (!Number.isFinite(price)) {
        return { valid: false, price: null };
    }

    return { valid: true, price };
}

// Get all active portfolio services
app.get("/api/services", async (req: Request, res: Response) => {
    try {
        const result = await pool.query(
            "SELECT * FROM services WHERE status = $1 ORDER BY id ASC",
            ["active"]
        );

        res.status(200).json({
            success: true,
            count: result.rows.length,
            services: result.rows
        });

    } catch (error) {
        console.error("Error fetching services:", error);

        res.status(500).json({
            success: false,
            message: "Unable to retrieve services."
        });
    }
});


// Create a new portfolio service
app.post("/api/services", requireAdmin, requirePermission("manage_services"), async (req: Request, res: Response) => {
    try {
        const { title, description, icon, status, price } = req.body;

const parsedPrice = parseServicePrice(price);

if (!parsedPrice.valid) {
    return res.status(400).json({
        success: false,
        message: "Price must be a valid non-negative amount with up to two decimal places."
    });
}

        // Validate required fields
        if (
            typeof title !== "string" ||
            typeof description !== "string" ||
            !title.trim() ||
            !description.trim()
        ) {
            return res.status(400).json({
                success: false,
                message: "Valid title and description are required."
            });
        }

        // Validate field lengths
        if (title.trim().length > 150 || description.trim().length > 5000) {
            return res.status(400).json({
                success: false,
                message: "Title must not exceed 150 characters and description must not exceed 5000 characters."
            });
        }

        // Validate optional icon
        if (
            icon !== undefined &&
            icon !== null &&
            (typeof icon !== "string" || icon.trim().length > 100)
        ) {
            return res.status(400).json({
                success: false,
                message: "Icon must be valid text not exceeding 100 characters."
            });
        }

        // Validate status
        const serviceStatus = status ?? "active";

        if (!["active", "inactive"].includes(serviceStatus)) {
            return res.status(400).json({
                success: false,
                message: "Status must be either active or inactive."
            });
        }

        const result = await pool.query(
           `INSERT INTO services (title, description, icon, status, price)
 VALUES ($1, $2, $3, $4, $5)
 RETURNING *`,
[
    title.trim(),
    description.trim(),
    typeof icon === "string" && icon.trim() ? icon.trim() : null,
    serviceStatus,
    parsedPrice.price
]
        );

        return res.status(201).json({
            success: true,
            message: "Service created successfully.",
            service: result.rows[0]
        });

    } catch (error) {
        console.error("Error creating service:", error);

        return res.status(500).json({
            success: false,
            message: "Unable to create service."
        });
    }
});


// Update an existing portfolio service
app.put("/api/services/:id", requireAdmin, requirePermission("manage_services"), async (req: Request, res: Response) => {
    try {
        const id = req.params.id;

        // Validate service ID
        if (typeof id !== "string" || !/^[1-9]\d*$/.test(id)) {
            return res.status(400).json({
                success: false,
                message: "Invalid service ID."
            });
        }

        const { title, description, icon, status, price } = req.body;

const parsedPrice = parseServicePrice(price);

if (!parsedPrice.valid) {
    return res.status(400).json({
        success: false,
        message: "Price must be a valid non-negative amount with up to two decimal places."
    });
}

        // Validate required fields
        if (
            typeof title !== "string" ||
            typeof description !== "string" ||
            !title.trim() ||
            !description.trim()
        ) {
            return res.status(400).json({
                success: false,
                message: "Valid title and description are required."
            });
        }

        // Validate field lengths
        if (title.trim().length > 150 || description.trim().length > 5000) {
            return res.status(400).json({
                success: false,
                message: "Title must not exceed 150 characters and description must not exceed 5000 characters."
            });
        }

        // Validate optional icon
        if (
            icon !== undefined &&
            icon !== null &&
            (typeof icon !== "string" || icon.trim().length > 100)
        ) {
            return res.status(400).json({
                success: false,
                message: "Icon must be valid text not exceeding 100 characters."
            });
        }

        // Validate status
        if (!["active", "inactive"].includes(status)) {
            return res.status(400).json({
                success: false,
                message: "Status must be either active or inactive."
            });
        }

            const result = await pool.query(

    `UPDATE services
     SET title = $1,
         description = $2,
         icon = $3,
         status = $4,
         price = $5,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $6
     RETURNING *`,
    [
        title.trim(),
        description.trim(),
        typeof icon === "string" && icon.trim() ? icon.trim() : null,
        status,
        parsedPrice.price,
        id
    ]
);

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Service not found."
            });
        }

        return res.status(200).json({
            success: true,
            message: "Service updated successfully.",
            service: result.rows[0]
        });

    } catch (error) {
        console.error("Error updating service:", error);

        return res.status(500).json({
            success: false,
            message: "Unable to update service."
        });
    }
});


// Delete an existing portfolio service
app.delete("/api/services/:id", requireAdmin, requirePermission("manage_services"), async (req: Request, res: Response) => {
    try {
        const id = req.params.id;

if (typeof id !== "string" || !/^[1-9]\d*$/.test(id)) {
    return res.status(400).json({
        success: false,
        message: "Invalid service ID."
    });
}

        const result = await pool.query(
            "DELETE FROM services WHERE id = $1 RETURNING *",
            [id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Service not found."
            });
        }

        res.status(200).json({
            success: true,
            message: "Service deleted successfully.",
            service: result.rows[0]
        });

    } catch (error) {
        console.error("Error deleting service:", error);

        res.status(500).json({
            success: false,
            message: "Unable to delete service."
        });
    }
});


 // Submit a new contact message
const contactRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
        success: false,
        message: "Too many messages sent. Please try again later."
    }
});

app.post("/api/contact-messages", contactRateLimiter, async (req: Request, res: Response) => {
    try {
        const {
            name,
            email,
            subject,
            message
        } = req.body ?? {};

        // Validate required fields
        if (
            typeof name !== "string" ||
            typeof email !== "string" ||
            typeof subject !== "string" ||
            typeof message !== "string" ||
            !name.trim() ||
            !email.trim() ||
            !subject.trim() ||
            !message.trim()
        ) {
            return res.status(400).json({
                success: false,
                message: "All contact form fields are required."
            });
        }

        const cleanName = name.trim();
        const cleanEmail = email.trim().toLowerCase();
        const cleanSubject = subject.trim();
        const cleanMessage = message.trim();

        // Validate field lengths
        if (
            cleanName.length > 150 ||
            cleanEmail.length > 255 ||
            cleanSubject.length > 200 ||
            cleanMessage.length > 5000
        ) {
            return res.status(400).json({
                success: false,
                message: "One or more fields exceed the allowed length."
            });
        }

        // Validate email format
        const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

        if (!emailPattern.test(cleanEmail)) {
            return res.status(400).json({
                success: false,
                message: "Please provide a valid email address."
            });
        }

        // Allow only subjects provided by the contact form
        const allowedSubjects = [
            "web-development",
            "software-development",
            "technical-support",
            "general-inquiry"
        ];

        if (!allowedSubjects.includes(cleanSubject)) {
            return res.status(400).json({
                success: false,
                message: "Please select a valid contact subject."
            });
        }

        // Save message to PostgreSQL
        const result = await pool.query(
            `INSERT INTO contact_messages
                (full_name, email, subject, message)
             VALUES ($1, $2, $3, $4)
             RETURNING id, full_name, email, subject, message, status, created_at`,
            [
                cleanName,
                cleanEmail,
                cleanSubject,
                cleanMessage
            ]
        );

        return res.status(201).json({
            success: true,
            message: "Your message has been submitted successfully.",
            contactMessage: result.rows[0]
        });

    } catch (error) {
        console.error("Error submitting contact message:", error);

        return res.status(500).json({
            success: false,
            message: "Unable to submit your message. Please try again later."
        });
    }
});


/* =========================================
   ADMINISTRATOR AUTHENTICATION
========================================= */

// Administrator login
app.post("/api/auth/login", authRateLimiter, async (req: Request, res: Response) => {
    try {
        const { email, password } = req.body ?? {};

        if (
            typeof email !== "string" ||
            typeof password !== "string" ||
            !email.trim() ||
            !password ||
            email.length > 255 ||
            password.length > 72
        ) {
            res.status(400).json({
                success: false,
                message: "Please provide a valid email and password."
            });
            return;
        }

        const cleanEmail = email.trim().toLowerCase();

        const result = await pool.query(
            `SELECT id, full_name, email, password_hash, role, status
             FROM users
             WHERE LOWER(email) = $1`,
            [cleanEmail]
        );

        if (result.rows.length === 0) {
            await bcrypt.compare(password, DUMMY_PASSWORD_HASH);

            res.status(401).json({
                success: false,
                message: "Invalid email or password."
            });
            return;
        }

        const admin = result.rows[0];

        // Only active administrators can log in
        if (admin.role !== "admin" || admin.status !== "active") {
            res.status(401).json({
                success: false,
                message: "Invalid email or password."
            });
            return;
        }

        const passwordMatches = await bcrypt.compare(
            password,
            admin.password_hash
        ) ;

        if (!passwordMatches) {
            res.status(401).json({
                success: false,
                message: "Invalid email or password."
            });
            return;
        }

        const adminAccess = await getAdminAccess(admin.id);

        if (!adminAccess) {
            res.status(403).json({
                success: false,
                message: "Administrator access has not been configured."
            });
            return;
        }

        // Regenerate the session to prevent session fixation
        req.session.regenerate((error) => {
            if (error) {
                console.error("Session regeneration failed:", error);

                res.status(500).json({
                    success: false,
                    message: "Unable to complete login."
                });
                return;
            }

            req.session.userId = String(admin.id);

            // Save the session before responding
            req.session.save((saveError) => {
                if (saveError) {
                    console.error("Session save failed:", saveError);

                    res.status(500).json({
                        success: false,
                        message: "Unable to complete login."
                    });
                    return;
                }

                res.status(200).json({
                    success: true,
                    message: "Administrator login successful.",
                    user: {
                        id: String(admin.id),
                        full_name: admin.full_name,
                        email: admin.email,
                        role: admin.role,
                        verification_badge: "admin",
                        admin_type: adminAccess.admin_type,
                        permissions: adminAccess.permissions
                    }
                });
            });
        });

    } catch (error) {
        console.error("Administrator login error:", error);

        res.status(500).json({
            success: false,
            message: "An unexpected error occurred during login."
        });
    }
});


// Verify current administrator session
app.get("/api/auth/me", requireAdmin, async (req: Request, res: Response) => {
    try {
        const result = await pool.query(
            `SELECT
                id,
                full_name,
                email,
                role,
                CASE
                    WHEN profile_picture_path IS NOT NULL
                    THEN '/api/chat/profile-picture/' || id::text
                    ELSE NULL
                END AS profile_picture_url
             FROM users
             WHERE id = $1`,
            [req.session.userId]
        );

        if (result.rows.length === 0) {
            res.status(401).json({
                success: false,
                message: "Administrator account not found."
            });
            return;
        }

        const adminAccess = await getAdminAccess(req.session.userId!);

        if (!adminAccess) {
            res.status(403).json({
                success: false,
                message: "Administrator access has not been configured."
            });
            return;
        }

        res.status(200).json({
            success: true,
            user: {
                ...result.rows[0],
                verification_badge: "admin",
                admin_type: adminAccess.admin_type,
                permissions: adminAccess.permissions
            }
        });

    } catch (error) {
        console.error("Session verification error:", error);

        res.status(500).json({
            success: false,
            message: "Unable to verify administrator session."
        });
    }
});


// Administrator logout
app.post("/api/auth/logout", requireAdmin, (req: Request, res: Response) => {
    req.session.destroy((error) => {
        if (error) {
            console.error("Administrator logout error:", error);

            res.status(500).json({
                success: false,
                message: "Unable to complete logout."
            });
            return;
        }

        res.clearCookie("msw.sid", {
            httpOnly: true,
            secure: process.env.NODE_ENV === "production",
            sameSite: "lax",
            path: "/"
        });

        res.status(200).json({
            success: true,
            message: "Administrator logged out successfully."
        });
    });
});


/* =========================================
   VISITOR ACCOUNT AUTHENTICATION
========================================= */

// Separate rate limiter for visitor accounts
const accountRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    skipSuccessfulRequests: true,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
        success: false,
        message: "Too many account requests. Please try again later."
    }
});


// =========================================
// REGISTER VISITOR
// =========================================

app.post(
    "/api/account/register",
    accountRateLimiter,
    async (req: Request, res: Response) => {
        try {
            const { full_name, email, password } = req.body ?? {};

            if (
                typeof full_name !== "string" ||
                typeof email !== "string" ||
                typeof password !== "string"
            ) {
                res.status(400).json({
                    success: false,
                    message: "Please provide your name, email and password."
                });
                return;
            }

            const cleanName = full_name.trim();
            const cleanEmail = email.trim().toLowerCase();

            if (
                cleanName.length < 2 ||
                cleanName.length > 150
            ) {
                res.status(400).json({
                    success: false,
                    message: "Your name must be between 2 and 150 characters."
                });
                return;
            }

            if (
                cleanEmail.length > 255 ||
                !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)
            ) {
                res.status(400).json({
                    success: false,
                    message: "Please provide a valid email address."
                });
                return;
            }

            if (
                password.length < 12 ||
                Buffer.byteLength(password, "utf8") > 72
            ) {
                res.status(400).json({
                    success: false,
                    message: "Your password must contain at least 12 characters and cannot exceed 72 bytes."
                });
                return;
            }

            const passwordHash = await bcrypt.hash(password, 12);

            const result = await pool.query(
                `INSERT INTO users
                    (full_name, email, password_hash, role, status)
                 VALUES ($1, $2, $3, 'user', 'active')
                 RETURNING id, full_name, email, role, created_at`,
                [cleanName, cleanEmail, passwordHash]
            );

            res.status(201).json({
                success: true,
                message: "Your account has been created successfully.",
                user: result.rows[0]
            });

        } catch (error: any) {
            if (error.code === "23505") {
                res.status(409).json({
                    success: false,
                    message: "An account with this email address already exists."
                });
                return;
            }

            console.error("Visitor registration error:", error);

            res.status(500).json({
                success: false,
                message: "Unable to create your account."
            });
        }
    }
);


// =========================================
// VISITOR LOGIN
// =========================================

app.post(
    "/api/account/login",
    accountRateLimiter,
    async (req: Request, res: Response) => {
        try {
            const { email, password } = req.body ?? {};

            if (
                typeof email !== "string" ||
                typeof password !== "string" ||
                !email.trim() ||
                !password
            ) {
                res.status(400).json({
                    success: false,
                    message: "Email and password are required."
                });
                return;
            }

                       const cleanEmail = email.trim().toLowerCase();

            const result = await pool.query(
                `SELECT id, full_name, email, password_hash, role, status,
                        email_verified_at
                 FROM users
                 WHERE email = $1`,
                [cleanEmail]
            );

            const user = result.rows[0];

            // Always run bcrypt so response time does not reveal whether
            // the email address exists.
            const passwordOk = await bcrypt.compare(
                password,
                user?.password_hash ?? DUMMY_PASSWORD_HASH
            );

            if (
                !user ||
                user.role !== "user" ||
                user.status !== "active" ||
                !passwordOk
            ) {
                res.status(401).json({
                    success: false,
                    message: "Invalid email or password."
                });
                return;
            }

            req.session.regenerate((error) => {
                if (error) {
                    console.error("Visitor session regeneration error:", error);

                    res.status(500).json({
                        success: false,
                        message: "Unable to establish your session."
                    });
                    return;
                }

                req.session.userId = user.id;

                req.session.save((saveError) => {
                    if (saveError) {
                        console.error("Visitor session save error:", saveError);

                        res.status(500).json({
                            success: false,
                            message: "Unable to save your session."
                        });
                        return;
                    }

                    res.status(200).json({
                        success: true,
                        message: "Login successful.",
                        user: {
                            id: user.id,
                            full_name: user.full_name,
                            email: user.email,
                            role: user.role,
                            verification_badge: user.email_verified_at
                            ? "verified"
                            : "unverified"
                        }
                    });
                });
            });

        } catch (error) {
            console.error("Visitor login error:", error);

            res.status(500).json({
                success: false,
                message: "Unable to log in."
            });
        }
    }
);


// =========================================
// VERIFY VISITOR SESSION
// =========================================

app.get(
    "/api/account/me",
    requireUser,
    async (req: Request, res: Response) => {
        try {
            const result = await pool.query(
                `SELECT
                    u.id, u.full_name, u.email, u.role, u.created_at,
                    u.email_verified_at,
                    aa.admin_type
                 FROM users u
                 LEFT JOIN admin_accounts aa ON aa.user_id = u.id
                 WHERE u.id = $1`,
                [req.session.userId]
            );

            const user = result.rows[0];

res.json({
    success: true,
    user: {
        ...user,
        verification_badge: user.role === "admin"
            ? user.admin_type === "super_admin"
                ? "admin"
                : "delegated_admin"
            : user.email_verified_at
                ? "verified"
                : "unverified"
    }
});

        } catch (error) {
            console.error("Visitor session verification error:", error);

            res.status(500).json({
                success: false,
                message: "Unable to retrieve your account."
            });
        }
    }
);


// =========================================
// VISITOR LOGOUT
// =========================================

app.post(
    "/api/account/logout",
    requireUser,
    (req: Request, res: Response) => {
        req.session.destroy((error) => {
            if (error) {
                console.error("Visitor logout error:", error);

                res.status(500).json({
                    success: false,
                    message: "Unable to log out."
                });
                return;
            }

            res.clearCookie("msw.sid");

            res.json({
                success: true,
                message: "You have logged out successfully."
            });
        });
    }
);


/* =========================================
   TESTIMONIAL MANAGEMENT
========================================= */

// =========================================
// PUBLIC: GET APPROVED TESTIMONIALS
// =========================================

app.get(
    "/api/testimonials",
    async (_req: Request, res: Response) => {
        try {
            const result = await pool.query(
                `SELECT
                    id,
                    client_name,
                    client_position,
                    testimonial,
                    client_image,
                    created_at
                 FROM testimonials
                 WHERE status = 'approved'
                 ORDER BY created_at DESC`
            );

            res.json({
                success: true,
                testimonials: result.rows
            });

        } catch (error) {
            console.error("Public testimonials error:", error);

            res.status(500).json({
                success: false,
                message: "Unable to retrieve testimonials."
            });
        }
    }
);


// =========================================
// REGISTERED USER: SUBMIT TESTIMONIAL
// =========================================

app.post(
    "/api/testimonials",
    requireUser,
    async (req: Request, res: Response) => {
        try {
            const { testimonial, client_position } = req.body ?? {};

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
                client_position !== undefined &&
                client_position !== null &&
                (
                    typeof client_position !== "string" ||
                    client_position.trim().length > 120
                )
            ) {
                res.status(400).json({
                    success: false,
                    message: "Your position cannot exceed 120 characters."
                });
                return;
            }

            const result = await pool.query(
                `INSERT INTO testimonials (
                    user_id,
                    client_name,
                    client_position,
                    testimonial,
                    status
                )
                SELECT
                    id,
                    full_name,
                    $2,
                    $3,
                    'pending'
                FROM users
                WHERE id = $1
                  AND role = 'user'
                  AND status = 'active'
                RETURNING
                    id,
                    client_name,
                    client_position,
                    testimonial,
                    status,
                    created_at`,
                [
                    req.session.userId,
                    client_position?.trim() || null,
                    testimonial.trim()
                ]
            );

            if (result.rows.length === 0) {
                res.status(403).json({
                    success: false,
                    message: "Your account cannot submit testimonials."
                });
                return;
            }

            res.status(201).json({
                success: true,
                message: "Your testimonial has been submitted for administrator review.",
                testimonial: result.rows[0]
            });

        } catch (error) {
            console.error("Testimonial submission error:", error);

            res.status(500).json({
                success: false,
                message: "Unable to submit your testimonial."
            });
        }
    }
);


// =========================================
// ADMIN: GET ALL TESTIMONIALS
// =========================================

// =============================================
// ADMIN CONTRIBUTION REPORTING
// =============================================

app.get(
    "/api/admin/contributions",
    requireAdmin,
    requirePermission("manage_contributions"),
    async (req: Request, res: Response) => {
        try {
            const page = Math.max(
                1,
                Number.parseInt(String(req.query.page || "1"), 10) || 1
            );
            const limit = Math.min(
                100,
                Math.max(1, Number.parseInt(String(req.query.limit || "20"), 10) || 20)
            );
            const offset = (page - 1) * limit;

            const search = typeof req.query.search === "string"
                ? req.query.search.trim().slice(0, 120)
                : "";
            const status = typeof req.query.status === "string"
                ? req.query.status
                : "all";
            const provider = typeof req.query.provider === "string"
                ? req.query.provider
                : "all";

            const allowedStatuses = ["all", "pending", "success", "failed", "abandoned"];
            const allowedProviders = ["all", "paystack", "daraja"];

            if (!allowedStatuses.includes(status) || !allowedProviders.includes(provider)) {
                res.status(400).json({
                    success: false,
                    message: "Invalid contribution filter."
                });
                return;
            }

            const summaryResult = await pool.query(
                `SELECT
                    COALESCE(SUM(amount_kes) FILTER (WHERE status = 'success'), 0)::bigint
                        AS successful_amount_kes,
                    COUNT(*) FILTER (WHERE status = 'success')::int
                        AS successful_count,
                    COUNT(*) FILTER (WHERE status = 'pending')::int
                        AS pending_count,
                    COUNT(*) FILTER (WHERE status = 'failed')::int
                        AS failed_count,
                    COALESCE(SUM(amount_kes) FILTER (
                        WHERE status = 'success' AND payment_provider = 'daraja'
                    ), 0)::bigint AS daraja_amount_kes,
                    COUNT(*) FILTER (
                        WHERE status = 'success' AND payment_provider = 'daraja'
                    )::int AS daraja_count,
                    COALESCE(SUM(amount_kes) FILTER (
                        WHERE status = 'success' AND payment_provider = 'paystack'
                    ), 0)::bigint AS paystack_amount_kes,
                    COUNT(*) FILTER (
                        WHERE status = 'success' AND payment_provider = 'paystack'
                    )::int AS paystack_count
                 FROM coffee_payments`
            );

            const countResult = await pool.query(
                `SELECT COUNT(*)::int AS total
                 FROM coffee_payments
                 WHERE
                    ($1 = '' OR
                     customer_email ILIKE '%' || $1 || '%' OR
                     reference ILIKE '%' || $1 || '%' OR
                     COALESCE(mpesa_receipt_number, '') ILIKE '%' || $1 || '%')
                   AND ($2 = 'all' OR status = $2)
                   AND ($3 = 'all' OR payment_provider = $3)`,
                [search, status, provider]
            );

            const contributionsResult = await pool.query(
                `SELECT
                    id,
                    reference,
                    customer_email,
                    customer_phone,
                    amount_kes,
                    currency,
                    status,
                    payment_provider,
                    mpesa_receipt_number,
                    created_at,
                    paid_at,
                    receipt_email_status,
                    receipt_email_error,
                    receipt_email_sent_at
                 FROM coffee_payments
                 WHERE
                    ($1 = '' OR
                     customer_email ILIKE '%' || $1 || '%' OR
                     reference ILIKE '%' || $1 || '%' OR
                     COALESCE(mpesa_receipt_number, '') ILIKE '%' || $1 || '%')
                   AND ($2 = 'all' OR status = $2)
                   AND ($3 = 'all' OR payment_provider = $3)
                 ORDER BY created_at DESC, id DESC
                 LIMIT $4 OFFSET $5`,
                [search, status, provider, limit, offset]
            );

            const total = Number(countResult.rows[0]?.total || 0);

            res.status(200).json({
                success: true,
                summary: summaryResult.rows[0],
                contributions: contributionsResult.rows,
                pagination: {
                    page,
                    limit,
                    total,
                    totalPages: Math.max(1, Math.ceil(total / limit))
                }
            });

        } catch (error) {
            console.error("Admin contribution reporting error:", error);
            res.status(500).json({
                success: false,
                message: "Unable to load contribution records."
            });
        }
    }
);

// Retry a failed contribution receipt without changing the payment record.
app.post(
    "/api/admin/contributions/:id/retry-receipt",
    requireAdmin,
    requirePermission("manage_contributions"),
    async (req: Request, res: Response) => {
        try {
            const id = String(req.params.id || "");

            if (!/^[1-9]\d*$/.test(id)) {
                res.status(400).json({
                    success: false,
                    message: "Invalid contribution ID."
                });
                return;
            }

            const payment = await pool.query(
                `SELECT id, status, receipt_email_status
                 FROM coffee_payments
                 WHERE id = $1
                 LIMIT 1`,
                [id]
            );

            if (payment.rowCount === 0) {
                res.status(404).json({
                    success: false,
                    message: "Contribution not found."
                });
                return;
            }

            if (payment.rows[0].status !== "success") {
                res.status(409).json({
                    success: false,
                    message: "A receipt can only be sent for a successful payment."
                });
                return;
            }

            await sendContributionReceipt(id);

            const latest = await pool.query(
                `SELECT receipt_email_status, receipt_email_error
                 FROM coffee_payments
                 WHERE id = $1`,
                [id]
            );

            const receiptStatus = latest.rows[0]?.receipt_email_status;

            res.status(receiptStatus === "sent" ? 200 : 502).json({
                success: receiptStatus === "sent",
                receiptEmailStatus: receiptStatus,
                message: receiptStatus === "sent"
                    ? "Receipt email sent successfully."
                    : latest.rows[0]?.receipt_email_error ||
                      "Receipt email could not be sent. You can retry later."
            });

        } catch (error) {
            console.error("Contribution receipt retry error:", error);
            res.status(500).json({
                success: false,
                message: "Unable to retry the contribution receipt."
            });
        }
    }
);


app.get(
    "/api/admin/testimonials",
    requireAdmin,
    requirePermission("manage_testimonials"),
    async (_req: Request, res: Response) => {
        try {
            const result = await pool.query(
                `SELECT
                    t.id,
                    t.user_id,
                    t.client_name,
                    t.client_position,
                    t.testimonial,
                    t.client_image,
                    t.status,
                    t.created_at,
                    u.email AS user_email
                 FROM testimonials t
                 LEFT JOIN users u ON u.id = t.user_id
                 ORDER BY t.created_at DESC`
            );

            res.json({
                success: true,
                testimonials: result.rows
            });

        } catch (error) {
            console.error("Admin testimonials error:", error);

            res.status(500).json({
                success: false,
                message: "Unable to retrieve testimonials."
            });
        }
    }
);


// =========================================
// ADMIN: APPROVE OR REJECT TESTIMONIAL
// =========================================

app.patch(
    "/api/admin/testimonials/:id/status",
    requireAdmin,
    requirePermission("manage_testimonials"),
    async (req: Request, res: Response) => {
        try {
            const id = String(req.params.id);
            const { status } = req.body ?? {};

            if (!/^[1-9]\d*$/.test(id)) {
                res.status(400).json({
                    success: false,
                    message: "Invalid testimonial ID."
                });
                return;
            }

            if (!["approved", "rejected"].includes(status)) {
                res.status(400).json({
                    success: false,
                    message: "Status must be approved or rejected."
                });
                return;
            }

            const result = await pool.query(
                `UPDATE testimonials
                 SET status = $1
                 WHERE id = $2
                 RETURNING id, client_name, testimonial, status`,
                [status, id]
            );

            if (result.rows.length === 0) {
                res.status(404).json({
                    success: false,
                    message: "Testimonial not found."
                });
                return;
            }

            res.json({
                success: true,
                message: `Testimonial ${status} successfully.`,
                testimonial: result.rows[0]
            });

        } catch (error) {
            console.error("Testimonial moderation error:", error);

            res.status(500).json({
                success: false,
                message: "Unable to update testimonial status."
            });
        }
    }
);

/* =========================================
   ADMINISTRATOR CONTACT MESSAGES MANAGEMENT
========================================= */

// 1. GET ALL CONTACT MESSAGES
app.get(
    "/api/admin/contact-messages",
    requireAdmin,
    requirePermission("manage_messages"),
    async (req: Request, res: Response) => {
        try {
            const page = Number(req.query.page || 1);
            const limit = Number(req.query.limit || 10);
            const search =
                typeof req.query.search === "string"
                    ? req.query.search.trim()
                    : "";

            const status =
                typeof req.query.status === "string"
                    ? req.query.status.trim().toLowerCase()
                    : "";

            const validStatuses = [
                "unread",
                "read",
                "replied",
                "archived"
            ];

            if (
                !Number.isInteger(page) ||
                page < 1 ||
                !Number.isInteger(limit) ||
                limit < 1 ||
                limit > 100
            ) {
                res.status(400).json({
                    success: false,
                    message: "Invalid pagination values."
                });
                return;
            }

            if (status && !validStatuses.includes(status)) {
                res.status(400).json({
                    success: false,
                    message: "Invalid message status."
                });
                return;
            }

            const conditions: string[] = [];
            const values: (string | number)[] = [];

            if (status) {
                values.push(status);
                conditions.push(`status = $${values.length}`);
            }

            if (search) {
                values.push(`%${search}%`);
                conditions.push(
                    `(full_name ILIKE $${values.length}
                      OR email ILIKE $${values.length}
                      OR subject ILIKE $${values.length}
                      OR message ILIKE $${values.length})`
                );
            }

            const whereClause = conditions.length
                ? `WHERE ${conditions.join(" AND ")}`
                : "";

            const countResult = await pool.query(
                `SELECT COUNT(*)::int AS total
                 FROM contact_messages
                 ${whereClause}`,
                values
            );

            const total = countResult.rows[0].total;
            const offset = (page - 1) * limit;

            const messageResult = await pool.query(
                `SELECT id, full_name, email, subject,
                        message, status, created_at
                 FROM contact_messages
                 ${whereClause}
                 ORDER BY created_at DESC, id DESC
                 LIMIT $${values.length + 1}
                 OFFSET $${values.length + 2}`,
                [...values, limit, offset]
            );

            res.status(200).json({
                success: true,
                pagination: {
                    page,
                    limit,
                    total,
                    totalPages: Math.ceil(total / limit)
                },
                messages: messageResult.rows
            });

        } catch (error) {
            console.error("Fetch contact messages error:", error);

            res.status(500).json({
                success: false,
                message: "Unable to retrieve contact messages."
            });
        }
    }
);


// =========================================
// ADMIN USER MANAGEMENT
// =========================================

app.get("/api/admin/users", requireAdmin,
    requirePermission("manage_users"), async (req, res) => {
    try {
        const page = Math.max(
            1,
            Number.parseInt(String(req.query.page || "1"), 10) || 1
        );

        const limit = Math.min(
            100,
            Math.max(
                1,
                Number.parseInt(String(req.query.limit || "20"), 10) || 20
            )
        );

        const search = String(req.query.search || "").trim();
        const status = String(req.query.status || "all").trim();

        const allowedStatuses = [
            "all",
            "active",
            "inactive",
            "suspended"
        ];

        if (!allowedStatuses.includes(status)) {
            return res.status(400).json({
                message: "Invalid account status filter."
            });
        }

        const conditions: string[] = ["role = 'user'"];
        const values: unknown[] = [];

        if (search) {
            values.push(`%${search}%`);
            conditions.push(
                `(full_name ILIKE $${values.length} OR email ILIKE $${values.length})`
            );
        }

        if (status !== "all") {
            values.push(status);
            conditions.push(`status = $${values.length}`);
        }

        const whereClause = conditions.join(" AND ");

        const countResult = await pool.query(
            `SELECT COUNT(*)::integer AS total
             FROM users
             WHERE ${whereClause}`,
            values
        );

        const total = countResult.rows[0].total;
        const totalPages = Math.ceil(total / limit);

        const offset = (page - 1) * limit;

        const listValues = [...values, limit, offset];

        const usersResult = await pool.query(
            `SELECT
    id,
    full_name,
    email,
    role,
    status,
    email_verified_at,
    created_at,
    updated_at
 FROM users
             WHERE ${whereClause}
             ORDER BY created_at DESC
             LIMIT $${values.length + 1}
             OFFSET $${values.length + 2}`,
            listValues
        );

        return res.json({
            users: usersResult.rows,
            pagination: {
                page,
                limit,
                total,
                totalPages
            }
        });

    } catch (error) {
        console.error("Admin users error:", error);

        return res.status(500).json({
            message: "Unable to load registered users."
        });
    }
});

app.patch(
    "/api/admin/users/:id/status",
    requireAdmin,
    requirePermission("manage_users"),
    async (req, res) => {
        try {
            const userId = Number(req.params.id);
            const { status } = req.body;

            if (
                !Number.isSafeInteger(userId) ||
                userId <= 0
            ) {
                return res.status(400).json({
                    message: "Invalid user ID."
                });
            }

            const allowedStatuses = [
                "active",
                "inactive",
                "suspended"
            ];

            if (!allowedStatuses.includes(status)) {
                return res.status(400).json({
                    message: "Invalid account status."
                });
            }

            const result = await pool.query(
                `UPDATE users
                 SET status = $1,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id = $2
                   AND role = 'user'
                 RETURNING
                    id,
                    full_name,
                    email,
                    status,
                    updated_at`,
                [status, userId]
            );

            if (result.rows.length === 0) {
                return res.status(404).json({
                    message: "Registered user not found."
                });
            }

            return res.json({
                message: "User account status updated successfully.",
                user: result.rows[0]
            });

        } catch (error) {
            console.error("Update user status error:", error);

            return res.status(500).json({
                message: "Unable to update user account status."
            });
        }
    }
);


// 2. GET A SINGLE CONTACT MESSAGE
app.get(
    "/api/admin/contact-messages/:id",
    requireAdmin,
    requirePermission("manage_messages"),
    async (req: Request, res: Response) => {
        try {
            const id = String(req.params.id);

            if (!/^[1-9]\d*$/.test(id)) {
                res.status(400).json({
                    success: false,
                    message: "Invalid message ID."
                });
                return;
            }

            const result = await pool.query(
                `SELECT id, full_name, email, subject,
                        message, status, created_at
                 FROM contact_messages
                 WHERE id = $1`,
                [id]
            );

            if (result.rows.length === 0) {
                res.status(404).json({
                    success: false,
                    message: "Contact message not found."
                });
                return;
            }

            res.status(200).json({
                success: true,
                message: result.rows[0]
            });

        } catch (error) {
            console.error("Fetch individual message error:", error);

            res.status(500).json({
                success: false,
                message: "Unable to retrieve this contact message."
            });
        }
    }
);


// 3. UPDATE CONTACT MESSAGE STATUS
app.patch(
    "/api/admin/contact-messages/:id/status",
    requireAdmin,
    requirePermission("manage_messages"),
    async (req: Request, res: Response) => {
        try {
            const id = String(req.params.id);
            const { status } = req.body ?? {};

            const validStatuses = [
                "unread",
                "read",
                "replied",
                "archived"
            ];

            if (!/^[1-9]\d*$/.test(id)) {
                res.status(400).json({
                    success: false,
                    message: "Invalid message ID."
                });
                return;
            }

            if (
                typeof status !== "string" ||
                !validStatuses.includes(status)
            ) {
                res.status(400).json({
                    success: false,
                    message: "Invalid message status."
                });
                return;
            }

            const result = await pool.query(
                `UPDATE contact_messages
                 SET status = $1
                 WHERE id = $2
                 RETURNING id, full_name, email, subject,
                           status, created_at`,
                [status, id]
            );

            if (result.rows.length === 0) {
                res.status(404).json({
                    success: false,
                    message: "Contact message not found."
                });
                return;
            }

            res.status(200).json({
                success: true,
                message: "Contact message status updated successfully.",
                contactMessage: result.rows[0]
            });

        } catch (error) {
            console.error("Update message status error:", error);

            res.status(500).json({
                success: false,
                message: "Unable to update contact message status."
            });
        }
    }
);


// 4. ARCHIVE CONTACT MESSAGE
app.patch(
    "/api/admin/contact-messages/:id/archive",
    requireAdmin,
    requirePermission("manage_messages"),
    async (req: Request, res: Response) => {
        try {
            const id = String(req.params.id);

            if (!/^[1-9]\d*$/.test(id)) {
                res.status(400).json({
                    success: false,
                    message: "Invalid message ID."
                });
                return;
            }

            const result = await pool.query(
                `UPDATE contact_messages
                 SET status = 'archived'
                 WHERE id = $1
                 RETURNING id, full_name, email, subject,
                           status, created_at`,
                [id]
            );

            if (result.rows.length === 0) {
                res.status(404).json({
                    success: false,
                    message: "Contact message not found."
                });
                return;
            }

            res.status(200).json({
                success: true,
                message: "Contact message archived successfully.",
                contactMessage: result.rows[0]
            });

        } catch (error) {
            console.error("Archive contact message error:", error);

            res.status(500).json({
                success: false,
                message: "Unable to archive contact message."
            });
        }
    }
);


// 5. PERMANENTLY DELETE CONTACT MESSAGE
app.delete(
    "/api/admin/contact-messages/:id",
    requireAdmin,
    requirePermission("manage_messages"),
    async (req: Request, res: Response) => {
        try {
            const id = String(req.params.id);

            if (!/^[1-9]\d*$/.test(id)) {
                res.status(400).json({
                    success: false,
                    message: "Invalid message ID."
                });
                return;
            }

            const result = await pool.query(
                `DELETE FROM contact_messages
                 WHERE id = $1
                 RETURNING id`,
                [id]
            );

            if (result.rows.length === 0) {
                res.status(404).json({
                    success: false,
                    message: "Contact message not found."
                });
                return;
            }

            res.status(200).json({
                success: true,
                message: "Contact message permanently deleted."
            });

        } catch (error) {
            console.error("Delete contact message error:", error);

            res.status(500).json({
                success: false,
                message: "Unable to delete contact message."
            });
        }
    }
);


// =========================================
// EMAIL REPLY HELPERS
// =========================================

function escapeEmailHtml(value: string): string {
    return value.replace(/[&<>"']/g, character => {
        const entities: Record<string, string> = {
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;"
        };

        return entities[character];
    });
}


// =========================================
// GET EMAIL REPLY HISTORY
// =========================================

app.get(
    "/api/admin/contact-messages/:id/replies",
    requireAdmin,
    requirePermission("manage_messages"),
    async (req: Request, res: Response) => {
        try {
            const messageId = String(req.params.id);

            if (!/^[1-9]\d*$/.test(messageId)) {
                res.status(400).json({
                    success: false,
                    message: "Invalid message ID."
                });
                return;
            }

            const message = await pool.query(
                "SELECT id FROM contact_messages WHERE id = $1",
                [messageId]
            );

            if (message.rows.length === 0) {
                res.status(404).json({
                    success: false,
                    message: "Contact message not found."
                });
                return;
            }

            const result = await pool.query(
                `SELECT id, message_id, recipient_email, subject,
                        reply_body, delivery_status, resend_email_id,
                        error_message, created_at, sent_at
                 FROM message_replies
                 WHERE message_id = $1
                 ORDER BY created_at DESC`,
                [messageId]
            );

            res.status(200).json({
                success: true,
                replies: result.rows
            });

        } catch (error) {
            console.error("Reply history error:", error);

            res.status(500).json({
                success: false,
                message: "Unable to retrieve email reply history."
            });
        }
    }
);


// =========================================
// SEND EMAIL REPLY
// =========================================

app.post(
    "/api/admin/contact-messages/:id/replies",
    requireAdmin,
    requirePermission("manage_messages"),
    async (req: Request, res: Response) => {
        let replyId: string | null = null;
        let emailAccepted = false;

        try {
            const messageId = String(req.params.id);
            const { subject, replyBody } = req.body ?? {};

            if (!/^[1-9]\d*$/.test(messageId)) {
                res.status(400).json({
                    success: false,
                    message: "Invalid message ID."
                });
                return;
            }

            if (
                typeof subject !== "string" ||
                !subject.trim() ||
                subject.trim().length > 255
            ) {
                res.status(400).json({
                    success: false,
                    message: "Enter a valid email subject."
                });
                return;
            }

            if (
                typeof replyBody !== "string" ||
                !replyBody.trim() ||
                replyBody.trim().length > 10000
            ) {
                res.status(400).json({
                    success: false,
                    message: "Enter a valid reply of up to 10,000 characters."
                });
                return;
            }

            // Always obtain the recipient from the database
            const messageResult = await pool.query(
                `SELECT id, full_name, email, subject
                 FROM contact_messages
                 WHERE id = $1`,
                [messageId]
            );

            if (messageResult.rows.length === 0) {
                res.status(404).json({
                    success: false,
                    message: "Contact message not found."
                });
                return;
            }

            const originalMessage = messageResult.rows[0];
            const recipientEmail = originalMessage.email;
            const cleanSubject = subject.trim();
            const cleanBody = replyBody.trim();

            // Save the reply before attempting email delivery
            const savedReply = await pool.query(
                `INSERT INTO message_replies
                    (message_id, recipient_email, subject, reply_body)
                 VALUES ($1, $2, $3, $4)
                 RETURNING id`,
                [
                    messageId,
                    recipientEmail,
                    cleanSubject,
                    cleanBody
                ]
            );

            replyId = String(savedReply.rows[0].id);

            // Submit the email through Resend
            const { data, error } = await resend.emails.send(
                {
                    from: resendFromEmail!,
                    to: [recipientEmail],
                    subject: cleanSubject,
                    text: cleanBody,

html: `
<!DOCTYPE html>
<html>
<body style="margin:0;padding:30px 15px;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif;color:#1e293b;">

    <div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;">

        <div style="background:#0f172a;padding:28px 30px;text-align:center;">
            <h1 style="margin:0;color:#ffffff;font-size:25px;letter-spacing:1px;">
                MSW PORTFOLIO
            </h1>
            <p style="margin:8px 0 0;color:#cbd5e1;font-size:13px;">
                Professional Communication
            </p>
        </div>

        <div style="padding:35px 30px;">

            <h2 style="margin-top:0;color:#0f172a;font-size:21px;">
                Hello ${escapeEmailHtml(originalMessage.full_name)},
            </h2>

            <div style="font-size:15px;line-height:1.8;color:#334155;white-space:normal;">
                ${escapeEmailHtml(cleanBody).replace(/\n/g, "<br>")}
            </div>

            <div style="margin-top:30px;padding-top:20px;border-top:1px solid #e2e8f0;">
                <p style="margin:0;color:#334155;font-size:14px;">
                    Kind regards,
                </p>
                <p style="margin:6px 0 0;color:#0f172a;font-weight:bold;font-size:16px;">
                    MSW Portfolio Administration
                </p>
            </div>

        </div>

        <div style="background:#f8fafc;padding:18px 25px;text-align:center;">
            <p style="margin:0;color:#64748b;font-size:12px;">
                This email was sent by MSW Portfolio.
            </p>
            <p style="margin:7px 0 0;color:#94a3b8;font-size:11px;">
                  ${new Date().getFullYear()} MSW Portfolio. All rights reserved.
            </p>
        </div>

    </div>

</body>
</html>`

                },
                {
                    idempotencyKey: `portfolio-reply-${replyId}`
                }
            );

            if (error || !data?.id) {
                const failureMessage =
                    error?.message || "Resend did not return an email ID.";

                await pool.query(
                    `UPDATE message_replies
                     SET delivery_status = 'failed',
                         error_message = $1
                     WHERE id = $2`,
                    [failureMessage, replyId]
                );

                res.status(502).json({
                    success: false,
                    message: failureMessage
                });
                return;
            }

            emailAccepted = true;

            // Record successful acceptance by Resend
            await pool.query(
                `UPDATE message_replies
                 SET delivery_status = 'sent',
                     resend_email_id = $1,
                     sent_at = CURRENT_TIMESTAMP,
                     error_message = NULL
                 WHERE id = $2`,
                [data.id, replyId]
            );

            await pool.query(
                `UPDATE contact_messages
                 SET status = 'replied'
                 WHERE id = $1`,
                [messageId]
            );

            res.status(200).json({
                success: true,
                message: "Email reply submitted successfully.",
                replyId,
                resendEmailId: data.id
            });

        } catch (error) {
            console.error("Send email reply error:", error);

            // Do not mark an email as failed if Resend already accepted it
            if (replyId && !emailAccepted) {
                try {
                    const failureMessage = error instanceof Error
                        ? error.message
                        : "Unknown email delivery error.";

                    await pool.query(
                        `UPDATE message_replies
                         SET delivery_status = 'failed',
                             error_message = $1
                         WHERE id = $2`,
                        [failureMessage, replyId]
                    );
                } catch (databaseError) {
                    console.error(
                        "Unable to update failed reply record:",
                        databaseError
                    );
                }
            }

            res.status(500).json({
                success: false,
                message: emailAccepted
                    ? "Resend accepted the email, but the database update failed. Check the reply record before retrying."
                    : "Unable to send email reply."
            });
        }
    }
);


/* =========================================
   VISITOR PASSWORD MANAGEMENT
========================================= */

const passwordResetLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
        success: false,
        message: "Too many password requests. Please try again later."
    }
});

function validateNewPassword(password: unknown): string | null {
    if (typeof password !== "string") {
        return "Please provide a password.";
    }

    if (password.length < 12 || Buffer.byteLength(password, "utf8") > 72) {
        return "Your password must contain at least 12 characters and cannot exceed 72 bytes.";
    }

    return null;
}

// Request a password reset link. Always answers the same way so the
// endpoint cannot be used to discover which emails are registered.
app.post(
    "/api/account/forgot-password",
    passwordResetLimiter,
    async (req: Request, res: Response) => {
        const genericResponse = {
            success: true,
            message: "If an account exists for that email address, a password reset link has been sent."
        };

        try {
            const { email } = req.body ?? {};

            if (typeof email !== "string" || email.length > 255) {
                res.status(200).json(genericResponse);
                return;
            }

            const frontendUrl = process.env.FRONTEND_URL?.replace(/\/+$/, "");

            if (!frontendUrl) {
                console.error("FRONTEND_URL is not set; password reset email not sent.");
                res.status(200).json(genericResponse);
                return;
            }

            const userResult = await pool.query(
                `SELECT id, full_name, email
                 FROM users
                 WHERE email = $1
                   AND role = 'user'
                   AND status = 'active'`,
                [email.trim().toLowerCase()]
            );

            const user = userResult.rows[0];

            if (!user) {
                res.status(200).json(genericResponse);
                return;
            }

            const token = randomBytes(32).toString("hex");
            const tokenHash = createHash("sha256").update(token).digest("hex");

            // Only the most recent reset link stays valid.
            await pool.query(
                `UPDATE password_reset_tokens
                 SET used_at = NOW()
                 WHERE user_id = $1 AND used_at IS NULL`,
                [user.id]
            );

            await pool.query(
                `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
                 VALUES ($1, $2, NOW() + INTERVAL '30 minutes')`,
                [user.id, tokenHash]
            );

            const resetLink = `${frontendUrl}/reset-password.html?token=${token}`;

            const { error } = await resend.emails.send({
                from: resendFromEmail!,
                to: [user.email],
                subject: "Reset your MSW Portfolio password",
                text: [
                    `Hello ${user.full_name},`,
                    "",
                    "We received a request to reset your password. Use the link below within 30 minutes:",
                    resetLink,
                    "",
                    "If you did not request this, you can safely ignore this email."
                ].join("\n")
            });

            if (error) {
                console.error("Password reset email failed:", error.message);
            }

            res.status(200).json(genericResponse);

        } catch (error) {
            console.error("Forgot password error:", error);
            res.status(200).json(genericResponse);
        }
    }
);

// Complete a password reset using the emailed token
app.post(
    "/api/account/reset-password",
    passwordResetLimiter,
    async (req: Request, res: Response) => {
        let client;

        try {
            const { token, password } = req.body ?? {};

            if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) {
                res.status(400).json({
                    success: false,
                    message: "This reset link is invalid or has expired."
                });
                return;
            }

            const passwordProblem = validateNewPassword(password);

            if (passwordProblem) {
                res.status(400).json({ success: false, message: passwordProblem });
                return;
            }

            const tokenHash = createHash("sha256").update(token).digest("hex");
            const passwordHash = await bcrypt.hash(password, 12);

            client = await pool.connect();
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

            if (claimed.rowCount === 0) {
                await client.query("ROLLBACK");
                res.status(400).json({
                    success: false,
                    message: "This reset link is invalid or has expired."
                });
                return;
            }

            const userId = claimed.rows[0].user_id;

            const updated = await client.query(
                `UPDATE users
                 SET password_hash = $1, updated_at = CURRENT_TIMESTAMP
                 WHERE id = $2 AND role = 'user'`,
                [passwordHash, userId]
            );

            if (updated.rowCount === 0) {
                await client.query("ROLLBACK");
                res.status(400).json({
                    success: false,
                    message: "This reset link is invalid or has expired."
                });
                return;
            }

            // Sign the user out of every existing session.
            await client.query(
                `DELETE FROM user_sessions WHERE sess ->> 'userId' = $1`,
                [String(userId)]
            );

            await client.query("COMMIT");

            res.status(200).json({
                success: true,
                message: "Your password has been reset. You can now log in."
            });

        } catch (error) {
            if (client) {
                try { await client.query("ROLLBACK"); } catch { /* ignore */ }
            }

            console.error("Reset password error:", error);
            res.status(500).json({
                success: false,
                message: "Unable to reset your password."
            });
        } finally {
            client?.release();
        }
    }
);

// Change password while logged in
app.post(
    "/api/account/change-password",
    accountRateLimiter,
    requireUser,
    async (req: Request, res: Response) => {
        try {
            const { currentPassword, newPassword } = req.body ?? {};

            if (typeof currentPassword !== "string" || !currentPassword) {
                res.status(400).json({
                    success: false,
                    message: "Please enter your current password."
                });
                return;
            }

            const passwordProblem = validateNewPassword(newPassword);

            if (passwordProblem) {
                res.status(400).json({ success: false, message: passwordProblem });
                return;
            }

            const result = await pool.query(
                "SELECT password_hash FROM users WHERE id = $1",
                [req.session.userId]
            );

            const stored = result.rows[0]?.password_hash;

            if (!stored || !(await bcrypt.compare(currentPassword, stored))) {
                res.status(401).json({
                    success: false,
                    message: "Your current password is incorrect."
                });
                return;
            }

            const newHash = await bcrypt.hash(newPassword, 12);

            await pool.query(
                `UPDATE users
                 SET password_hash = $1, updated_at = CURRENT_TIMESTAMP
                 WHERE id = $2`,
                [newHash, req.session.userId]
            );

            // Sign out other devices but keep the current session.
            await pool.query(
                `DELETE FROM user_sessions
                 WHERE sess ->> 'userId' = $1 AND sid <> $2`,
                [String(req.session.userId), req.sessionID]
            );

            res.status(200).json({
                success: true,
                message: "Your password has been changed."
            });

        } catch (error) {
            console.error("Change password error:", error);
            res.status(500).json({
                success: false,
                message: "Unable to change your password."
            });
        }
    }
);


/* =========================================
   BACKGROUND PAYMENT RECONCILIATION
========================================= */

// Resolves payments whose callback was lost or delayed so that
// money received is never left showing as "pending".
async function reconcilePendingPayments(): Promise<void> {
    // Daraja payments: ask Safaricom for the real outcome.
    const darajaPending = await pool.query(
        `SELECT id, reference, checkout_request_id, merchant_request_id,
                gateway_response, amount_kes, customer_phone
         FROM coffee_payments
         WHERE status = 'pending'
           AND payment_provider = 'daraja'
           AND checkout_request_id IS NOT NULL
           AND merchant_request_id IS NOT NULL
           AND created_at < NOW() - INTERVAL '2 minutes'
           AND updated_at < NOW() - INTERVAL '5 minutes'
         ORDER BY created_at ASC
         LIMIT 25`
    );

    for (const payment of darajaPending.rows) {
        const outcome = await confirmDarajaPayment(
            payment.checkout_request_id,
            payment.merchant_request_id
        );

        if (outcome === "pending") {
            await pool.query(
                `UPDATE coffee_payments
                 SET updated_at = NOW()
                 WHERE id = $1 AND status = 'pending'`,
                [payment.id]
            );
            continue;
        }

        if (outcome === "failed") {
            await pool.query(
                `UPDATE coffee_payments
                 SET status = 'failed',
                     result_description = 'Not completed (confirmed by Safaricom query).',
                     updated_at = NOW()
                 WHERE id = $1 AND status = 'pending'`,
                [payment.id]
            );
            continue;
        }

        // A query confirms payment independently; callback metadata supplies
        // the Safaricom receipt when it is available and valid.
        let receipt: string | null = null;

        try {
            const saved = typeof payment.gateway_response === "string"
                ? JSON.parse(payment.gateway_response)
                : payment.gateway_response;

            if (
                saved?.source === "daraja_callback" &&
                saved.merchantRequestId === payment.merchant_request_id &&
                saved.checkoutRequestId === payment.checkout_request_id &&
                String(saved.resultCode) === "0"
            ) {
                receipt = validateDarajaCallbackMetadata(
                    saved.metadata,
                    Number(payment.amount_kes),
                    normalizeDarajaPhone(payment.customer_phone) ?? "",
                    normalizeDarajaPhone
                );
            }
        } catch (error) {
            console.error(
                "Could not read saved Daraja receipt metadata:",
                error
            );
        }

        const updated = await pool.query(
            `UPDATE coffee_payments
             SET status = 'success',
                 mpesa_receipt_number = COALESCE(
                     NULLIF(mpesa_receipt_number, ''),
                     $1
                 ),
                 result_code = '0',
                 result_description = 'Confirmed by Safaricom query.',
                 paid_at = COALESCE(paid_at, NOW()),
                 updated_at = NOW()
             WHERE id = $2 AND status = 'pending'
             RETURNING id`,
            [receipt, payment.id]
        );

        if (updated.rowCount) {
            await sendContributionReceipt(updated.rows[0].id);
        }
    }

    // Keep ambiguous Daraja initiations unresolved; only Paystack retains its
    // existing expiry behavior because it has no STK callback/query lifecycle.
    await pool.query(
        `UPDATE coffee_payments
         SET status = 'abandoned', updated_at = NOW()
         WHERE status = 'pending'
           AND payment_provider = 'paystack'
           AND created_at < NOW() - INTERVAL '48 hours'`
    );

    // Retry receipts that failed or got stuck.
    const receiptsToRetry = await pool.query(
        `SELECT id FROM coffee_payments
         WHERE status = 'success'
           AND (
                receipt_email_status IN ('pending', 'failed')
                OR (
                    receipt_email_status = 'sending'
                    AND receipt_email_attempted_at < NOW() - INTERVAL '15 minutes'
                )
           )
           AND (
                payment_provider <> 'daraja'
                OR NULLIF(mpesa_receipt_number, '') IS NOT NULL
           )
           AND updated_at < NOW() - INTERVAL '10 minutes'
         ORDER BY updated_at ASC
         LIMIT 10`
    );

    for (const row of receiptsToRetry.rows) {
        await sendContributionReceipt(row.id);
    }
}

let reconcilerRunning = false;

async function runPaymentReconciliation(): Promise<boolean> {
    if (reconcilerRunning) return false;
    reconcilerRunning = true;

    let lockClient: PoolClient | null = null;
    let lockAcquired = false;

    try {
        lockClient = await pool.connect();
        const lockResult = await lockClient.query(
            "SELECT pg_try_advisory_lock(hashtext($1)) AS acquired",
            ["msw:coffee-payment-reconciliation"]
        );
        lockAcquired = Boolean(lockResult.rows[0]?.acquired);

        if (!lockAcquired) return false;

        await reconcilePendingPayments();
        return true;
    } finally {
        let releaseError: Error | boolean | undefined;
        try {
            if (lockClient && lockAcquired) {
                const unlockResult = await lockClient.query(
                    "SELECT pg_advisory_unlock(hashtext($1)) AS released",
                    ["msw:coffee-payment-reconciliation"]
                );
                if (!unlockResult.rows[0]?.released) {
                    throw new Error(
                        "Payment reconciliation lock was not released."
                    );
                }
            }
        } catch (error) {
            releaseError = error instanceof Error ? error : true;
            throw error;
        } finally {
            if (lockClient) lockClient.release(releaseError);
            reconcilerRunning = false;
        }
    }
}

const reconcilerTimer = setInterval(async () => {
    try {
        await runPaymentReconciliation();
    } catch (error) {
        console.error("Payment reconciliation error:", error);
    }
}, 5 * 60 * 1000);

reconcilerTimer.unref();


/* =========================================
   EXTRA FEATURES: admin analytics/export, visitor dashboard APIs
========================================= */

app.use(
    createExtraRouter({
        resend,
        fromEmail: resendFromEmail!,
        reconcile: runPaymentReconciliation
    })
);

// MSW Chat: administrator messaging APIs
app.use(createChatRouter());

// Homepage settings are isolated from the existing feature routers.
app.use(createSiteSettingsRouter());

// Homepage updates use their own permission-gated routes and table.
app.use(createUpdatesRouter());

/* =========================================
   FALLBACK HANDLERS
========================================= */

// Unknown routes
app.use((_req: Request, res: Response) => {
    res.status(404).json({ success: false, message: "Not found." });
});

// Central error handler (malformed JSON, oversized bodies, etc.)
app.use((error: any, _req: Request, res: Response, _next: NextFunction) => {
    if (error?.type === "entity.parse.failed") {
        res.status(400).json({ success: false, message: "Malformed JSON request body." });
        return;
    }

    if (error?.type === "entity.too.large") {
        res.status(413).json({ success: false, message: "Request body is too large." });
        return;
    }

    console.error("Unhandled server error:", error);

    if (res.headersSent) {
        return;
    }

    res.status(500).json({ success: false, message: "An unexpected error occurred." });
});

process.on("unhandledRejection", (reason) => {
    console.error("Unhandled promise rejection:", reason);
});

// Start server
const server = app.listen(PORT, () => {
    console.log(`MSW Backend running at http://localhost:${PORT}`);
});

// Finish in-flight requests and release the database on shutdown
function shutdown(signal: string): void {
    console.log(`${signal} received. Shutting down gracefully...`);
    clearInterval(reconcilerTimer);

    server.close(async () => {
        try {
            await pool.end();
        } catch (error) {
            console.error("Error closing database pool:", error);
        }
        process.exit(0);
    });

    // Force exit if connections refuse to close.
    setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
