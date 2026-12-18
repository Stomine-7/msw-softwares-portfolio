import "dotenv/config";
import { pool } from "./db";

async function migrateCoffeeReceipts(): Promise<void> {
    try {
        await pool.query("BEGIN");

        await pool.query(`
            ALTER TABLE coffee_payments
                ADD COLUMN IF NOT EXISTS receipt_email_status
                    VARCHAR(20) NOT NULL DEFAULT 'not_applicable',
                ADD COLUMN IF NOT EXISTS receipt_email_id
                    VARCHAR(255),
                ADD COLUMN IF NOT EXISTS receipt_email_sent_at
                    TIMESTAMPTZ,
                ADD COLUMN IF NOT EXISTS receipt_email_attempted_at
                    TIMESTAMPTZ,
                ADD COLUMN IF NOT EXISTS receipt_email_error
                    TEXT;
        `);

        await pool.query(`
            CREATE INDEX IF NOT EXISTS
                idx_coffee_payments_receipt_email_status
            ON coffee_payments (receipt_email_status);
        `);

        await pool.query("COMMIT");
        console.log("Coffee contribution receipt migration completed successfully.");
    } catch (error) {
        await pool.query("ROLLBACK");
        console.error("Coffee contribution receipt migration failed:", error);
        process.exitCode = 1;
    } finally {
        await pool.end();
    }
}

migrateCoffeeReceipts();
