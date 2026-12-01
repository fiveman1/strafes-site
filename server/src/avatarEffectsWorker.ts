import { readFileSync } from "fs";
import { parentPort } from "worker_threads";
import { effects_version, initSync, read_accessory } from "../wasm/avatar-effects/strafesnet_avatar_effects.js";

/*
 * Converts accessories' files into their effects off the main thread, see avatarEffects.ts. Each request is answered
 * with a message with the same id.
 */

export type WorkerRequest = { id: number } & (
    | { kind: "version" }
    /** the files the accessory needs, or null when it has no effects */
    | { kind: "read", file: Uint8Array }
    /** the effects, or null when it has none */
    | { kind: "finish", file: Uint8Array, mesh: Uint8Array, textureIds: string[], textures: Uint8Array[] }
);

export type WorkerResponse = { id: number } & (
    | { ok: true, result: unknown }
    | { ok: false, error: string }
);

initSync({ module: readFileSync(new URL("../wasm/avatar-effects/strafesnet_avatar_effects_bg.wasm", import.meta.url)) });

function handle(request: WorkerRequest): unknown {
    switch (request.kind) {
        case "version":
            return effects_version();
        case "read": {
            const reader = read_accessory(request.file);
            if (reader === undefined) {
                return null;
            }
            const result = { mesh: reader.mesh, textures: reader.textures };
            reader.free();
            return result;
        }
        case "finish": {
            const reader = read_accessory(request.file);
            return reader === undefined ? null : reader.finish(request.mesh, request.textureIds, request.textures);
        }
    }
}

parentPort?.on("message", (request: WorkerRequest) => {
    let response: WorkerResponse;
    try {
        response = { id: request.id, ok: true, result: handle(request) };
    }
    catch (err) {
        response = { id: request.id, ok: false, error: err instanceof Error ? err.message : String(err) };
        // a panic leaves the module unusable, so a new worker takes over
        if (err instanceof WebAssembly.RuntimeError) {
            parentPort?.postMessage(response);
            process.exit(1);
        }
    }
    parentPort?.postMessage(response);
});
