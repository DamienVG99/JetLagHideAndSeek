import { createServer } from "./server.ts";

const port = Number(process.env.PORT ?? 3000);
const dataDir = process.env.DATA_DIR ?? "/data";

const adminPassword = process.env.ADMIN_PASSWORD || undefined;
if (!adminPassword)
    console.log("Beheer staat uit (zet ADMIN_PASSWORD om het aan te zetten)");
const server = await createServer({
    dataDir,
    adminPassword,
    pushSubject: process.env.PUSH_SUBJECT,
    trustedProxies: Number(process.env.TRUSTED_PROXIES ?? 1),
});
server.http.listen(port, () => {
    console.log(`Spelserver luistert op :${port} (data: ${dataDir})`);
});

const stop = async () => {
    await server.close();
    process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
