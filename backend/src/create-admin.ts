
import "dotenv/config";

import { createInterface } from "node:readline";
import { stdin, stdout } from "node:process";
import bcrypt from "bcryptjs";

import { pool } from "./db";

const rl = createInterface({
    input: stdin,
    output: stdout
});

function ask(question: string): Promise<string> {
    return new Promise((resolve) => {
        rl.question(question, resolve);
    });
}

// Read a password without displaying the characters
function askHidden(question: string): Promise<string> {
    return new Promise((resolve) => {
        stdout.write(question);

        let password = "";

        stdin.setRawMode?.(true);
        stdin.resume();

        const onData = (key: Buffer) => {
            const character = key.toString("utf8");

            if (character === "\u0003") {
                stdin.setRawMode?.(false);
                stdin.pause();
                stdin.off("data", onData);
                rl.close();
                process.exit(1);
            }

            if (character === "\r" || character === "\n") {
                stdin.setRawMode?.(false);
                stdin.pause();
                stdin.off("data", onData);
                stdout.write("\n");
                resolve(password);
                return;
            }

            if (character === "\u007f" || character === "\b") {
                password = password.slice(0, -1);
                return;
            }

            if (character >= " ") {
                password += character;
            }
        };

        stdin.on("data", onData);
    });
}

async function createAdmin(): Promise<void> {
    try {
        const fullName = (await ask("Administrator full name: ")).trim();
        const email = (await ask("Administrator email: ")).trim().toLowerCase();

        if (!fullName || fullName.length > 100) {
            throw new Error("Name is required and must not exceed 100 characters.");
        }

        const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

        if (!emailPattern.test(email) || email.length > 255) {
            throw new Error("Please provide a valid email address.");
        }

        const password = await askHidden("Administrator password: ");
        const confirmPassword = await askHidden("Confirm password: ");

        if (password.length < 12 || password.length > 72) {
            throw new Error("Password must contain between 12 and 72 characters.");
        }

        if (password !== confirmPassword) {
            throw new Error("The passwords do not match.");
        }

        const existing = await pool.query(
            "SELECT id FROM users WHERE LOWER(email) = $1",
            [email]
        );

        if (existing.rows.length > 0) {
            throw new Error("An account with this email already exists.");
        }

        const passwordHash = await bcrypt.hash(password, 12);

        const result = await pool.query(
            `INSERT INTO users (full_name, email, password_hash, role, status)
             VALUES ($1, $2, $3, 'admin', 'active')
             RETURNING id, full_name, email, role, status`,
            [fullName, email, passwordHash]
        );

        console.log("\nAdministrator account created successfully.");
        console.table(result.rows);

    } finally {
        rl.close();
        await pool.end();
    }
}

createAdmin().catch((error: unknown) => {
    console.error("\nAdministrator creation failed:", error);
    process.exitCode = 1;
});
