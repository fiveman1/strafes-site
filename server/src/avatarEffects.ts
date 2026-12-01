import { readFile, writeFile } from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import { Worker } from "worker_threads";
import { gunzipSync } from "zlib";
import { tryGetBytes, tryGetRequest } from "./requests.js";
import { UpstreamFailure } from "./upstream.js";
import type { WorkerRequest, WorkerResponse } from "./avatarEffectsWorker.js";

/*
 * The particle effects on a player's accessories and gear, which Roblox's 3D avatar thumbnail leaves out. The replay
 * player places them on the thumbnail by the accessory's handle mesh, see the avatar-effects crate in roblox-bot-player.
 */

/** An Open Cloud API key, which downloading assets needs */
const OPEN_CLOUD_KEY = process.env.ROBLOX_OPEN_CLOUD_KEY;

const fileName = fileURLToPath(import.meta.url);
const cacheDir = path.join(path.dirname(fileName), "../avatar-effects/");
/** avatarEffectsWorker.ts, or .js once built */
const workerFile = new URL(`./avatarEffectsWorker${path.extname(fileName)}`, import.meta.url);

/**
 * Hats, gear, hair, and face, neck, shoulder, front, back and waist accessories. Layered clothing is left out, since the
 * thumbnail bends it to the body, so its mesh can't be found there.
 */
const EFFECT_ASSET_TYPES = new Set([8, 19, 41, 42, 43, 44, 45, 46, 47]);

/** The largest accessory, mesh or texture file downloaded. */
const MAX_FILE_BYTES = 16 * 1024 * 1024;

/**
 * Accessories avatars were seen wearing, by when they were last seen. Effects are only made for these, so the site
 * can't be asked to download any asset. Each is forgotten this long after it was last seen.
 */
const KNOWN_ACCESSORY_MS = 24 * 60 * 60 * 1000;
const knownAccessories = new Map<string, number>();

/** What a request to the worker gets when the worker stopped before answering it, which is no fault of the files. */
class WorkerStoppedError extends Error {}

/** The worker the conversion runs on, so it doesn't hold up requests, started when first needed. */
let worker: Worker | undefined;
let nextRequestId = 0;
const pendingRequests = new Map<number, { resolve: (result: unknown) => void, reject: (err: Error) => void }>();

