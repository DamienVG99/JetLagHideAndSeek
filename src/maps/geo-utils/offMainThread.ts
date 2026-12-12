// Geometrie in de worker draaien, met terugval op de hoofdthread (tests,
// oude browsers, of als de worker niet start).
import type {
    Feature,
    FeatureCollection,
    MultiPolygon,
    Polygon,
} from "geojson";

import { type GeometryOp, OPS } from "./pureGeometry";

let worker: Worker | null | undefined;
let nextId = 0;
const pending = new Map<
    number,
    { resolve: (value: any) => void; reject: (error: Error) => void }
>();

const getWorker = () => {
    if (worker !== undefined) return worker;
    try {
        worker =
            typeof Worker === "undefined"
                ? null
                : new Worker(new URL("./geometryWorker.ts", import.meta.url), {
                      type: "module",
                  });
    } catch {
        worker = null;
    }
    if (worker) {
        worker.onmessage = (event) => {
            const { id, result, error } = event.data;
            const task = pending.get(id);
            pending.delete(id);
            if (!task) return;
            if (error) task.reject(new Error(error));
            else task.resolve(result);
        };
        worker.onerror = () => {
            // Worker kapot: alles wat nog wacht op de hoofdthread afmaken.
            worker = null;
            for (const [, task] of pending) {
                task.reject(new Error("geometry worker failed"));
            }
            pending.clear();
        };
    }
    return worker;
};

const run = <T>(op: GeometryOp, ...args: unknown[]): Promise<T> => {
    const inline = () =>
        Promise.resolve((OPS[op] as (...a: unknown[]) => T)(...args));
    const w = getWorker();
    if (!w) return inline();
    const id = nextId++;
    return new Promise<T>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        w.postMessage({ id, op, args });
    }).catch(inline);
};

type Area = FeatureCollection<Polygon | MultiPolygon>;
type Shape = Feature<Polygon | MultiPolygon>;

export const holedMaskAsync = (input: Area | Shape) =>
    run<Shape | null>("holedMask", input);

export const modifyMapDataAsync = (
    mapData: Area,
    modifications: Area | Shape,
    within: boolean,
) => run<Shape | null>("modifyMapData", mapData, modifications, within);

export const intersectWithAsync = (mapData: Area, ...others: Shape[]) =>
    run<Shape | null>("intersectWith", mapData, ...others);
