
import "dotenv/config";

interface DarajaTokenResponse {
    access_token?: string;
    expires_in?: string | number;
    error?: string;
    error_description?: string;
}

interface DarajaStkResponse {
    MerchantRequestID?: string;
    CheckoutRequestID?: string;
    ResponseCode?: string;
    ResponseDescription?: string;
    CustomerMessage?: string;
    errorCode?: string;
    errorMessage?: string;
}

export interface DarajaStkResult {
    merchantRequestId: string;
    checkoutRequestId: string;
    responseDescription: string;
    customerMessage: string;
}

const MPESA_ENVIRONMENT = process.env.MPESA_ENVIRONMENT;

const DARAJA_BASE_URLS = {
    sandbox: "https://sandbox.safaricom.co.ke",
    production: "https://api.safaricom.co.ke"
} as const;

if (
    MPESA_ENVIRONMENT !== "sandbox" &&
    MPESA_ENVIRONMENT !== "production"
) {
    throw new Error(
        "Invalid MPESA_ENVIRONMENT. Use sandbox or production."
    );
}

const baseUrl = DARAJA_BASE_URLS[MPESA_ENVIRONMENT];

let cachedAccessToken: string | null = null;
let tokenExpiresAt = 0;

export async function getDarajaAccessToken(): Promise<string> {
    if (
        cachedAccessToken &&
        Date.now() < tokenExpiresAt
    ) {
        return cachedAccessToken;
    }

    const consumerKey = process.env.MPESA_CONSUMER_KEY;
    const consumerSecret = process.env.MPESA_CONSUMER_SECRET;

    if (!consumerKey || !consumerSecret) {
        throw new Error(
            "Daraja OAuth configuration is incomplete."
        );
    }

    const credentials = Buffer
        .from(`${consumerKey}:${consumerSecret}`)
        .toString("base64");

    const response = await fetch(
        `${baseUrl}/oauth/v1/generate?grant_type=client_credentials`,
        {
            method: "GET",
            headers: {
                Authorization: `Basic ${credentials}`,
                Accept: "application/json"
            },
            signal: AbortSignal.timeout(15000)
        }
    );

    const data = await response.json() as DarajaTokenResponse;

    if (!response.ok || !data.access_token) {
        console.error("Daraja OAuth authentication failed:", {
            httpStatus: response.status,
            error: data.error ?? null,
            description: data.error_description ?? null
        });

        throw new Error("Unable to authenticate with Daraja.");
    }

    const expiresIn = Number(data.expires_in);

    if (!Number.isFinite(expiresIn) || expiresIn <= 0) {
        throw new Error("Daraja returned an invalid token expiry.");
    }

    cachedAccessToken = data.access_token;
    tokenExpiresAt =
        Date.now() + Math.max(expiresIn - 60, 0) * 1000;

    return cachedAccessToken;
}

export function normalizeDarajaPhone(
    rawPhone: unknown
): string | null {
    if (
        typeof rawPhone !== "string" &&
        !(typeof rawPhone === "number" && Number.isSafeInteger(rawPhone))
    ) {
        return null;
    }

    let phone = String(rawPhone).replace(/\D/g, "");

    if (phone.startsWith("254")) {
        phone = phone.substring(3);
    } else if (phone.startsWith("0")) {
        phone = phone.substring(1);
    }

    if (!/^[71]\d{8}$/.test(phone)) {
        return null;
    }

    return `254${phone}`;
}

/**
 * Daraja timestamps (YYYYMMDDHHmmss) must be in East Africa Time.
 * Using the server's local clock breaks on UTC cloud hosts.
 */
function generateTimestamp(): string {
    const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Africa/Nairobi",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23"
    }).formatToParts(new Date());

    const get = (type: string): string =>
        parts.find((part) => part.type === type)?.value ?? "00";

    return (
        get("year") + get("month") + get("day") +
        get("hour") + get("minute") + get("second")
    );
}

