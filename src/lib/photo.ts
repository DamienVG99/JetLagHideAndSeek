// Foto's voor foto-vragen: verkleinen in de browser vóór het uploaden.

/** Langste zijde na het verkleinen. */
const MAX_SIDE = 1600;
/** Grens van de server (moet gelijk zijn aan MAX_PHOTO_BYTES daar). */
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

/** Verkleint een foto tot een jpeg van redelijke grootte. */
export const shrinkPhoto = async (file: Blob): Promise<Blob> => {
    const bitmap = await createImageBitmap(file, {
        imageOrientation: "from-image",
    });
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas
        .getContext("2d")!
        .drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    for (const quality of [0.85, 0.7, 0.5]) {
        const blob = await new Promise<Blob | null>((resolve) =>
            canvas.toBlob(resolve, "image/jpeg", quality),
        );
        if (blob && blob.size <= MAX_PHOTO_BYTES) return blob;
    }
    throw new Error("Photo is too large");
};

/** Grens van de server voor video's (moet gelijk zijn aan MAX_VIDEO_BYTES daar). */
export const MAX_VIDEO_BYTES = 40 * 1024 * 1024;
