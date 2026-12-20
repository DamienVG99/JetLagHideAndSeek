// Minimale protobuf-schrijver om een FeedMessage na te bootsen
export const varint = (n: number) => {
    const out: number[] = [];
    while (n > 127) {
        out.push(n % 128 | 128);
        n = Math.floor(n / 128);
    }
    out.push(n);
    return out;
};
export const lenField = (num: number, bytes: number[]) => [
    ...varint(num * 8 + 2),
    ...varint(bytes.length),
    ...bytes,
];
export const str = (num: number, text: string) =>
    lenField(num, [...Buffer.from(text)]);
export const f32 = (num: number, v: number) => {
    const b = Buffer.alloc(4);
    b.writeFloatLE(v);
    return [...varint(num * 8 + 5), ...b];
};
export const entity = (
    id: string,
    lat: number,
    lon: number,
    label: string,
    timestamp = 1_700_000_000,
) =>
    lenField(2, [
        ...str(1, id),
        ...lenField(4, [
            ...lenField(1, [...str(1, "trip-1"), ...str(5, "route-9")]),
            ...lenField(2, [...f32(1, lat), ...f32(2, lon), ...f32(3, 90)]),
            ...varint(5 * 8),
            ...varint(timestamp),
            ...lenField(8, [...str(1, "veh-" + id), ...str(2, label)]),
        ]),
    ]);
