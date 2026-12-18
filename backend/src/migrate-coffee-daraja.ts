import "dotenv/config";
import { pool } from "./db";

async function migrateCoffeePayments() {
    try {
        await pool.query("BEGIN");

        await pool.query(`
            ALTER TABLE coffee_payments
                ADD COLUMN IF NOT EXISTS payment_provider
                    VARCHAR(20) NOT NULL DEFAULT 'paystack',
                ADD COLUMN IF NOT EXISTS merchant_request_id
                    VARCHAR(100),
                ADD COLUMN IF NOT EXISTS checkout_request_id
                    VARCHAR(100),
                ADD COLUMN IF NOT EXISTS daraja_idempotency_key
                    UUID,
                ADD COLUMN IF NOT EXISTS mpesa_receipt_number
                    VARCHAR(50),
                ADD COLUMN IF NOT EXISTS result_code
                    VARCHAR(20),
                ADD COLUMN IF NOT EXISTS result_description
                    TEXT;
        `);

        await pool.query(`
            CREATE UNIQUE INDEX IF NOT EXISTS
                idx_coffee_payments_daraja_idempotency
            ON coffee_payments (daraja_idempotency_key);
        `);

        await pool.query(`
            CREATE UNIQUE INDEX IF NOT EXISTS
                idx_coffee_payments_checkout_request
            ON coffee_payments (checkout_request_id)
            WHERE checkout_request_id IS NOT NULL;
        `);

        await pool.query(`
            CREATE INDEX IF NOT EXISTS
                idx_coffee_payments_provider
            ON coffee_payments (payment_provider);
        `);

        await pool.query("COMMIT");

        console.log(
            "Coffee payments Daraja migration completed successfully."
        );

    } catch (error) {
        await pool.query("ROLLBACK");
        console.error("Migration failed:", error);
        process.exitCode = 1;

    } finally {
        await pool.end();
    }
}

migrateCoffeePayments();
