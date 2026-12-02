import { Graphics, StreamableBot, StreamableMap, StreamableSession } from "../../wasm/strafesnet_roblox_bot_player_wasm_module";

/** The height of a screenshot in pixels, see screenshotDimensions */
export const SCREENSHOT_SIZES = {
    "720p": 720,
    "1080p": 1080,
    "1440p": 1440,
    "4k": 2160,
} as const;
export type ScreenshotSize = keyof typeof SCREENSHOT_SIZES;
export type ScreenshotFocus = "runner" | "distance";

export interface ScreenshotSettings {
    size: ScreenshotSize
    /** Draw with fov instead of the runner's field of view */
    customFov: boolean
    /** Vertical field of view in degrees */
    fov: number
    /** Skipped in the replay's first person view, which has nothing near to focus on */
    depthOfField: boolean
    /** What depth of field keeps sharp: the runner, or what's focusDistance away */
    focus: ScreenshotFocus
    /** Units ahead of the camera */
    focusDistance: number
    /** How wide something far away gets, in percent of the picture's height */
    blur: number
    /** Views averaged for depth of field, more for smoother blur */
    samples: number
}

export const DEFAULT_SCREENSHOT_SETTINGS: ScreenshotSettings = {
    size: "4k",
    customFov: false,
    fov: 70,
    depthOfField: false,
    focus: "runner",
    focusDistance: 30,
    blur: 1.5,
    samples: 128
};

export const MIN_FOV = 10;
export const MAX_FOV = 120;
export const MIN_FOCUS_DISTANCE = 2;
export const MAX_FOCUS_DISTANCE = 2000;
export const MIN_BLUR = 0.2;
export const MAX_BLUR = 5;
/** Samples are added up in groups of this many, see Graphics.add_blend_group */
export const SAMPLE_GROUP = 16;
export const MIN_SAMPLES = SAMPLE_GROUP;
export const MAX_SAMPLES = 32 * SAMPLE_GROUP;

const SETTINGS_KEY = "player_screenshotSettings";

function inRange(value: unknown, min: number, max: number): value is number {
    return typeof value === "number" && value >= min && value <= max;
}

export function readScreenshotSettings(): ScreenshotSettings {
    const defaults = DEFAULT_SCREENSHOT_SETTINGS;
    try {
        const stored = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}");
        return {
            size: stored.size in SCREENSHOT_SIZES ? stored.size : defaults.size,
            customFov: typeof stored.customFov === "boolean" ? stored.customFov : defaults.customFov,
            fov: inRange(stored.fov, MIN_FOV, MAX_FOV) ? stored.fov : defaults.fov,
            depthOfField: typeof stored.depthOfField === "boolean" ? stored.depthOfField : defaults.depthOfField,
            focus: stored.focus === "runner" || stored.focus === "distance" ? stored.focus : defaults.focus,
            focusDistance: inRange(stored.focusDistance, MIN_FOCUS_DISTANCE, MAX_FOCUS_DISTANCE) ? stored.focusDistance : defaults.focusDistance,
            blur: inRange(stored.blur, MIN_BLUR, MAX_BLUR) ? stored.blur : defaults.blur,
            samples: inRange(stored.samples, MIN_SAMPLES, MAX_SAMPLES) && stored.samples % SAMPLE_GROUP === 0 ? stored.samples : defaults.samples
        };
    }
    catch {
        return defaults;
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
    /** Called with how much is done, from 0 to 1, while depth of field takes a while */
    onProgress?: (fraction: number) => void
}

/** How long depth of field draws before letting the page update, in milliseconds */
const YIELD_INTERVAL_MS = 100;
/** Turn between one lens point and the next, which spreads any number of them evenly over the lens */
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

function yieldToBrowser() {
    return new Promise<void>(resolve => setTimeout(resolve, 0));
}

/**
 * Draws the player's view again, from whichever camera it shows, at the settings' size and without the HUD, as a PNG.
 * Uses the player's graphics preset, so it looks like what's on screen. With depth of field the page's render loop
 * must not draw until it's done: the view is the last one the player drew.
 */
export async function takeScreenshot(options: ScreenshotOptions): Promise<Blob> {
    const { graphics, map, bot, session, settings, onProgress } = options;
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
        throw new Error("This browser couldn't make a canvas to draw the screenshot on.");
    }
    // without the runner in view (behind the free camera), there's no depth of field either
    const focusDistance = !settings.depthOfField || !graphics.main_view_shows_runner() ? undefined
        : settings.focus === "runner" ? graphics.runner_focus_distance(bot, session)
        : settings.focusDistance;
    const fov = settings.customFov ? settings.fov : undefined;
    const surface = graphics.new_surface(gpuCanvas);
    try {
        if (focusDistance !== undefined) {
            const blur = settings.blur / 100;
            const samples = settings.samples;
            const blend = graphics.new_frame_blend(surface, true);
            try {
                let lastYield = performance.now();
                for (let sample = 0; sample < samples; ++sample) {
                    // evenly over the lens, see GOLDEN_ANGLE
                    const radius = Math.sqrt((sample + 0.5) / samples);
                    const angle = sample * GOLDEN_ANGLE;
                    const inGroup = sample % SAMPLE_GROUP;
                    graphics.add_screenshot_sample(surface, blend, map, bot, session, fov, radius * Math.cos(angle), radius * Math.sin(angle),
                        focusDistance, blur, 1 / SAMPLE_GROUP, inGroup === 0);
                    if (inGroup === SAMPLE_GROUP - 1) {
                        graphics.add_blend_group(blend, SAMPLE_GROUP / samples, sample === SAMPLE_GROUP - 1);
                    }
                    if (performance.now() - lastYield >= YIELD_INTERVAL_MS) {
                        onProgress?.((sample + 1) / samples);
                        await yieldToBrowser();
                        lastYield = performance.now();
                    }
                }
                graphics.show_blended_frame(surface, blend);
            }
            finally {
                blend.free();
            }
        }
        else {
            graphics.render_screenshot(surface, map, bot, session, fov);
        }
        // in the same task as the render, while the GPU canvas still holds it
        context.drawImage(gpuCanvas, 0, 0);
    }
    finally {
        surface.free();
    }
    return new Promise<Blob>((resolve, reject) => canvas.toBlob(
        blob => blob ? resolve(blob) : reject(new Error("The browser couldn't save the screenshot as a PNG.")),
        "image/png"
    ));
}
