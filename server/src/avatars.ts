import { getEffectAccessories } from "./avatarEffects.js";
import { tryGetRequest } from "./requests.js";
import { UpstreamFailure, unlessFailed } from "./upstream.js";

/** An Open Cloud API key, which Roblox's 3D avatar thumbnails need */
const OPEN_CLOUD_KEY = process.env.ROBLOX_OPEN_CLOUD_KEY;

/**
 * Where a player's 3D avatar files are: an OBJ, its MTL, and the textures by the names the MTL gives them, and the
 * accessories that could carry effects the thumbnail leaves out, see getAccessoryEffects
 */
export interface AvatarFiles {
    obj: string,
    mtl: string,
    textures: Record<string, string>,
    accessories: string[],
}

/** The files' names are hashes like 30DAY-0123abcd..., which pick the CDN server they're on */
const HASH = /^[A-Za-z0-9-]+$/;

function cdnUrl(hash: string) {
    let server = 31;
    for (let i = 0; i < hash.length; i++) {
        server ^= hash.charCodeAt(i);
    }
    return `https://t${server % 8}.rbxcdn.com/${hash}`;
}

/**
 * The player's 3D avatar thumbnail, "pending" while Roblox is still making it, null when there isn't one (or the site
 * has no Open Cloud key), or an UpstreamFailure when Roblox didn't answer.
 */
export async function getAvatarFiles(userId: number): Promise<AvatarFiles | "pending" | null | UpstreamFailure> {
    if (!OPEN_CLOUD_KEY) {
        return null;
    }
    const [thumbnail, accessories] = await Promise.all([
        tryGetRequest("Roblox", "https://thumbnails.roblox.com/v1/users/avatar-3d", { userId: userId }, { "x-api-key": OPEN_CLOUD_KEY }),
        // the avatar draws without its effects when this fails
        getEffectAccessories(userId),
    ]);
    if (thumbnail === null || thumbnail instanceof UpstreamFailure) {
        return thumbnail;
    }
    const { state, imageUrl } = thumbnail.data ?? {};
    if (state === "Pending") {
        return "pending";
    }
    if (state !== "Completed" || typeof imageUrl !== "string" || !imageUrl.startsWith("https://")) {
        return null;
    }
    const manifest = await tryGetRequest("Roblox", imageUrl);
    if (manifest === null || manifest instanceof UpstreamFailure) {
        return manifest;
    }
    const { obj, mtl, textures } = manifest.data ?? {};
    const isHash = (value: unknown): value is string => typeof value === "string" && HASH.test(value);
    if (!isHash(obj) || !isHash(mtl) || !Array.isArray(textures) || !textures.every(isHash)) {
        return null;
    }
    return {
        obj: cdnUrl(obj),
        mtl: cdnUrl(mtl),
        textures: Object.fromEntries(textures.map(texture => [texture, cdnUrl(texture)])),
        accessories: unlessFailed(accessories) ?? [],
    };
}
