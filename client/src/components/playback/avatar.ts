import { compiledWasm } from "./wasmModule";
import { AvatarResult, prepareAvatar } from "./avatarPrepare";

export interface AvatarWorkerInit {
    module: WebAssembly.Module,
}
export interface AvatarRequest {
    id: number,
    userId: number,
}
export interface AvatarResponse {
    id: number,
    result: AvatarResult,
}

let worker: Worker | null | undefined;
let nextId = 0;
const pending = new Map<number, { userId: number, resolve: (result: AvatarResult) => void }>();

/** Stops the worker for good, and does what it was doing here instead */
function stopWorker() {
    worker?.terminate();
    worker = null;
    for (const [id, { userId, resolve }] of pending) {
        pending.delete(id);
        prepareAvatar(userId).then(resolve);
    }
}

/** The page's avatar worker, made the first time it's needed, or null when it can't run */
function avatarWorker(): Worker | null {
    if (worker !== undefined) return worker;
    try {
        worker = new Worker(new URL("./avatarWorker.ts", import.meta.url), { type: "module" });
    }
    catch (err) {
        console.error("Couldn't start the avatar worker, preparing avatars on the main thread instead", err);
        worker = null;
        return worker;
    }
    worker.addEventListener("message", (event: MessageEvent<AvatarResponse>) => {
        pending.get(event.data.id)?.resolve(event.data.result);
        pending.delete(event.data.id);
    });
    worker.addEventListener("error", (event) => {
        console.error("The avatar worker failed, preparing avatars on the main thread instead", event);
        stopWorker();
    });
    compiledWasm().then(module => {
        const init: AvatarWorkerInit = { module };
        worker?.postMessage(init);
    }).catch(err => {
        console.error("Couldn't load the player module for the avatar worker, preparing avatars on the main thread instead", err);
        stopWorker();
    });
    return worker;
}

/**
 * The player's avatar, fetched and prepared for Graphics.set_character in a worker, so the page doesn't stall while the
 * files are unzipped, decoded and mipmapped.
 */
export function loadAvatar(userId: number): Promise<AvatarResult> {
    const avatarWorkerNow = avatarWorker();
    if (!avatarWorkerNow) {
        return prepareAvatar(userId);
    }
    const id = nextId++;
    return new Promise(resolve => {
        pending.set(id, { userId, resolve });
        const request: AvatarRequest = { id, userId };
        avatarWorkerNow.postMessage(request);
    });
}
