// Fetches the runner's avatar and prepares it for Graphics.set_character. It runs in avatarWorker.ts, or on the page if
// the worker can't, so it needs the player module loaded where it runs. See avatar.ts.
import { Avatar } from "../../wasm/strafesnet_roblox_bot_player_wasm_module";

/** What became of loading an avatar */
export type AvatarResult =
    | { status: "ready", prepared: Uint8Array }
    /** Roblox is still making it */
    | { status: "pending" }
    /** Roblox has none for the player */
    | { status: "none" }
    | { status: "failed", reason: string };

interface AvatarFiles {
    obj: string,
    mtl: string,
    textures: Record<string, string>,
    /** accessories that could carry effects, see fetchEffects; missing from responses cached before there were any */
    accessories?: string[],
}

/** A file's bytes, unzipped: Roblox's CDN sends some of them gzipped without saying so. */
async function fetchFile(url: string): Promise<Uint8Array> {
    const res = await fetch(url);
    if (!res.ok) {
        throw new Error(`Roblox's CDN answered ${res.status}`);
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) {
        return bytes;
    }
    const unzipped = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    return new Uint8Array(await new Response(unzipped).arrayBuffer());
}

/**
 * How long the avatar waits for its accessories' effects. The first request for an accessory has the server download
 * its files from Roblox; ones that take longer are left out this time, and are ready on the server the next.
 */
const EFFECTS_TIMEOUT_MS = 4000;

/**
 * An accessory's particle effects, which the thumbnail leaves out, or undefined when it has none or they couldn't be
 * fetched in time, since the avatar draws fine without them.
 */
async function fetchEffects(accessory: string): Promise<Uint8Array | undefined> {
    try {
        const res = await fetch(`/api/avatar-effects/${accessory}`, { signal: AbortSignal.timeout(EFFECTS_TIMEOUT_MS) });
        return res.status === 200 ? new Uint8Array(await res.arrayBuffer()) : undefined;
    }
    catch {
        return undefined;
    }
}

/** The player's avatar as Roblox's 3D thumbnail has it, ready for Graphics.set_character. */
export async function prepareAvatar(userId: number): Promise<AvatarResult> {
    try {
        const res = await fetch(`/api/avatar/${userId}`);
        if (res.status === 202) {
            return { status: "pending" };
        }
        if (res.status === 404) {
            return { status: "none" };
        }
        if (!res.ok) {
            const body = await res.json().catch(() => undefined);
            return { status: "failed", reason: typeof body?.error === "string" ? body.error : `the server answered ${res.status}` };
        }
        const files: AvatarFiles = await res.json();
        const names = Object.keys(files.textures);
        const effectsFetched = Promise.all((files.accessories ?? []).map(fetchEffects));
        const [obj, mtl, ...textures] = await Promise.all([
            fetchFile(files.obj),
            fetchFile(files.mtl),
            ...names.map(name => fetchFile(files.textures[name])),
        ]);
        const effects = await effectsFetched;
        const decoder = new TextDecoder();
        const avatar = new Avatar(decoder.decode(obj), decoder.decode(mtl));
        try {
            names.forEach((name, i) => avatar.add_texture(name, textures[i]));
            for (const accessory of effects) {
                if (accessory === undefined) continue;
                try {
                    avatar.add_effects(accessory);
                }
                catch (err) {
                    console.error("Couldn't read an accessory's effects", err);
                }
            }
            return { status: "ready", prepared: avatar.prepare() };
        }
        finally {
            avatar.free();
        }
    }
    catch (err) {
        return { status: "failed", reason: err instanceof Error ? err.message : String(err) };
    }
}
