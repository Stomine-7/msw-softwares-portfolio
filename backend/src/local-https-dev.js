"use strict";

const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const os = require("node:os");
const path = require("node:path");

if (process.env.NODE_ENV === "production") {
    throw new Error("The local HTTPS bridge must not run in production.");
}

const bindHost = process.env.MSW_LOCAL_HTTPS_HOST || process.argv[2];
const port = Number(process.env.MSW_LOCAL_HTTPS_PORT || 3443);
const upstreamPort = Number(process.env.PORT || 3000);
const certificateDirectory = path.join(
    process.env.LOCALAPPDATA || os.homedir(),
    "MSWChat",
    "dev-https"
);
const pfxPath = process.env.MSW_LOCAL_HTTPS_PFX ||
    path.join(certificateDirectory, "server.pfx");

if (!bindHost) {
    throw new Error("Pass this computer's Wi-Fi IPv4 address as the first argument.");
}

const interfaceAddresses = Object.values(os.networkInterfaces())
    .flat()
    .filter(address => address && address.family === "IPv4")
    .map(address => address.address);

if (!interfaceAddresses.includes(bindHost)) {
    throw new Error("The HTTPS bridge can only bind to an IPv4 address on this computer.");
}

if (!fs.existsSync(pfxPath)) {
    throw new Error(`Local HTTPS certificate not found: ${pfxPath}`);
}

const certificateOptions = {
    pfx: fs.readFileSync(pfxPath),
    minVersion: "TLSv1.2"
};
if (process.env.MSW_LOCAL_HTTPS_PASSPHRASE) {
    certificateOptions.passphrase = process.env.MSW_LOCAL_HTTPS_PASSPHRASE;
}

const server = https.createServer(certificateOptions, (request, response) => {
    let target;
    try {
        target = new URL(request.url || "/", `http://127.0.0.1:${upstreamPort}`);
    } catch {
        response.writeHead(400).end("Invalid request path.");
        return;
    }

    if (target.origin !== `http://127.0.0.1:${upstreamPort}`) {
        response.writeHead(400).end("Invalid request path.");
        return;
    }

    const upstreamRequest = http.request({
        host: "127.0.0.1",
        port: upstreamPort,
        method: request.method,
        path: `${target.pathname}${target.search}`,
        headers: {
            ...request.headers,
            host: `127.0.0.1:${upstreamPort}`
        }
    }, upstreamResponse => {
        response.writeHead(
            upstreamResponse.statusCode || 502,
            upstreamResponse.headers
        );
        upstreamResponse.pipe(response);
    });

    upstreamRequest.on("error", error => {
        console.error("Local HTTPS upstream request failed:", error.message);
        if (!response.headersSent) {
            response.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
            response.end("The local MSW backend is unavailable.");
        } else {
            response.destroy(error);
        }
    });

    request.on("aborted", () => upstreamRequest.destroy());
    request.pipe(upstreamRequest);
});

server.listen(port, bindHost, () => {
    console.log(`Local MSW HTTPS bridge: https://${bindHost}:${port}`);
    console.log(`Forwarding requests to http://127.0.0.1:${upstreamPort}`);
});

function shutdown() {
    server.close(error => {
        if (error) {
            console.error("Unable to close local HTTPS bridge:", error.message);
            process.exitCode = 1;
        }
    });
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
