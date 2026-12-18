export type DarajaPaymentOutcome = "success" | "failed" | "pending";

const definitiveFailureResultCodes = new Set(["1", "1032", "1037"]);
const senderNameMetadataKeys = new Set([
    "firstname",
    "customername",
    "payername",
    "accountname"
]);

export function maskPhoneNumber(phone: unknown): string {
    if (typeof phone !== "string" && typeof phone !== "number") {
        return "Not available";
    }

    const digits = String(phone).replace(/\D/g, "");

    if (/^254[71]\d{8}$/.test(digits)) {
        return `+254${digits.slice(3, 6)}***${digits.slice(-3)}`;
    }

    if (/^0[71]\d{8}$/.test(digits)) {
        return `${digits.slice(0, 3)}***${digits.slice(-3)}`;
    }

    if (digits.length < 7) return "***";

    const maskStart = Math.floor((digits.length - 3) / 2);
    return `${digits.slice(0, maskStart)}***${digits.slice(maskStart + 3)}`;
}

export function extractDarajaSenderFirstName(metadata: unknown): string | null {
    if (!Array.isArray(metadata)) return null;

    for (const item of metadata) {
        if (
            !item ||
            typeof item !== "object" ||
            typeof item.Name !== "string" ||
            !senderNameMetadataKeys.has(item.Name.toLowerCase()) ||
            typeof item.Value !== "string"
        ) {
            continue;
        }

        const firstName = item.Value.trim().split(/\s+/)[0];
        if (/^[\p{L}][\p{L}'’-]{0,39}$/u.test(firstName)) {
            return firstName;
        }
    }

    return null;
}

export function classifyDarajaResultCode(
    resultCode: string | null
): DarajaPaymentOutcome {
    if (resultCode === "0") return "success";
    if (resultCode !== null && definitiveFailureResultCodes.has(resultCode)) {
        return "failed";
    }

    return "pending";
}

export function classifyDarajaQueryResult(
    result: {
        responseCode: string | null;
        resultCode: string | null;
        checkoutRequestId: string | null;
        merchantRequestId: string | null;
    },
    expectedCheckoutRequestId: string,
    expectedMerchantRequestId: string
): DarajaPaymentOutcome {
    if (
        result.responseCode !== "0" ||
        result.checkoutRequestId !== expectedCheckoutRequestId ||
        result.merchantRequestId !== expectedMerchantRequestId
    ) {
        return "pending";
    }

    return classifyDarajaResultCode(result.resultCode);
}

export function validateDarajaCallbackMetadata(
    metadata: unknown,
    expectedAmount: number,
    expectedPhone: string,
    normalizePhone: (phone: unknown) => string | null
): string | null {
    if (!Array.isArray(metadata)) return null;

    const getValue = (name: string): unknown =>
        metadata.find(
            (item: { Name?: string }) => item?.Name === name
        )?.Value;

    const rawAmount = getValue("Amount");
    const amount =
        typeof rawAmount === "number" ||
        (typeof rawAmount === "string" && rawAmount.trim() !== "")
            ? Number(rawAmount)
            : Number.NaN;
    const rawPhone = getValue("PhoneNumber");
    const phoneText =
        typeof rawPhone === "string" || typeof rawPhone === "number"
            ? String(rawPhone)
            : "";
    const phoneDigits = phoneText.replace(/\D/g, "");
    const phoneIsReadable =
        !/[*x]/i.test(phoneText) &&
        phoneDigits.length >= 9 &&
        (typeof rawPhone === "string" ||
            (typeof rawPhone === "number" && Number.isSafeInteger(rawPhone)));
    const rawReceipt = getValue("MpesaReceiptNumber");

    if (
        !Number.isSafeInteger(amount) ||
        amount !== expectedAmount ||
        (phoneIsReadable && normalizePhone(rawPhone) !== expectedPhone) ||
        typeof rawReceipt !== "string" ||
        !/^[A-Z0-9]{8,20}$/i.test(rawReceipt)
    ) {
        return null;
    }

    return rawReceipt;
}
