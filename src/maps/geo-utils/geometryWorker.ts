// Web Worker: zware geometrie buiten de hoofdthread, zodat zoomen en
// schuiven op de telefoon soepel blijven terwijl vragen doorgerekend worden.
import { type GeometryOp, OPS } from "./pureGeometry";

self.onmessage = (event: MessageEvent) => {
    const { id, op, args } = event.data as {
        id: number;
        op: GeometryOp;
        args: unknown[];
    };
    try {
        const result = (OPS[op] as (...a: unknown[]) => unknown)(...args);
        self.postMessage({ id, result: result ?? null });
    } catch (error: any) {
        self.postMessage({ id, error: String(error?.message ?? error) });
    }
};