export async function initiateDarajaStkPush(
    phone: string,
    amount: number,
    accountReference: string,
    transactionDescription: string
): Promise<DarajaStkResult> {
    const shortcode = process.env.MPESA_SHORTCODE;
    const passkey = process.env.MPESA_PASSKEY;

    if (!shortcode || !passkey) {
        throw new Error(
            "Daraja STK Push configuration is incomplete."
        );
    }

    if (
        !Number.isSafeInteger(amount) ||
        amount < 1 ||
        amount > 150000
    ) {
        throw new Error("Invalid M-Pesa transaction amount.");
    }

    if (!/^[A-Za-z0-9_-]{1,12}$/.test(accountReference)) {
        throw new Error("Invalid M-Pesa account reference.");
    }

    const normalizedPhone = normalizeDarajaPhone(phone);

    if (!normalizedPhone) {
        throw new Error("Invalid Kenyan M-Pesa phone number.");
    }

    const callbackUrl = process.env.MPESA_CALLBACK_URL;

    if (!callbackUrl) {
        throw new Error("MPESA_CALLBACK_URL is not configured.");
    }

    let parsedCallbackUrl: URL;

    try {
        parsedCallbackUrl = new URL(callbackUrl);
    } catch {
        throw new Error("Invalid M-Pesa callback URL.");
    }

    if (
        parsedCallbackUrl.protocol !== "https:" ||
        parsedCallbackUrl.hostname === "localhost" ||
        parsedCallbackUrl.hostname === "127.0.0.1"
    ) {
        throw new Error(
            "M-Pesa callback URL must be a public HTTPS URL."
        );
    }

    const timestamp = generateTimestamp();

    const password = Buffer
        .from(`${shortcode}${passkey}${timestamp}`)
        .toString("base64");

    const accessToken = await getDarajaAccessToken();

    const response = await fetch(
        `${baseUrl}/mpesa/stkpush/v1/processrequest`,
        {
            method: "POST",
            headers: {
                Authorization: `Bearer ${accessToken}`,
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                BusinessShortCode: shortcode,
                Password: password,
                Timestamp: timestamp,
                TransactionType: "CustomerPayBillOnline",
                Amount: amount,
                PartyA: normalizedPhone,
                PartyB: shortcode,
                PhoneNumber: normalizedPhone,
                CallBackURL: callbackUrl,
                AccountReference: accountReference,
                TransactionDesc: transactionDescription
            }),
            signal: AbortSignal.timeout(30000)
        }
    );

    let data: DarajaStkResponse;

    try {
        data = await response.json() as DarajaStkResponse;
    } catch {
        throw new Error(
            "Daraja returned an unreadable STK Push response."
        );
    }

    if (
        !response.ok ||
        data.ResponseCode !== "0" ||
        !data.MerchantRequestID ||
        !data.CheckoutRequestID
    ) {
        console.error("Daraja STK Push initiation failed:", {
            httpStatus: response.status,
            responseCode: data.ResponseCode ?? null,
            responseDescription: data.ResponseDescription ?? null,
            errorCode: data.errorCode ?? null,
            errorMessage: data.errorMessage ?? null
        });

        throw new Error(
            data.errorMessage ||
            data.ResponseDescription ||
            "Unable to initiate M-Pesa STK Push."
        );
    }

    return {
        merchantRequestId: data.MerchantRequestID,
        checkoutRequestId: data.CheckoutRequestID,
        responseDescription:
            data.ResponseDescription || "STK Push initiated.",
        customerMessage:
            data.CustomerMessage ||
            "Please check your phone and enter your M-Pesa PIN."
    };
}

export interface DarajaStkQueryResult {
    responseCode: string | null;
    responseDescription: string | null;
    resultCode: string | null;
    resultDescription: string | null;
    checkoutRequestId: string | null;
    merchantRequestId: string | null;
}

export async function queryDarajaStkPush(
    checkoutRequestId: string
): Promise<DarajaStkQueryResult> {
    const shortcode = process.env.MPESA_SHORTCODE;
    const passkey = process.env.MPESA_PASSKEY;

    if (!shortcode || !passkey) {
        throw new Error(
            "Daraja STK Query configuration is incomplete."
        );
    }

    if (
        typeof checkoutRequestId !== "string" ||
        !/^ws_CO_[A-Za-z0-9]+$/.test(checkoutRequestId)
    ) {
        throw new Error("Invalid Daraja CheckoutRequestID.");
    }

    const timestamp = generateTimestamp();

    const password = Buffer
        .from(`${shortcode}${passkey}${timestamp}`)
        .toString("base64");

    const accessToken = await getDarajaAccessToken();

    const response = await fetch(
        `${baseUrl}/mpesa/stkpushquery/v1/query`,
        {
            method: "POST",
            headers: {
                Authorization: `Bearer ${accessToken}`,
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                BusinessShortCode: shortcode,
                Password: password,
                Timestamp: timestamp,
                CheckoutRequestID: checkoutRequestId
            }),
            signal: AbortSignal.timeout(20000)
        }
    );

    let data: {
        ResponseCode?: string;
        ResponseDescription?: string;
        ResultCode?: string | number;
        ResultDesc?: string;
        CheckoutRequestID?: string;
        MerchantRequestID?: string;
        errorCode?: string;
        errorMessage?: string;
    };

    try {
        data = await response.json();
    } catch {
        throw new Error(
            "Daraja returned an unreadable STK Query response."
        );
    }

    if (!response.ok) {
        console.error("Daraja STK Query request failed:", {
            httpStatus: response.status,
            errorCode: data.errorCode ?? null,
            errorMessage: data.errorMessage ?? null
        });

        throw new Error(
            data.errorMessage ||
            "Unable to query the M-Pesa transaction."
        );
    }

    return {
        responseCode: data.ResponseCode ?? null,
        responseDescription: data.ResponseDescription ?? null,
        resultCode:
            data.ResultCode === undefined
                ? null
                : String(data.ResultCode),
        resultDescription: data.ResultDesc ?? null,
        checkoutRequestId: data.CheckoutRequestID ?? null,
        merchantRequestId: data.MerchantRequestID ?? null
    };
}
