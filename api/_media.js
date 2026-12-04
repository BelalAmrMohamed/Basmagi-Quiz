// Avatar / banner storage in Supabase Storage (bucket `profile-media`).
// The browser compresses the image and sends it once as base64 *transport*; here it is
// decoded, validated (magic bytes + real dimensions) and stored as an object. Only the
// public URL and object path are ever kept in the database - never base64.
import { createHash } from "node:crypto";

export const BUCKET = "profile-media";
export const LIMITS = {
    avatar: { maxBytes: 200 * 1024, maxW: 512, maxH: 512 },
    banner: { maxBytes: 600 * 1024, maxW: 1600, maxH: 700 },
};
const EXT = { "image/webp": "webp", "image/jpeg": "jpg", "image/png": "png" };

/** Reads mime + dimensions from the bytes themselves. Returns null if not webp/jpeg/png. */
export function imageInfo(buf) {
    if (!buf || buf.length < 24) return null;
    // PNG
    if (buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(4) === 0x0d0a1a0a) {
        return { mime: "image/png", width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    // WebP
    if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
        const kind = buf.toString("ascii", 12, 16);
        if (kind === "VP8 " && buf.length >= 30) {
            return { mime: "image/webp", width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
        }
        if (kind === "VP8L" && buf.length >= 25) {
            const b = buf.readUInt32LE(21);
            return { mime: "image/webp", width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
        }
        if (kind === "VP8X" && buf.length >= 30) {
            return { mime: "image/webp", width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
        }
        return null;
    }
    // JPEG
    if (buf[0] === 0xff && buf[1] === 0xd8) {
        let i = 2;
        while (i + 9 < buf.length) {
            if (buf[i] !== 0xff) { i++; continue; }
            const m = buf[i + 1];
            if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
                return { mime: "image/jpeg", height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
            }
            i += 2 + buf.readUInt16BE(i + 2);
        }
    }
    return null;
}

/**
 * Maps a Supabase Storage error to an Arabic message a student can act on, plus an HTTP status.
 * A missing bucket is a deployment problem (the migration was not applied), not the student's
 * fault, so it is 503 with its own wording instead of the generic "upload failed".
 */
export function uploadFailure(error) {
    const msg = String(error?.message || "");
    const code = String(error?.statusCode ?? error?.status ?? "");
    if (/bucket.*not.*found|no such bucket/i.test(msg) || (code === "404" && /bucket/i.test(msg))) {
        return { status: 503, error: "خدمة رفع الصور غير مفعّلة حالياً. أبلغ المشرف وحاول لاحقاً." };
    }
    if (code === "413" || /payload too large|exceeded the maximum/i.test(msg)) {
        return { status: 413, error: "الصورة كبيرة جداً" };
    }
    if (/row-level security|unauthorized|not authorized|jwt/i.test(msg) || code === "401" || code === "403") {
        return { status: 503, error: "خدمة رفع الصور غير مهيأة بشكل صحيح. أبلغ المشرف." };
    }
    return { status: 502, error: "تعذر رفع الصورة، حاول مرة أخرى بعد قليل" };
}

/** Decodes + validates a base64 / data-URL payload. Returns {buf, info} or {error}. */
export function decodeImage(payload, kind) {
    const lim = LIMITS[kind];
    if (!lim) return { error: "نوع الصورة غير صالح" };
    if (typeof payload !== "string" || !payload) return { error: "الصورة مفقودة" };
    const b64 = payload.replace(/^data:[^;]+;base64,/, "");
    if (b64.length > Math.ceil((lim.maxBytes * 4) / 3) + 8) return { error: "الصورة كبيرة جداً" };
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return { error: "صيغة الصورة غير صالحة" };
    const buf = Buffer.from(b64, "base64");
    if (buf.length > lim.maxBytes) return { error: "الصورة كبيرة جداً" };
    const info = imageInfo(buf);
    if (!info) return { error: "الصيغة المدعومة: WebP أو JPEG أو PNG" };
    if (!info.width || !info.height || info.width > lim.maxW || info.height > lim.maxH) {
        return { error: "أبعاد الصورة كبيرة جداً" };
    }
    return { buf, info };
}

export function objectPath(ownerType, ownerId, kind, buf, mime) {
    const hash = createHash("sha1").update(buf).digest("hex").slice(0, 10);
    return `${ownerType}/${ownerId}/${kind}-${hash}.${EXT[mime]}`;
}

export function publicUrl(path) {
    return `${process.env.SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${path}`;
}

/** Uploads a validated image. Content-hash filenames = natural cache busting. */
export async function storeImage(supabase, ownerType, ownerId, kind, payload) {
    const dec = decodeImage(payload, kind);
    if (dec.error) return { error: dec.error };
    const path = objectPath(ownerType, ownerId, kind, dec.buf, dec.info.mime);
    const { error } = await supabase.storage
        .from(BUCKET)
        .upload(path, dec.buf, { contentType: dec.info.mime, upsert: true, cacheControl: "31536000" });
    if (error) {
        console.error("[_media] upload failed:", error.message);
        return uploadFailure(error);
    }
    return { path, url: publicUrl(path) };
}

export async function removeObject(supabase, path) {
    if (!path || typeof path !== "string") return;
    try { await supabase.storage.from(BUCKET).remove([path]); }
    catch (e) { console.error("[_media] remove failed:", e?.message); }
}