function getWorker() {
    if (worker !== undefined) {
        return worker;
    }
    const started = new Worker(workerFile);
    // it doesn't keep the server running by itself
    started.unref();
    started.on("message", (response: WorkerResponse) => {
        const pending = pendingRequests.get(response.id);
        pendingRequests.delete(response.id);
        if (response.ok) {
            pending?.resolve(response.result);
        }
        else {
            pending?.reject(new Error(response.error));
        }
    });
    started.on("error", (err) => console.error(`Avatar effects worker failed: ${err.message}`));
    started.on("exit", () => {
        // what it was still doing is lost, and the next request starts another
        worker = undefined;
        for (const pending of pendingRequests.values()) {
            pending.reject(new WorkerStoppedError("the avatar effects worker stopped"));
        }
        pendingRequests.clear();
    });
    worker = started;
    return started;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

function callWorker(request: DistributiveOmit<WorkerRequest, "id">): Promise<unknown> {
    const id = nextRequestId++;
    return new Promise((resolve, reject) => {
        pendingRequests.set(id, { resolve, reject });
        getWorker().postMessage({ ...request, id });
    });
}

/** The version of the effects the worker makes, which the cache is kept by. */
let effectsVersion: Promise<number> | undefined;
function getEffectsVersion() {
    effectsVersion ??= callWorker({ kind: "version" }).then((version) => version as number);
    effectsVersion.catch(() => effectsVersion = undefined);
    return effectsVersion;
}

/**
 * The accessories and gear the player wears that could carry effects, by asset id, or null when Roblox has no avatar
 * for them.
 */
export async function getEffectAccessories(userId: number): Promise<string[] | null | UpstreamFailure> {
    const avatar = await tryGetRequest("Roblox", `https://avatar.roblox.com/v4/avatar/users/${userId}`);
    if (avatar === null || avatar instanceof UpstreamFailure) {
        return avatar;
    }
    const assets: unknown = avatar.data?.avatarModel?.assets;
    if (!Array.isArray(assets)) {
        return null;
    }
    const accessories = assets
        .filter((asset) => EFFECT_ASSET_TYPES.has(asset?.assetType?.id) && Number.isSafeInteger(asset?.id))
        .map((asset) => String(asset.id));
    const now = Date.now();
    for (const [accessory, seen] of knownAccessories) {
        if (now - seen > KNOWN_ACCESSORY_MS) {
            knownAccessories.delete(accessory);
        }
    }
    for (const accessory of accessories) {
        knownAccessories.set(accessory, now);
    }
    return accessories;
}

/** An asset's file, unzipped, or null when it isn't there or is too big. */
async function downloadAsset(assetId: string): Promise<Buffer | null | UpstreamFailure> {
    const location = await tryGetRequest("Roblox", `https://apis.roblox.com/asset-delivery-api/v1/assetId/${assetId}`, undefined, { "x-api-key": OPEN_CLOUD_KEY });
    if (location === null || location instanceof UpstreamFailure) {
        return location;
    }
    const url: unknown = location.data?.location;
    if (typeof url !== "string" || !url.startsWith("https://")) {
        return null;
    }
    const file = await tryGetBytes("Roblox", url, MAX_FILE_BYTES);
    if (file === null || file instanceof UpstreamFailure) {
        return file;
    }
    // some files are gzipped without saying so
    if (file[0] !== 0x1f || file[1] !== 0x8b) {
        return file;
    }
    try {
        return gunzipSync(file, { maxOutputLength: MAX_FILE_BYTES });
    }
    catch {
        return null;
    }
}

/** The effects from an accessory's file, after downloading the files it needs. */
async function convertAccessory(file: Buffer): Promise<Buffer | null | UpstreamFailure> {
    const needs = await callWorker({ kind: "read", file }) as { mesh: string, textures: string[] } | null;
    if (needs === null) {
        return null;
    }
    const [mesh, ...textures] = await Promise.all([downloadAsset(needs.mesh), ...needs.textures.map(downloadAsset)]);
    const failure = [mesh, ...textures].find((file) => file instanceof UpstreamFailure);
    if (mesh === null || failure !== undefined) {
        return failure ?? null;
    }
    // textures that aren't there are left out, and their emitters draw nothing
    const found = needs.textures.flatMap((id, i) => {
        const texture = textures[i];
        return texture instanceof Buffer ? [{ id, texture }] : [];
    });
    const effects = await callWorker({
        kind: "finish",
        file,
        mesh: mesh as Buffer,
        textureIds: found.map(({ id }) => id),
        textures: found.map(({ texture }) => texture),
    }) as Uint8Array | null;
    return effects === null ? null : Buffer.from(effects);
}

/** An accessory's effects for the player, null when it has none, or an UpstreamFailure when Roblox didn't answer. */
async function makeAccessoryEffects(assetId: string, cacheFile: string): Promise<Buffer | null | UpstreamFailure> {
    const file = await downloadAsset(assetId);
    if (file instanceof UpstreamFailure) {
        return file;
    }
    let effects;
    try {
        effects = file === null ? null : await convertAccessory(file);
    }
    catch (err) {
        if (err instanceof WorkerStoppedError) {
            throw err;
        }
        // a file the converter can't read won't get better, so it's kept as having none
        console.error(`Avatar effects for asset ${assetId} failed: ${err instanceof Error ? err.message : String(err)}`);
        effects = null;
    }
    if (!(effects instanceof UpstreamFailure)) {
        // an empty file for none
        await writeFile(cacheFile, effects ?? Buffer.alloc(0));
    }
    return effects;
}

const making = new Map<string, Promise<Buffer | null | UpstreamFailure>>();

/**
 * Accessories whose files Roblox didn't give, with the failure and when, so each is tried again only this long after,
 * instead of downloading its files again for every request.
 */
const FAILED_RETRY_MS = 10 * 60 * 1000;
const failed = new Map<string, { failure: UpstreamFailure, at: number }>();

/**
 * An accessory's effects, made once and kept on disk: the bytes, null when it has none, "unknown" when no avatar was
 * seen wearing it lately (or the site has no Open Cloud key), or an UpstreamFailure when Roblox didn't answer.
 */
export async function getAccessoryEffects(assetId: string): Promise<Buffer | null | "unknown" | UpstreamFailure> {
    if (!knownAccessories.has(assetId) || !OPEN_CLOUD_KEY) {
        return "unknown";
    }
    const cacheFile = path.join(cacheDir, `${assetId}.v${await getEffectsVersion()}`);
    const cached = await readFile(cacheFile).catch(() => undefined);
    if (cached !== undefined) {
        return cached.length > 0 ? cached : null;
    }
    const lastFailed = failed.get(assetId);
    if (lastFailed !== undefined && Date.now() - lastFailed.at < FAILED_RETRY_MS) {
        return lastFailed.failure;
    }
    let effects = making.get(assetId);
    if (effects === undefined) {
        effects = makeAccessoryEffects(assetId, cacheFile).then((made) => {
            if (made instanceof UpstreamFailure) {
                failed.set(assetId, { failure: made, at: Date.now() });
            }
            else {
                failed.delete(assetId);
            }
            return made;
        }).finally(() => making.delete(assetId));
        making.set(assetId, effects);
    }
    return effects;
}
