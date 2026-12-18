import "dotenv/config";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pool } from "./db";

async function setupDatabase(): Promise<void> {
    try {
        const sql = readFileSync(
            path.resolve(process.cwd(), "src", "schema.sql"),
            "utf8"
        );

        await pool.query(sql);
        console.log("Database schema is up to date.");
    } catch (error) {
        console.error("Database setup failed:", error);
        process.exitCode = 1;
    } finally {
        await pool.end();
    }
}

void setupDatabase();
