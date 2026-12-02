import { Graphics, StreamableBot, StreamableMap, StreamableSession } from "../../wasm/strafesnet_roblox_bot_player_wasm_module";

/** The height of a screenshot in pixels, see screenshotDimensions */
export const SCREENSHOT_SIZES = {
    "720p": 720,
    "1080p": 1080,
    "1440p": 1440,
    "4k": 2160,
} as const;
export type ScreenshotSize = keyof typeof SCREENSHOT_SIZES;

export interface ScreenshotSettings {
    size: ScreenshotSize
}

export const DEFAULT_SCREENSHOT_SETTINGS: ScreenshotSettings = {
    size: "4k"
};

const SETTINGS_KEY = "player_screenshotSettings";

export function readScreenshotSettings(): ScreenshotSettings {
    try {
        const stored = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}");
        return {
            size: stored.size in SCREENSHOT_SIZES ? stored.size : DEFAULT_SCREENSHOT_SETTINGS.size
        };
    }
    catch {
        return DEFAULT_SCREENSHOT_SETTINGS;
    }
}

export function writeScreenshotSettings(settings: ScreenshotSettings) {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

/** A screenshot's width and height: 16:9 like videos, whatever the player's shape. */
export function screenshotDimensions(size: ScreenshotSize): [number, number] {
    const height = SCREENSHOT_SIZES[size];
    return [Math.round(height * 16 / 9), height];
}

export interface ScreenshotOptions {
    graphics: Graphics
    map: StreamableMap
    bot: StreamableBot
    session: StreamableSession
    settings: ScreenshotSettings
}

/**
 * Draws the player's view again, from whichever camera it shows, at the settings' size and without the HUD, as a PNG.
 * Uses the player's graphics preset, so it looks like what's on screen.
 */
export function takeScreenshot(options: ScreenshotOptions): Promise<Blob> {
    const { graphics, map, bot, session, settings } = options;
    const [width, height] = screenshotDimensions(settings.size);
    // drawn by the GPU, then copied into a 2D canvas that keeps it
    const gpuCanvas = document.createElement("canvas");
    gpuCanvas.width = width;
    gpuCanvas.height = height;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) {
        return Promise.reject(new Error("This browser couldn't make a canvas to draw the screenshot on."));
    }
    const surface = graphics.new_surface(gpuCanvas);
    try {
        graphics.render_screenshot(surface, map, bot, session);
        // in the same task as the render, while the GPU canvas still holds it
        context.drawImage(gpuCanvas, 0, 0);
    }
    finally {
        surface.free();
    }
    return new Promise((resolve, reject) => canvas.toBlob(
        blob => blob ? resolve(blob) : reject(new Error("The browser couldn't save the screenshot as a PNG.")),
        "image/png"
    ));
}
