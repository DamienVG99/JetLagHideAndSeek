// Kleine zip-lezer voor GTFS-feeds: leest de inhoudsopgave en geeft een
// bestand als stroom regels, zonder het zip-bestand ooit uit te pakken op
// schijf. Alleen "stored" en "deflate"; zip64 wordt niet ondersteund (een
// GTFS-zip van een paar honderd MB heeft dat niet nodig).
import { createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";
import { createInflateRaw } from "node:zlib";

export type ZipEntry = {
    name: string;
    method: number;
    compressedSize: number;
    localOffset: number;
};

export const readZipEntries = async (
    file: string,
): Promise<Map<string, ZipEntry>> => {
    const handle = await open(file, "r");
    try {
        const { size } = await handle.stat();
        const tailSize = Math.min(size, 70_000);
        const tail = Buffer.alloc(tailSize);
        await handle.read(tail, 0, tailSize, size - tailSize);
        let eocd = -1;
        for (let i = tailSize - 22; i >= 0; i--) {
            if (tail.readUInt32LE(i) === 0x06054b50) {
                eocd = i;
                break;
            }
        }
        if (eocd < 0) throw new Error("Geen geldig zip-bestand");
        const count = tail.readUInt16LE(eocd + 10);
        const dirSize = tail.readUInt32LE(eocd + 12);
        const dirOffset = tail.readUInt32LE(eocd + 16);
        if (count === 0xffff || dirOffset === 0xffffffff)
            throw new Error("Zip64 wordt niet ondersteund");
        const dir = Buffer.alloc(dirSize);
        await handle.read(dir, 0, dirSize, dirOffset);
        const entries = new Map<string, ZipEntry>();
        let p = 0;
        while (p + 46 <= dir.length && dir.readUInt32LE(p) === 0x02014b50) {
            const method = dir.readUInt16LE(p + 10);
            const compressedSize = dir.readUInt32LE(p + 20);
            const nameLen = dir.readUInt16LE(p + 28);
            const extraLen = dir.readUInt16LE(p + 30);
            const commentLen = dir.readUInt16LE(p + 32);
            const localOffset = dir.readUInt32LE(p + 42);
            const name = dir.toString("utf8", p + 46, p + 46 + nameLen);
            if (compressedSize === 0xffffffff || localOffset === 0xffffffff)
                throw new Error("Zip64 wordt niet ondersteund");
            // Alleen de bestandsnaam telt (sommige zips zetten een map ervoor).
            entries.set(name.split("/").pop()!, {
                name,
                method,
                compressedSize,
                localOffset,
            });
            p += 46 + nameLen + extraLen + commentLen;
        }
        return entries;
    } finally {
        await handle.close();
    }
};

/**
 * Regels van één bestand uit de zip. `onBytes` krijgt hoeveel gecomprimeerde
 * bytes er gelezen zijn (voor de voortgang).
 */
export async function* zipLines(
    file: string,
    entry: ZipEntry,
    onBytes?: (read: number, total: number) => void,
): AsyncGenerator<string> {
    const handle = await open(file, "r");
    let dataStart: number;
    try {
        const header = Buffer.alloc(30);
        await handle.read(header, 0, 30, entry.localOffset);
        if (header.readUInt32LE(0) !== 0x04034b50)
            throw new Error("Kapot zip-bestand");
        dataStart =
            entry.localOffset +
            30 +
            header.readUInt16LE(26) +
            header.readUInt16LE(28);
    } finally {
        await handle.close();
    }
    const raw = createReadStream(file, {
        start: dataStart,
        end: dataStart + Math.max(entry.compressedSize - 1, 0),
    });
    let read = 0;
    raw.on("data", (chunk) => {
        read += chunk.length;
        onBytes?.(read, entry.compressedSize);
    });
    const stream =
        entry.method === 0
            ? raw
            : entry.method === 8
              ? raw.pipe(createInflateRaw())
              : (() => {
                    raw.destroy();
                    throw new Error("Onbekende zip-compressie");
                })();
    if (stream !== raw) raw.on("error", (e) => stream.destroy(e));
    const decoder = new StringDecoder("utf8");
    let rest = "";
    for await (const chunk of stream) {
        const text = rest + decoder.write(chunk as Buffer);
        const parts = text.split("\n");
        rest = parts.pop()!;
        for (const part of parts) {
            yield part.endsWith("\r") ? part.slice(0, -1) : part;
        }
    }
    rest += decoder.end();
    if (rest) yield rest.endsWith("\r") ? rest.slice(0, -1) : rest;
}

/** Eén CSV-regel in velden; ondersteunt aanhalingstekens. */
export const parseCsvLine = (line: string): string[] => {
    if (!line.includes('"')) return line.split(",");
    const out: string[] = [];
    let field = "";
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (quoted) {
            if (c === '"') {
                if (line[i + 1] === '"') {
                    field += '"';
                    i++;
                } else quoted = false;
            } else field += c;
        } else if (c === '"') quoted = true;
        else if (c === ",") {
            out.push(field);
            field = "";
        } else field += c;
    }
    out.push(field);
    return out;
};

/** Rijen van een CSV-bestand als object per kolomnaam (alleen de gevraagde kolommen). */
export async function* csvRows(
    lines: AsyncIterable<string>,
    columns: string[],
): AsyncGenerator<Record<string, string>> {
    let index: number[] | null = null;
    for await (const line of lines) {
        if (!line) continue;
        if (!index) {
            const header = parseCsvLine(line.replace(/^﻿/, "")).map((h) =>
                h.trim(),
            );
            index = columns.map((c) => header.indexOf(c));
            continue;
        }
        const fields = parseCsvLine(line);
        const row: Record<string, string> = {};
        for (let i = 0; i < columns.length; i++) {
            row[columns[i]] = index[i] >= 0 ? (fields[index[i]] ?? "") : "";
        }
        yield row;
    }
}
