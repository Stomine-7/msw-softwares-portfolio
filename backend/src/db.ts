import { Pool } from "pg";

console.log("[DATABASE CONFIG CHECK]", {
    host: process.env.DB_HOST,
    port: process.env.DB_PORT,
    database: process.env.DB_NAME || "(MISSING)",
    user: process.env.DB_USER || "(MISSING)",
    passwordSet: Boolean(process.env.DB_PASSWORD),
    ssl: process.env.DB_SSL
});

export const pool = new Pool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 5432),
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    max: Number(process.env.DB_POOL_MAX || 10),
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
    // Managed databases (Neon, Supabase, RDS...) usually require TLS.
    ssl: process.env.DB_SSL === "true" ? { rejectUnauthorized: false } : undefined
});

// An error on an idle client must not crash the whole process.
pool.on("error", (error) => {
    console.error("Unexpected PostgreSQL pool error:", error);
});
