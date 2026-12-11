import { createServer } from "./server.ts";

const port = Number(process.env.PORT ?? 3000);
const dataDir = process.env.DATA_DIR ?? "/data";

const server = await createServer({ dataDir });
server.http.listen(port, () => {
    console.log(`Spelserver luistert op :${port} (data: ${dataDir})`);
});

const stop = async () => {
    await server.close();
    process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
