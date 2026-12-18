import assert from "node:assert/strict";
import test from "node:test";
import {
    classifyDarajaQueryResult,
    classifyDarajaResultCode,
    extractDarajaSenderFirstName,
    maskPhoneNumber,
    validateDarajaCallbackMetadata
} from "../src/mpesa-payment";

const normalizePhone = (phone: unknown): string | null => {
    if (typeof phone !== "string" && typeof phone !== "number") return null;
    let digits = String(phone).replace(/\D/g, "");
    if (digits.startsWith("0")) digits = `254${digits.slice(1)}`;
    if (!/^254[71]\d{8}$/.test(digits)) return null;
    return digits;
};

test("unknown Daraja result codes remain unresolved", () => {
    assert.equal(classifyDarajaResultCode(null), "pending");
    assert.equal(classifyDarajaResultCode("4999"), "pending");
    assert.equal(classifyDarajaResultCode("2001"), "pending");
});

test("only success and known terminal failures are classified as final", () => {
    assert.equal(classifyDarajaResultCode("0"), "success");
    assert.equal(classifyDarajaResultCode("1"), "failed");
    assert.equal(classifyDarajaResultCode("1032"), "failed");
    assert.equal(classifyDarajaResultCode("1037"), "failed");
});

test("query outcomes require both original Safaricom request identifiers", () => {
    const result = {
        responseCode: "0",
        resultCode: "0",
        checkoutRequestId: "ws_CO_123",
        merchantRequestId: "merchant-123"
    };

    assert.equal(
        classifyDarajaQueryResult(result, "ws_CO_123", "merchant-123"),
        "success"
    );
    assert.equal(
        classifyDarajaQueryResult(result, "ws_CO_other", "merchant-123"),
        "pending"
    );
    assert.equal(
        classifyDarajaQueryResult(result, "ws_CO_123", "merchant-other"),
        "pending"
    );
});

test("callback metadata validates amount, readable phone, and real receipt", () => {
    const validMetadata = [
        { Name: "Amount", Value: 250 },
        { Name: "PhoneNumber", Value: 254712345678 },
        { Name: "MpesaReceiptNumber", Value: "QAB12CD34E" }
    ];

    assert.equal(
        validateDarajaCallbackMetadata(
            validMetadata,
            250,
            "254712345678",
            normalizePhone
        ),
        "QAB12CD34E"
    );
    assert.equal(
        validateDarajaCallbackMetadata(
            validMetadata,
            251,
            "254712345678",
            normalizePhone
        ),
        null
    );
    assert.equal(
        validateDarajaCallbackMetadata(
            [
                ...validMetadata.slice(0, 1),
                { Name: "PhoneNumber", Value: "2547******" },
                ...validMetadata.slice(2)
            ],
            250,
            "254712345678",
            normalizePhone
        ),
        "QAB12CD34E"
    );
    assert.equal(
        validateDarajaCallbackMetadata(
            [
                ...validMetadata.slice(0, 1),
                { Name: "PhoneNumber", Value: 254700000000 },
                ...validMetadata.slice(2)
            ],
            250,
            "254712345678",
            normalizePhone
        ),
        null
    );
    assert.equal(
        validateDarajaCallbackMetadata(
            [...validMetadata.slice(0, 2), { Name: "MpesaReceiptNumber", Value: "" }],
            250,
            "254712345678",
            normalizePhone
        ),
        null
    );
});

test("phone numbers are shown with exactly three middle digits masked", () => {
    assert.equal(maskPhoneNumber("+254 712 345 678"), "+254712***678");
    assert.equal(maskPhoneNumber("0712345678"), "071***678");
    assert.equal(maskPhoneNumber("12345"), "***");
});

test("first sender name is used only when provider metadata supplies a safe name", () => {
    assert.equal(
        extractDarajaSenderFirstName([
            { Name: "FirstName", Value: "John Doe" }
        ]),
        "John"
    );
    assert.equal(
        extractDarajaSenderFirstName([
            { Name: "CustomerName", Value: "<img src=x>" }
        ]),
        null
    );
    assert.equal(
        extractDarajaSenderFirstName([
            { Name: "PhoneNumber", Value: "254712345678" }
        ]),
        null
    );
});
