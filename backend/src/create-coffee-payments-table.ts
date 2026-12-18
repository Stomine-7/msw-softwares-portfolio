
import "dotenv/config";

import { pool } from "./db";

async function createCoffeePaymentsTable(): Promise<void> {
    try {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS coffee_payments (
                id BIGSERIAL PRIMARY KEY,

                reference VARCHAR(100) NOT NULL UNIQUE,

                customer_email VARCHAR(255) NOT NULL,

                customer_phone VARCHAR(20) NOT NULL,

                amount_kes INTEGER NOT NULL
                    CHECK (amount_kes > 0),

                currency VARCHAR(3) NOT NULL DEFAULT 'KES',

                status VARCHAR(20) NOT NULL DEFAULT 'pending'
                    CHECK (
                        status IN (
                            'pending',
                            'success',
                            'failed',
                            'abandoned'
                        )
                    ),

                paystack_status VARCHAR(50),

                gateway_response TEXT,

                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

                paid_at TIMESTAMPTZ
            );

            CREATE INDEX IF NOT EXISTS
                idx_coffee_payments_created_at
            ON coffee_payments (created_at DESC);

            CREATE INDEX IF NOT EXISTS
                idx_coffee_payments_status
            ON coffee_payments (status);
        `);

        console.log(
            "Coffee payments table created or already exists."
        );

    } catch (error) {
        console.error(
            "Failed to create coffee payments table:",
            error
        );

        process.exitCode = 1;

    } finally {
        await pool.end();
    }
}

createCoffeePaymentsTable();
