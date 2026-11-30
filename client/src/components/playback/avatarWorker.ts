// Fetches and prepares the runner's avatar off the main thread. See avatar.ts.
import init from "../../wasm/strafesnet_roblox_bot_player_wasm_module";
import { AvatarResult, prepareAvatar } from "./avatarPrepare";
import type { AvatarRequest, AvatarResponse, AvatarWorkerInit } from "./avatar";

// Loads the compiled module the page sends; requests wait for it
let loadModule: (module: WebAssembly.Module) => void = () => {};
const ready = new Promise<WebAssembly.Module>(resolve => loadModule = resolve).then(module => init({ module_or_path: module }));

addEventListener("message", async (event: MessageEvent<AvatarWorkerInit | AvatarRequest>) => {
    if ("module" in event.data) {
        loadModule(event.data.module);
        return;
    }
    const { id, userId } = event.data;
    let result: AvatarResult;
    try {
        await ready;
        result = await prepareAvatar(userId);
    }
    catch (err) {
        // the player module didn't load here; prepareAvatar catches everything else
        result = { status: "failed", reason: err instanceof Error ? err.message : String(err) };
    }
    const response: AvatarResponse = { id, result };
    // prepare copies out of wasm memory into its own buffer, so it can be moved
    postMessage(response, { transfer: result.status === "ready" ? [result.prepared.buffer as ArrayBuffer] : [] });
});
