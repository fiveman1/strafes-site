import Box from "@mui/material/Box";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import init, { Bvh, CompleteBot, StreamableMap, Graphics, CompleteHead, StreamableHead, StreamableSession, new_streamable_bot, new_streamable_map, setup_graphics, Surface, StreamableBot, BotDownloader, MapDownloader, BotBlockRange, DownloadMapBlockRangeError, DownloadBotBlockRangeError, MapBlockRange, JumpStats } from "../wasm/strafesnet_roblox_bot_player_wasm_module";
import PlaybackOverlay from "./playback/PlaybackOverlay";
import { createPlaybackTime } from "./playback/playbackTime";
import { createDownloadStats, readDownloadStats } from "./playback/downloadStats";
import { DEFAULT_COMMENT_SORT, formatCourse, formatDiff, formatGame, formatPlacement, formatStyle, formatTier, formatTime, GameControls, MAIN_COURSE, Replay } from "shared";
import { getCommentMarkers } from "../common/comments";
import { Link as RouterLink, useOutletContext, useParams } from "react-router";
import Typography from "@mui/material/Typography";
import CircularProgress from "@mui/material/CircularProgress";
import MapThumb from "./displays/MapThumb";
import { ContextParams, getGameColor, getStyleColor, InputState, PLAYER_ASPECT_RATIO, PLAYER_MAX_ASPECT_RATIO, PLAYER_MAX_FULLSCREEN_ASPECT_RATIO, PLAYER_MIN_ASPECT_RATIO, PLAYER_THUMB_HEIGHT } from "../common/common";
import UserLink from "./displays/UserLink";
import { ThemeProvider, useTheme } from "@mui/material/styles";
import { createSiteTheme } from "../common/theme";
import useMediaQuery from "@mui/material/useMediaQuery";
import DiffDisplay from "./displays/DiffDisplay";
import Link from "@mui/material/Link";
import Alert from "@mui/material/Alert";
import Button from "@mui/material/Button";
import { ErrorWithReason } from "./displays/LoadError";
import DateDisplay from "./displays/DateDisplay";
import { getMapTierColor } from "../common/colors";
import { clamp } from "../common/utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { queries } from "../api/queries";
import ColorChip from "./displays/ColorChip";
import ReplayReactions from "./replays/ReplayReactions";
import ReplayComments from "./replays/comments/ReplayComments";
import { replayAssetQueries } from "../api/replayAssets";
import { getMapAssetLoader } from "./playback/mapAssetLoader";
import { compiledWasm } from "./playback/wasmModule";
import { mapIngestStats, PlaybackStats } from "./playback/playbackStats";
import { AutoGraphicsTuner, canvasPixelRatio, GraphicsLevel, guessGraphicsLevel, toGraphicsQuality, useGraphicsSettings } from "./playback/graphicsSettings";
import { canRecordVideo, VideoSection } from "./playback/videoRecorder";
import VideoPanel, { RecordingSources } from "./playback/VideoPanel";
import { FreeCameraController } from "./playback/freeCamera";
import { ThirdPersonController, ThirdPersonState } from "./playback/thirdPerson";
import { loadAvatar } from "./playback/avatar";
import { readScreenshotSettings, ScreenshotSettings, takeScreenshot } from "./playback/screenshot";
import { downloadBlob } from "./playback/download";

/** The largest player that fits in width x height, with its aspect ratio kept within the allowed range */
function getPlayerSize(width: number, height: number, fullscreen: boolean) {
    // 0 x 0 happens for a frame mid-resize or entering fullscreen, and its aspect ratio would be NaN
    if (width <= 0 || height <= 0) {
        return { playerWidth: 0, playerHeight: 0 };
    }
    const maxAspect = fullscreen ? PLAYER_MAX_FULLSCREEN_ASPECT_RATIO : PLAYER_MAX_ASPECT_RATIO;
    const aspect = clamp(width / height, PLAYER_MIN_ASPECT_RATIO, maxAspect);
    if (width / height > aspect) {
        return { playerWidth: height * aspect, playerHeight: height };
    }
    else {
        return { playerWidth: width, playerHeight: width / aspect };
    }
}

/** width and height are the canvas size in CSS pixels. pixelRatio is canvas pixels per CSS pixel, see canvasPixelRatio. */
function handleCanvasSize(width: number, height: number, graphics: Graphics, surfaces: Surface[], pixelRatio: number) {
    const screenWidth = Math.max(1, Math.round(width * pixelRatio));
    const screenHeight = Math.max(1, Math.round(height * pixelRatio));
    for (const surface of surfaces) {
        surface.resize(graphics, screenWidth, screenHeight);
    }
}

function getSafeTime(time: number, bot: CompleteBot) {
    return clamp(time, 0, bot.duration() - 0.0001);
}

function getMapTitle(replay: Replay) {
    if (replay.course === MAIN_COURSE) {
        return replay.map;
    }
    return `${replay.map} (${formatCourse(replay.course, true)})`;
}

const controlToState = new Map([
    [GameControls.MoveLeft, InputState.MoveLeft],
    [GameControls.MoveRight, InputState.MoveRight],
    [GameControls.MoveForward, InputState.MoveForward],
    [GameControls.MoveBack, InputState.MoveBack],
    [GameControls.Jump, InputState.Jump]
]);

type Rgb = [number, number, number];

// Diamond like the game's top medal, then a green to red scale.
const EFFICIENCY_COLORS: [number, string][] = [
    [0.95, "rgb(64, 224, 224)"], // diamond
    [0.90, "#5df25d"],
    [0.80, "#c6f24a"],
    [0.70, "#ffd84a"],
    [0.50, "#ff9a3c"],
    [0, "#ff5a4a"],
];

function efficiencyColor(efficiency: number) {
    return EFFICIENCY_COLORS.find(([min]) => efficiency >= min)?.[1] ?? "#ff5a4a";
}

const STRAFE_SLOW: Rgb = [70, 150, 255];
const STRAFE_OPTIMAL: Rgb = [255, 255, 255];
const STRAFE_FAST: Rgb = [255, 70, 70];
// Within this of 100% stays white, and this far past it is fully blue or red.
const STRAFE_DEAD_ZONE = 0.01;
const STRAFE_FULL_COLOR = 0.15;

function mixRgb(a: Rgb, b: Rgb, t: number) {
    const [r, g, bl] = a.map((x, i) => Math.round(x + (b[i] - x) * t));
    return `rgb(${r}, ${g}, ${bl})`;
}

// Cold for understrafing (turning too slowly), hot for overstrafing.
function strafeRateColor(rate: number) {
    const error = rate - 1;
    const t = clamp((Math.abs(error) - STRAFE_DEAD_ZONE) / (STRAFE_FULL_COLOR - STRAFE_DEAD_ZONE), 0, 1);
    return mixRgb(STRAFE_OPTIMAL, error < 0 ? STRAFE_SLOW : STRAFE_FAST, t);
}

function setJhudColor(container: HTMLElement, selector: string, color: string) {
    container.querySelectorAll<HTMLElement>(selector).forEach(element => {
        element.style.color = color;
    });
}

function setJhudText(container: HTMLElement, selector: string, text: string) {
    const element = container.querySelector<HTMLElement>(selector);
    if (element) element.textContent = text;
}

function formatPercent(value: number | undefined) {
    return value === undefined ? "n/a" : (value * 100).toFixed(1) + "%";
}

function updateJhudDisplay(container: HTMLElement, stats: JumpStats | undefined) {
    // Unknown counts are still downloading after a seek.
    const jump = stats?.number ?? "?";
    const strafes = stats?.strafes ?? "?";
    const gain = stats?.gain;
    const rate = stats?.strafe_rate;
    const efficiency = stats?.efficiency;

    // Skip the DOM work unless something visible changed.
    const key = stats ? [jump, stats.speed.toFixed(2), gain?.toFixed(2), strafes, rate?.toFixed(3), efficiency?.toFixed(3)].join() : "";
    if (container.dataset.key === key) return;
    container.dataset.key = key;

    container.style.visibility = stats ? "visible" : "hidden";
    if (!stats) return;

    setJhudText(container, ".jhudJump", `#${jump}`);
    setJhudText(container, ".jhudSpeed", stats.speed.toFixed(2));
    setJhudText(container, ".jhudGain", gain === undefined ? "" : (gain >= 0 ? "+" : "") + gain.toFixed(2));
    setJhudColor(container, ".jhudGain", gain === undefined ? "" : gain >= 0 ? "#5df25d" : "#ff5a4a");

    setJhudText(container, ".jhudStrafes", `${strafes} ${strafes === 1 ? "strafe" : "strafes"}`);
    setJhudText(container, ".jhudRate", formatPercent(rate));
    setJhudColor(container, ".jhudRateColor", rate === undefined ? "" : strafeRateColor(rate));
    const marker = container.querySelector<HTMLElement>(".jhudRateMarker");
    if (marker) {
        // The bar spans 50% to 150% with 100% in the middle.
        marker.style.display = rate === undefined ? "none" : "block";
        marker.style.left = `${clamp(rate ?? 1, 0.5, 1.5) * 100 - 50}%`;
    }

    setJhudText(container, ".jhudEff", formatPercent(efficiency));
    // Colour by the displayed value so 95.0% never shows the colour for below 95% for example.
    const shownEfficiency = efficiency === undefined ? undefined : Number((efficiency * 100).toFixed(1)) / 100;
    setJhudColor(container, ".jhudEffColor", shownEfficiency === undefined ? "" : efficiencyColor(shownEfficiency));
    const fill = container.querySelector<HTMLElement>(".jhudEffFill");
    if (fill) {
        fill.style.width = `${clamp(efficiency ?? 0, 0, 1) * 100}%`;
    }
}

function updateInputDisplay(input: HTMLDivElement, playback: StreamableSession) {
    const controls = playback.get_game_controls();
    controlToState.forEach((state, control) => {
        const isActive = (controls & control) > 0;
        const element = input.querySelector(`#${state}`);
        if (element) {
            if (isActive) {
                element.classList.add("inputActive");
            }
            else {
                element.classList.remove("inputActive");
            }
        }
    });

    const yawDelta = playback.get_angles_yaw_delta();
    const lookLeftElem = input.querySelector(`#${InputState.LookLeft}`);
    const lookRightElem = input.querySelector(`#${InputState.LookRight}`);
    if (lookLeftElem) {
        if (yawDelta > 0) {
            lookLeftElem.classList.add("inputActive");
        }
        else {
            lookLeftElem.classList.remove("inputActive");
        }
    }
    if (lookRightElem) {
        if (yawDelta < 0) {
            lookRightElem.classList.add("inputActive");
        }
        else {
            lookRightElem.classList.remove("inputActive");
        }
    }
}

const FOOTER_HEIGHT = 148;
/**
 * Below this the page scrolls instead of shrinking the player further, e.g. on phones in landscape.
 * Narrow players only keep as much as 16:9 needs at their width, so portrait phones fit without scrolling.
 */
const MIN_PLAYER_HEIGHT = 320;

function updateDiffDisplay(diffTimeElement: HTMLElement, diffSpeedElement: HTMLElement, timeDiff: number, speedDiff: number) {
    const diffMs = Math.round(timeDiff * 1000);
    const timePos = diffMs >= 0;
    let timeText = timePos ? "+" : "-";
    timeText += formatDiff(Math.abs(diffMs));
    diffTimeElement.innerText = timeText;
    if (timePos) {
        diffTimeElement.classList.add("better");
        diffTimeElement.classList.remove("worse");

    }
    else {
        diffTimeElement.classList.remove("better");
        diffTimeElement.classList.add("worse");
    }

    const speedPos = speedDiff >= 0;
    let speedText = speedPos ? "+" : "";
    speedText += speedDiff.toFixed(2) + " u/s";
    diffSpeedElement.innerText = speedText;
    if (speedPos) {
        diffSpeedElement.classList.remove("better");
        diffSpeedElement.classList.add("worse");
    }
    else {
        diffSpeedElement.classList.add("better");
        diffSpeedElement.classList.remove("worse");
    }
}

interface Freeable {
    free(): void
}

/** How many times to ask for an avatar Roblox is still making, this far apart */
const AVATAR_TRIES = 20;
const AVATAR_RETRY_MS = 3000;

function releaseRefs(refs: React.RefObject<Freeable | null>[]) {
    for (const ref of refs) {
        ref.current = null;
    }
}

async function ingestBotBlock(block: BotBlockRange, downloader: BotDownloader, bot: StreamableBot): Promise<boolean> {
    try {
        const data = await downloader.download_bot_block_range(block);
        bot.ingest(data);
        return true;
    }
    catch (err) {
        if (err instanceof DownloadBotBlockRangeError) {
            console.error(err.error());
            const request = err.request();
            if (request) {
                bot.cancel(request);
            }
            else {
                bot.clear_downloading();
            }
        }
        else {
            console.error(err);
            bot.clear_downloading();
        }
        return false;
    }
}

// Main thread time spent in map.ingest_deferred since the last stats update. Ingest runs when downloads resolve, outside the frame loop.
async function ingestMapBlock(block: MapBlockRange, downloader: MapDownloader, map: StreamableMap, graphics: Graphics): Promise<boolean> {
    try {
        const data = await downloader.download_map_block_range(block);
        const ingestStart = performance.now();
        // Textures and lightmap chunks are loaded in a worker and added from the frame loop
        const jobs = map.ingest_deferred(data);
        getMapAssetLoader().submit(map, graphics, jobs);
        const ingestMs = performance.now() - ingestStart;
        mapIngestStats.totalMs += ingestMs;
        mapIngestStats.maxMs = Math.max(mapIngestStats.maxMs, ingestMs);
        ++mapIngestStats.count;
        return true;
    }
    catch (err) {
        if (err instanceof DownloadMapBlockRangeError) {
            console.error(err.error());
            const request = err.request();
            if (request) {
                map.cancel(request);
            }
            else {
                map.clear_downloading();
            }
        }
        else {
            console.error(err);
            map.clear_downloading();
        }
        return false;
    }
}

function noop() {}

/** The page title without the site's part, e.g. "Map in 01:23.456 by name (WR)" */
function getReplayTitle(replay: Replay, timeText = formatTime(replay.time)) {
    const placementText = replay.placement === 1 ? "WR" : `${formatPlacement(replay.placement)} place`;
    return `${getMapTitle(replay)} in ${timeText} by ${replay.username} (${placementText})`;
}

/** A time as 01-23-456, which file names can have */
function filenameTime(ms: number) {
    return formatTime(ms).replace(/[:.]/g, "-");
}

/** The replay's title with the time as 01-23-456, without the characters file names can't have */
function replayFilename(replay: Replay) {
    return getReplayTitle(replay, filenameTime(replay.time)).replace(/[\\/:*?"<>|]/g, "-");
}

/**
 * With where the section starts and ends, so videos of one replay have different names. Like the player, times count from
 * the run's start, `runStart` seconds into the replay.
 */
function videoFilename(replay: Replay, section: VideoSection | undefined, runStart: number) {
    const time = (seconds: number) => filenameTime(Math.round((seconds - runStart) * 1000));
    const part = section ? ` from ${time(section.start)} to ${time(section.end)}` : "";
    return `${replayFilename(replay)}${part}.mp4`;
}

/** With where in the replay it was taken, so screenshots of one replay have different names */
function screenshotFilename(replay: Replay, seconds: number) {
    return `${replayFilename(replay)} at ${filenameTime(Math.round(seconds * 1000))}.png`;
}

/** How long the message after a screenshot shows, in milliseconds */
const SCREENSHOT_NOTICE_MS = 2500;

// One WebGPU device for the whole tab, shared by every replay viewed.
// This is primarily to avoid what seems to be a Chrome issue with WebGPU where garbage collecting
// a graphics object while another one was being used could cause the page to go unresponsive.
let sharedGraphics: Promise<Graphics> | null = null;

/** The GPU's vendor and architecture as the browser reports them, for device lost reports. */
let gpuName = "unknown";

async function readGpuName() {
    try {
        const adapter = await navigator.gpu?.requestAdapter();
        if (adapter) {
            const info = adapter.info;
            gpuName = [info.vendor, info.architecture, info.device, info.description].filter(s => s).join(" ") || gpuName;
        }
    }
    catch {
        // only for reports
    }
    // many browsers leave WebGPU's adapter info empty, but WebGL names the GPU
    if (gpuName === "unknown") {
        try {
            const gl = document.createElement("canvas").getContext("webgl");
            const debugInfo = gl?.getExtension("WEBGL_debug_renderer_info");
            if (gl && debugInfo) {
                gpuName = `${gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL)} (WebGL)`;
            }
            gl?.getExtension("WEBGL_lose_context")?.loseContext();
        }
        catch {
            // only for reports
        }
    }
}

/** Graphics whose device was lost, with the errors to report: they can't draw again, so the render loop skips them. */
const lostGraphics = new WeakMap<Graphics, string>();

/** The player makes a new device after a lost one at most this often, so a device that keeps failing shows its error. */
const DEVICE_RECOVERY_INTERVAL_MS = 60_000;
/** When the page last made a new device after one was lost. */
let lastDeviceRecoveryMs: number | undefined;

async function getGraphicsAndSurface(canvas: HTMLCanvasElement): Promise<{ graphics: Graphics, surface: Surface }> {
    if (sharedGraphics) {
        const graphics = await sharedGraphics;
        return { graphics, surface: graphics.new_surface(canvas) };
    }
    const promise = setup_graphics(canvas);
    // after setup, so it doesn't race the player's own adapter request
    promise.then(readGpuName, noop);
    const graphicsPromise = promise.then(gs => gs.graphics()!);
    sharedGraphics = graphicsPromise;
    try {
        const gs = await promise;
        return { graphics: await graphicsPromise, surface: gs.surface()! };
    }
    catch (err) {
        // Don't cache a failed setup, so the next replay tries again.
        if (sharedGraphics === graphicsPromise) sharedGraphics = null;
        throw err;
    }
}

function isDeviceLost(errors: string[]) {
    return errors.some(e => e.startsWith("GPU device lost"));
}

/** Takes the GPU errors, which WebGPU reports without throwing, and notes a lost device. */
function takeGraphicsErrors(graphics: Graphics): string[] {
    const errors = graphics.take_errors();
    // A lost device can't render anything again, so the player gets a new one.
    if (isDeviceLost(errors)) {
        lostGraphics.set(graphics, errors.join("\n"));
        discardSharedGraphics(graphics);
    }
    return errors;
}

/** Shows GPU errors, except a lost device, which the render loop recovers from or reports. `context` describes the player's state for device lost reports. */
function reportGraphicsErrors(graphics: Graphics, setError: (error: string) => void, context: () => string) {
    const errors = takeGraphicsErrors(graphics);
    if (errors.length === 0) {
        return;
    }
    if (isDeviceLost(errors)) {
        lostGraphics.set(graphics, [...errors, context()].join("\n"));
        return;
    }
    setError(errors.join("\n"));
}

interface DiffView {
    bot: CompleteBot
    bvh: Bvh
    playback: CompleteHead
    timeElement: HTMLElement
    speedElement: HTMLElement
}

/** Compares the replay against the diff bot at the closest point of the diff bot's path. */
function updateDiff(diff: DiffView, playback: StreamableSession, bot: StreamableBot, course: number, speed: number) {
    const pos = playback.get_position(bot);
    const diffPlaybackTime = diff.bvh.closest_time_to_point(diff.bot, pos);
    if (diffPlaybackTime === undefined) {
        return;
    }
    diff.playback.set_time(diff.bot, getSafeTime(diffPlaybackTime, diff.bot));
    const botTime = playback.get_run_time(bot, course) ?? 0;
    const diffBotTime = diff.playback.get_run_time(diff.bot, course) ?? 0;
    const speedDiff = speed - diff.playback.get_speed(diff.bot);
    updateDiffDisplay(diff.timeElement, diff.speedElement, botTime - diffBotTime, speedDiff);
}

function discardSharedGraphics(graphics: Graphics) {
    sharedGraphics?.then(shared => {
        if (shared === graphics) sharedGraphics = null;
    });
}

/** What the player is doing while it loads, shown under the spinner. */
const LOAD_STEPS = {
    replay: "Loading replay",
    player: "Loading player",
    graphics: "Starting graphics",
    files: "Downloading map and replay",
    buffering: "Buffering",
} as const;
type LoadStep = keyof typeof LOAD_STEPS;
const LOAD_STEP_ORDER = Object.keys(LOAD_STEPS) as LoadStep[];

// Browsers typically support 6 concurrent connections over HTTP/1.1
const MAX_CONCURRENT_DOWNLOADS = 6;

function Replays() {
    const { id } = useParams() as { id: string };
    const { maps, loginUser } = useOutletContext() as ContextParams;

    const theme = useTheme();
    // The player's controls, menus and panels sit on the dark video in either site theme, so they take the dark theme's
    // colors (the light theme's primary and success colors are too dark there).
    const playerTheme = useMemo(() => createSiteTheme("dark"), []);
    const smallScreen = useMediaQuery("(max-width: 600px)");
    const queryClient = useQueryClient();

    const replayQuery = useQuery(queries.replays.replay(id));
    const replay = replayQuery.data;

    // For the seek bar. Uses the comment list's starting sort so it's the same request, which the list keeps up to date.
    const commentsQuery = useQuery({
        ...queries.replays.comments(id, loginUser?.userId, DEFAULT_COMMENT_SORT),
        enabled: Boolean(replay?.hasBot)
    });
    const commentMarkers = useMemo(() => getCommentMarkers(commentsQuery.data, replay?.userId, loginUser?.userId),
        [commentsQuery.data, replay?.userId, loginUser?.userId]);

    const [ duration, setDuration ] = useState(0);
    const [ botOffset, setBotOffset ] = useState(0);
    const [ playbackSpeed, setPlaybackSpeed ] = useState(1.0);
    const [ playbackTime ] = useState(() => createPlaybackTime(-1));
    const [ downloadStats ] = useState(() => createDownloadStats());
    const [ paused, setPaused ] = useState(false);
    const [ fullscreen, setFullscreen ] = useState(false);
    const [ loading, setLoading ] = useState(true);
    const [ loadStep, setLoadStep ] = useState<LoadStep>("replay");
    const [ error, setErrorState ] = useState<React.ReactNode>(null);
    const [ diffReady, setDiffReady ] = useState(false);
    // known once graphics are set up
    const [ graphicsReady, setGraphicsReady ] = useState(false);
    const [ debugInfo, setDebugInfo ] = useState("");

    const canvasRef = useRef<HTMLCanvasElement>(null);
    const thumbCanvasRef = useRef<HTMLCanvasElement>(null);
    const playerRef = useRef<HTMLDivElement>(null);
    const speedTextRef = useRef<HTMLSpanElement>(null);
    const jhudRef = useRef<HTMLDivElement>(null);
    const inputContainerRef = useRef<HTMLDivElement>(null);
    const diffTimeTextRef = useRef<HTMLElement>(null);
    const diffSpeedTextRef = useRef<HTMLElement>(null);
    const fpsTextRef = useRef<HTMLSpanElement>(null);
    const frameStatsTextRef = useRef<HTMLSpanElement>(null);

    const graphicsRef = useRef<Graphics>(null);
    const surfaceRef = useRef<Surface>(null);
    const thumbSurfaceRef = useRef<Surface>(null);
    const botRef = useRef<StreamableBot>(null);
    const mapRef = useRef<StreamableMap>(null);
    const botDownloaderRef = useRef<BotDownloader>(null);
    const mapDownloaderRef = useRef<MapDownloader>(null);
    const diffBotRef = useRef<CompleteBot>(null);
    const diffBvhRef = useRef<Bvh>(null);
    const playbackRef = useRef<StreamableSession>(null);
    const thumbPlaybackRef = useRef<StreamableHead>(null);
    // the base speed while the free camera is on
    const [ freeCameraSpeed, setFreeCameraSpeed ] = useState<number | undefined>(undefined);
    const freeCameraRef = useRef<FreeCameraController>(null);
    freeCameraRef.current ??= new FreeCameraController(
        () => playerRef.current,
        () => {
            const bot = botRef.current;
            const session = playbackRef.current;
            return bot && session ? { bot, session } : undefined;
        },
        speed => {
            // one of the two cameras at a time
            if (speed !== undefined) thirdPersonRef.current?.stop(true);
            setFreeCameraSpeed(speed);
        },
    );
    useEffect(() => freeCameraRef.current?.attach(), []);
    // set while the third person camera is on
    const [ thirdPerson, setThirdPerson ] = useState<ThirdPersonState | undefined>(undefined);
    const thirdPersonRef = useRef<ThirdPersonController>(null);
    thirdPersonRef.current ??= new ThirdPersonController(
        () => playerRef.current,
        () => {
            const bot = botRef.current;
            const session = playbackRef.current;
            return bot && session ? { bot, session } : undefined;
        },
        state => {
            if (state !== undefined) freeCameraRef.current?.stop(true);
            setThirdPerson(state);
        },
    );
    useEffect(() => thirdPersonRef.current?.attach(), []);
    // The runner's avatar, which the free and third person cameras show: loaded the first time one is turned on in a replay, with a stand-in
    // drawn until then. The frame loop hands it to the graphics, which are shared with earlier replays, so it starts out
    // replacing theirs with the stand-in.
    const pendingAvatarRef = useRef<{ prepared: Uint8Array | undefined } | null>({ prepared: undefined });
    // the avatar last handed to the graphics, for new graphics after a lost device
    const shownAvatarRef = useRef<Uint8Array | undefined>(undefined);
    const avatarUserRef = useRef<number | undefined>(undefined);
    const avatarRetryRef = useRef<ReturnType<typeof setTimeout>>(undefined);
    // why the stand-in is showing, while it is
    const [ avatarStatus, setAvatarStatus ] = useState<string>();
    const showsAvatar = freeCameraSpeed !== undefined || thirdPerson !== undefined;
    const runnerId = replay?.userId;
    useEffect(() => {
        if (!showsAvatar || runnerId === undefined || avatarUserRef.current === runnerId) return;
        avatarUserRef.current = runnerId;
        setAvatarStatus("Loading the runner's avatar");
        let tries = 0;
        const tryLoad = () => loadAvatar(runnerId).then(result => {
            if (avatarUserRef.current !== runnerId) return;
            switch (result.status) {
                case "ready":
                    pendingAvatarRef.current = { prepared: result.prepared };
                    setAvatarStatus(undefined);
                    break;
                case "pending":
                    tries++;
                    if (tries < AVATAR_TRIES) {
                        setAvatarStatus("Waiting for Roblox to make the runner's avatar");
                        avatarRetryRef.current = setTimeout(tryLoad, AVATAR_RETRY_MS);
                    }
                    else {
                        setAvatarStatus("Roblox hasn't made the runner's avatar yet");
                        // turning a camera that shows it on again tries again
                        avatarUserRef.current = undefined;
                    }
                    break;
                case "none":
                    setAvatarStatus("Roblox has no avatar for the runner");
                    break;
                case "failed":
                    setAvatarStatus(`Couldn't load the runner's avatar: ${result.reason}`);
                    avatarUserRef.current = undefined;
                    break;
            }
        });
        tryLoad();
    }, [showsAvatar, runnerId]);
    useEffect(() => () => {
        avatarUserRef.current = undefined;
        clearTimeout(avatarRetryRef.current);
        pendingAvatarRef.current = { prepared: undefined };
        setAvatarStatus(undefined);
    }, [runnerId]);
    const diffPlaybackRef = useRef<CompleteHead>(null);

    const animTimer = useRef(0);
    const sessionTimer = useRef(0);
    // Requests more blocks to be downloaded; call after anything that changes which blocks are needed
    const pumpRef = useRef<() => void>(noop);
    const isShowingThumb = useRef(false);
    const [ videoOpen, setVideoOpen ] = useState(false);
    // the part of the replay to record, kept while the video panel is closed
    const [ videoSection, setVideoSection ] = useState<{ replayId: Replay["id"], section: VideoSection }>();
    // while recording a video or taking a screenshot the render loop doesn't draw, see recordVideo and takeScreenshot
    const recordingRef = useRef(false);
    // Bumped to load the replay again with new graphics after the device was lost, at the bot time in resumeRef
    const [ deviceGeneration, setDeviceGeneration ] = useState(0);
    const resumeRef = useRef<{ id: typeof id, botTime: number } | null>(null);
    // the lost graphics the render loop already recovered from or reported
    const handledLossRef = useRef<Graphics>(null);

    // graphics presets: one picked by the player, or auto, which measures this device once and remembers the result
    const applyIndoorShading = useCallback((enabled: boolean) => {
        graphicsRef.current?.set_sky_occlusion(enabled ? 1 : 0);
    }, []);
    const graphicsSettings = useGraphicsSettings(replay?.mapId, applyIndoorShading);
    const { mode: graphicsMode, autoLevel, setAutoLevel, renderScale, indoorShading } = graphicsSettings;
    // the preset auto is measuring right now
    const [ tuningLevel, setTuningLevel ] = useState<GraphicsLevel | undefined>(undefined);
    const tunerRef = useRef<AutoGraphicsTuner | null>(null);
    const graphicsLevel: GraphicsLevel = graphicsMode !== "auto"
        ? graphicsMode
        : autoLevel ?? tuningLevel ?? (graphicsReady ? guessGraphicsLevel() : "medium");
    const pixelRatio = canvasPixelRatio(graphicsLevel, renderScale);
    // the seek bar thumbnail draws the scene a second time while hovering, too costly on Low
    const thumbEnabled = graphicsReady && graphicsLevel !== "low";
    // for the setup and the render loop, which outlive renders
    const graphicsLevelRef = useRef(graphicsLevel);
    const indoorShadingRef = useRef(indoorShading);
    const pixelRatioRef = useRef(pixelRatio);
    const thumbEnabledRef = useRef(thumbEnabled);
    const pausedRef = useRef(paused);
    useLayoutEffect(() => {
        graphicsLevelRef.current = graphicsLevel;
        pixelRatioRef.current = pixelRatio;
        thumbEnabledRef.current = thumbEnabled;
        indoorShadingRef.current = indoorShading;
        pausedRef.current = paused;
    }, [graphicsLevel, pixelRatio, thumbEnabled, indoorShading, paused]);

    const setError = useCallback((error: React.ReactNode) => {
        setErrorState(error);
        setLoading(false);
    }, []);

    useEffect(() => {
        if (replay) {
            document.title = `${getReplayTitle(replay)} - replays - strafes`;
        }
        else {
            document.title = `replays - strafes`;
        }
    }, [replay]);

    useEffect(() => {
        // A failed refetch keeps the replay it had, which can keep playing
        if (replayQuery.isError && !replay) {
            setError(<ErrorWithReason issue="Couldn't load the replay." error={replayQuery.error} />);
            return;
        }
        if (replayQuery.isSuccess) {
            if (!replay) {
                setError("There's no time with this ID.");
                return;
            }
            if (!replay.hasBot) {
                setError("No replay exists for this time.");
                return;
            }
        }
        else if (!replay) {
            setLoadStep("replay");
            return;
        }

        let isCanceled = false;
        let pumpInterval: ReturnType<typeof setInterval> | undefined = undefined;
        setDiffReady(false);
        setLoading(true);
        setLoadStep("player");
        downloadStats.set(undefined);

        // started before any downloads, so its script isn't queued behind them on a server with few connections
        getMapAssetLoader();

        const promise = async () => {
            // compiled once and shared with the map asset worker
            await init({ module_or_path: await compiledWasm() });

            if (isCanceled) return;

            const canvas = canvasRef.current;
            if (!canvas) {
                setError("Couldn't setup bot playback.");
                return;
            }

            try {
                setLoadStep("graphics");
                const { graphics, surface } = await getGraphicsAndSurface(canvas);
                setGraphicsReady(true);

                if (replay.compareTimeId) {
                    queryClient.query(replayAssetQueries.bot(replay.compareTimeId)).catch(noop);
                }

                setDebugInfo(graphics.debug_info());

                const mapPromise = async () => {
                    let url: string;
                    try {
                        url = await queryClient.query(queries.replays.mapURL(replay.mapId));
                    }
                    catch (err) {
                        setError(<ErrorWithReason issue="Couldn't load map file." error={err} />);
                        return null;
                    }
                    const mapDownloader = new MapDownloader(url);
                    try {
                        const map = await new_streamable_map(mapDownloader, graphics, 512000);
                        // the blocks downloaded with the header are loaded like any other group
                        getMapAssetLoader().submit(map, graphics, map.take_runoff_jobs());
                        mapDownloaderRef.current = mapDownloader;
                        return map;
                    }
                    catch (err) {
                        console.error(err);
                        setError("Couldn't load map file.");
                        return null;
                    }
                };

                const botPromise = async () => {
                    let url: string;
                    try {
                        url = await queryClient.query(queries.replays.botURL(replay.id));
                    }
                    catch (err) {
                        setError(<ErrorWithReason issue="Couldn't load bot file." error={err} />);
                        return null;
                    }
                    const botDownloader = new BotDownloader(url);
                    try {
                        const bot = await new_streamable_bot(botDownloader, replay.time / 1000, 512000);
                        botDownloaderRef.current = botDownloader;
                        return bot;
                    }
                    catch (err) {
                        console.error(err);
                        setError("Couldn't load bot file.");
                        return null;
                    }
                };

                setLoadStep("files");
                const [map, bot] = await Promise.all([mapPromise(), botPromise()]);

                const mapDownloader = mapDownloaderRef.current;
                const botDownloader = botDownloaderRef.current;
                if (isCanceled || !map || !bot || !mapDownloader || !botDownloader) {
                    if (map) getMapAssetLoader().releaseMap(map);
                    return;
                }
                
                const playback = new StreamableSession(bot, 0);
                
                playbackRef.current = playback;
                graphicsRef.current = graphics;
                surfaceRef.current = surface;

                graphics.set_sky_occlusion(indoorShadingRef.current ? 1 : 0);

                botRef.current = bot;
                mapRef.current = map;

                const width = canvas.clientWidth;
                const height = canvas.clientHeight;
                handleCanvasSize(width, height, graphics, [surface], pixelRatioRef.current);

                playback.advance_time(bot, map, 0);
                playback.set_bot_time(bot, map, 0, 0);

                let thumbPlayback: StreamableHead | null = null;
                let thumbSurface: Surface | null = null;
                const thumbCanvas = thumbCanvasRef.current;
                if (thumbCanvas) {
                    thumbPlayback = new StreamableHead(bot, 0);
                    thumbSurface = graphics.new_surface(thumbCanvas);
                    handleCanvasSize(PLAYER_THUMB_HEIGHT * PLAYER_ASPECT_RATIO, PLAYER_THUMB_HEIGHT, graphics, [thumbSurface], window.devicePixelRatio);
                    thumbPlayback.set_time(bot, 0);
                    thumbPlaybackRef.current = thumbPlayback;
                    thumbSurfaceRef.current = thumbSurface;
                }

                const botDuration = bot.duration();
                const runDuration = bot.run_duration(replay.course);
                setDuration(runDuration);
                const offset = botDuration - runDuration;
                setBotOffset(offset);
                playbackTime.set(-offset);
                // after a lost device, carry on where the last graphics stopped
                const resume = resumeRef.current;
                resumeRef.current = null;
                if (resume?.id === id) {
                    playback.set_bot_time(bot, map, sessionTimer.current, getSafeTime(resume.botTime, bot));
                    playback.set_paused(bot, map, sessionTimer.current, pausedRef.current);
                    playbackTime.set(resume.botTime - offset);
                }
                // from here on, loading only means waiting for the blocks around the playback time;
                // the render loop clears it, so the spinner doesn't blink off while the start is still downloading
                setLoadStep("buffering");

                const diffBotPromise = async () => {
                    if (replay.compareTimeId) {
                        try {
                            const diffBotFile = await queryClient.query(replayAssetQueries.bot(replay.compareTimeId!));
                            if (!diffBotFile || isCanceled) return;
                            
                            const diffBot = new CompleteBot(diffBotFile);
                            diffBotRef.current = diffBot;
                            diffBvhRef.current = new Bvh(diffBot);
                            diffPlaybackRef.current = new CompleteHead(diffBot, 0);
                            setDiffReady(true);
                        }
                        catch (error) {
                            console.error("Couldn't initialize comparison replay", error);
                        }
                    }
                };

                diffBotPromise();

                // Picks the highest priority block that isn't already downloaded or in flight, or undefined if nothing is needed right now
                const pickNextBlock = (): (() => Promise<boolean>) | undefined => {
                    const thumbTime = thumbPlayback?.get_run_time(bot, replay.course);
                    const downloadBot = (block: BotBlockRange) => () => ingestBotBlock(block, botDownloader, bot);
                    const downloadMap = (block: MapBlockRange) => () => ingestMapBlock(block, mapDownloader, map, graphics);

                    if (thumbTime !== undefined) {
                        const botBlock = bot.next_block_at_time(thumbTime);
                        if (botBlock) return downloadBot(botBlock);
                    }

                    if (thumbPlayback && thumbSurface && thumbTime !== undefined) {
                        const mapBlock = map.next_block_head_throttled(bot, thumbPlayback, thumbSurface);
                        if (mapBlock) return downloadMap(mapBlock);
                    }

                    const botBlock = bot.next_block_throttled(playback, 2);
                    if (botBlock) return downloadBot(botBlock);

                    const freeCamera = freeCameraRef.current?.cameraFor(playback);
                    const thirdPerson = thirdPersonRef.current?.active;
                    const mapBlock = freeCamera
                        ? map.next_block_free_camera(playback, freeCamera, surface)
                        : thirdPerson
                        ? map.next_block_third_person(bot, playback, surface, thirdPerson)
                        : map.next_block_session(bot, playback, surface);
                    if (mapBlock) return downloadMap(mapBlock);

                    const eagerBotBlock = bot.next_block_eager(playback, 2);
                    if (eagerBotBlock) return downloadBot(eagerBotBlock);

                    return undefined;
                };

                // Fills free download slots. Safe to call at any time and as often as needed, so that blocks which become
                // needed later (failed downloads, seeking, the tab becoming visible again) always get picked up.
                // The stats only change when a download starts or finishes
                const updateDownloadStats = () => {
                    if (!isCanceled) downloadStats.set(readDownloadStats(bot, map, offset));
                };
                updateDownloadStats();

                let activeDownloads = 0;
                const pump = () => {
                    try {
                        let started = false;
                        while (!isCanceled && activeDownloads < MAX_CONCURRENT_DOWNLOADS) {
                            const download = pickNextBlock();
                            if (!download) break;
                            ++activeDownloads;
                            started = true;
                            download().then((success) => {
                                --activeDownloads;
                                updateDownloadStats();
                                if (success) pump();
                                // Back off a little so a failing server doesn't get hammered
                                else setTimeout(pump, 1000);
                            });
                        }
                        if (started) updateDownloadStats();
                    }
                    catch (err) {
                        console.error(err);
                    }
                };

                pumpRef.current = pump;
                // Background tabs throttle timers, but this still keeps downloads moving while hidden
                pumpInterval = setInterval(pump, 250);
                document.addEventListener("visibilitychange", pump);
                pump();
            }
            catch (err) {
                console.error(err);
                setError(err instanceof Error ? err.message : "Something went wrong trying to initialize the playback engine.");
            }
        };

        promise().catch((err) => {
            if (!isCanceled) {
                console.error(err);
                setError(err instanceof Error ? err.message : "Something went wrong trying to load the replay.");
            }
        });

        return () => {
            isCanceled = true;
            clearInterval(pumpInterval);
            document.removeEventListener("visibilitychange", pumpRef.current);
            pumpRef.current = noop;
            if (mapRef.current) getMapAssetLoader().releaseMap(mapRef.current);
            releaseRefs([playbackRef, thumbPlaybackRef, graphicsRef, surfaceRef, thumbSurfaceRef, botRef, mapRef, botDownloaderRef, mapDownloaderRef, diffPlaybackRef, diffBvhRef, diffBotRef]);
        };
    }, [id, playbackTime, downloadStats, queryClient, replay, replayQuery.error, replayQuery.isError, replayQuery.isSuccess, setError, deviceGeneration]);

    // Loads the replay again with a new device after the last one was lost, where it was. Returns false if the last
    // recovery was too recent.
    const recoverDevice = useCallback((): boolean => {
        const now = performance.now();
        if (lastDeviceRecoveryMs !== undefined && now - lastDeviceRecoveryMs < DEVICE_RECOVERY_INTERVAL_MS) {
            return false;
        }
        lastDeviceRecoveryMs = now;
        const playback = playbackRef.current;
        if (playback) {
            resumeRef.current = { id, botTime: playback.get_bot_time() };
        }
        pendingAvatarRef.current ??= { prepared: shownAvatarRef.current };
        setLoading(true);
        setDeviceGeneration(generation => generation + 1);
        return true;
    }, [id]);

    // Resizing a canvas clears it, and ResizeObserver runs after this frame's render, so resizing there would show
    // a black frame. Instead the render loop resizes right before it draws.
    const canvasSizeDirty = useRef(false);
    const onResize = useCallback((width: number, height: number) => {
        const graphics = graphicsRef.current;
        const surface = surfaceRef.current;
        const thumbSurface = thumbSurfaceRef.current;
        if (!graphics) return;
        if (surface) {
            handleCanvasSize(width, height, graphics, [surface], pixelRatioRef.current);
        }
        if (thumbSurface) {
            handleCanvasSize(PLAYER_THUMB_HEIGHT * PLAYER_ASPECT_RATIO, PLAYER_THUMB_HEIGHT, graphics, [thumbSurface], window.devicePixelRatio);
        }
    }, []);

    useLayoutEffect(() => {
        let animationId: number;
        const stats = new PlaybackStats();
        // the preset last applied and to which graphics, and the pixel ratio last sized for (setup sizes new
        // graphics' canvas), so the loop applies changes from the menu or auto measuring right before drawing
        let appliedGraphics: Graphics | undefined;
        let appliedLevel: GraphicsLevel | undefined;
        let appliedPixelRatio = pixelRatioRef.current;
        // when this replay's first frame was drawn, for device lost reports
        let firstRenderMs: number | undefined;

        if (replay?.course === undefined) {
            return;
        }
        const course = replay.course;

        // auto graphics: measure while the replay plays in a visible tab
        const stepAutoGraphics = (timeMs: number, graphics: Graphics, playback: StreamableSession) => {
            const tuner = tunerRef.current;
            if (!tuner) {
                return;
            }
            const counting = !playback.is_buffering() && document.visibilityState === "visible";
            const decision = tuner.update(timeMs, counting, () => graphics.take_gpu_frame_ms());
            if (!decision) {
                return;
            }
            setTuningLevel(decision.level);
            if (decision.done) {
                tunerRef.current = null;
                setAutoLevel(decision.level);
            }
        };

        // the speed, input, JHUD and seek bar
        const updateHud = (playback: StreamableSession, bot: StreamableBot, speed: number, speedText: HTMLElement, input: HTMLDivElement) => {
            playbackTime.set(Math.min(playback.get_bot_time() - botOffset, bot.duration()));
            const newText = speed.toFixed(2).toString();
            if (speedText.innerText !== newText) {
                speedText.innerText = newText;
            }
            updateInputDisplay(input, playback);
            const jhud = jhudRef.current;
            if (jhud) {
                const jumpStats = playback.get_jump_stats(bot);
                updateJhudDisplay(jhud, jumpStats);
                jumpStats?.free();
            }
        };

        const getDiffView = (): DiffView | undefined => {
            const bot = diffBotRef.current;
            const bvh = diffBvhRef.current;
            const playback = diffPlaybackRef.current;
            const timeElement = diffTimeTextRef.current;
            const speedElement = diffSpeedTextRef.current;
            if (bot && bvh && playback && timeElement && speedElement) {
                return { bot, bvh, playback, timeElement, speedElement };
            }
            return undefined;
        };

        const animate = (timeMs: number) => {
            const time = timeMs / 1000;
            animationId = requestAnimationFrame(animate);
            stats.frame(timeMs, fpsTextRef.current);

            const playback = playbackRef.current;
            const bot = botRef.current;
            const map = mapRef.current;
            const graphics = graphicsRef.current;
            const surface = surfaceRef.current;
            const speedText = speedTextRef.current;
            const input = inputContainerRef.current;

            const lostReport = graphics ? lostGraphics.get(graphics) : undefined;
            if (graphics && lostReport !== undefined && !recordingRef.current && handledLossRef.current !== graphics) {
                handledLossRef.current = graphics;
                console.error(lostReport);
                if (!recoverDevice()) {
                    setError(lostReport);
                }
            }

            if (playback && bot && map && graphics && surface && speedText && input && lostReport === undefined && !recordingRef.current) {
                const newSessionTime = sessionTimer.current + time - animTimer.current;
                try {
                    if (graphics !== appliedGraphics || graphicsLevelRef.current !== appliedLevel) {
                        graphics.set_graphics_quality(toGraphicsQuality(graphicsLevelRef.current));
                        appliedGraphics = graphics;
                        appliedLevel = graphicsLevelRef.current;
                    }
                    if (pixelRatioRef.current !== appliedPixelRatio) {
                        canvasSizeDirty.current = true;
                        appliedPixelRatio = pixelRatioRef.current;
                    }
                    const canvas = canvasRef.current;
                    if (canvasSizeDirty.current && canvas) {
                        canvasSizeDirty.current = false;
                        onResize(canvas.clientWidth, canvas.clientHeight);
                    }
                    getMapAssetLoader().uploadReady(map, graphics);
                    playback.advance_time(bot, map, newSessionTime);
                    const promoteStart = performance.now();
                    map.promote_ready_assets(graphics);
                    const renderStart = performance.now();
                    const freeCamera = freeCameraRef.current?.cameraFor(playback);
                    const thirdPerson = thirdPersonRef.current?.active;
                    const pendingAvatar = pendingAvatarRef.current;
                    if (pendingAvatar) {
                        pendingAvatarRef.current = null;
                        shownAvatarRef.current = pendingAvatar.prepared;
                        try {
                            graphics.set_character(pendingAvatar.prepared);
                        }
                        catch (err) {
                            console.warn("Couldn't load the runner's avatar", err);
                            setAvatarStatus(`Couldn't load the runner's avatar: ${err}`);
                        }
                    }
                    if (freeCamera) {
                        freeCameraRef.current?.step(timeMs);
                        graphics.render_free_camera(surface, map, bot, playback, freeCamera);
                    }
                    else if (thirdPerson) {
                        graphics.render_third_person(surface, map, bot, playback, thirdPerson);
                    }
                    else {
                        graphics.render_session(surface, map, bot, playback);
                    }
                    firstRenderMs ??= timeMs;
                    stats.addRender(renderStart - promoteStart, performance.now() - renderStart);
                    stats.report(frameStatsTextRef.current, graphics);
                    stepAutoGraphics(timeMs, graphics, playback);

                    setLoading(playback.is_buffering());
                    reportGraphicsErrors(graphics, setError, () => {
                        const canvas = canvasRef.current;
                        const seconds = ((timeMs - (firstRenderMs ?? timeMs)) / 1000).toFixed(1);
                        return `GPU: ${gpuName}, preset ${graphicsLevelRef.current}${tunerRef.current ? " (auto measuring)" : ""}, `
                            + `${canvas?.width}x${canvas?.height}, ${seconds} s after the first frame`;
                    });

                    const speed = playback.get_speed(bot);
                    updateHud(playback, bot, speed, speedText, input);

                    const thumbPlayback = thumbPlaybackRef.current;
                    const thumbSurface = thumbSurfaceRef.current;
                    if (thumbPlayback && thumbSurface && isShowingThumb.current && thumbEnabledRef.current) {
                        graphics.render_head(thumbSurface, map, bot, thumbPlayback);
                    }

                    const diff = getDiffView();
                    if (diff) {
                        updateDiff(diff, playback, bot, course, speed);
                    }
                }
                catch (err) {
                    console.error(err);
                    setError("Something went wrong while trying to render the replay.");
                }

                sessionTimer.current = newSessionTime;
            }

            animTimer.current = time;
        }

        animationId = requestAnimationFrame(animate);
        return () => cancelAnimationFrame(animationId);
    }, [setError, replay?.course, botOffset, playbackTime, setAutoLevel, onResize, recoverDevice]);

    // The player and the info below it fill the window below the app bar. The site footer sits just past the bottom,
    // so it's a scroll away instead of taking space from the player.
    // One observer measures everything that affects that space. The info renders once there's a size, hence the callback ref.
    const [ footerElement, setFooterElement ] = useState<HTMLDivElement | null>(null);
    const [ measuredFooterHeight, setMeasuredFooterHeight ] = useState(FOOTER_HEIGHT);
    const [ playerArea, setPlayerArea ] = useState<{ width: number, height: number } | undefined>(undefined);
    const footerAreaKey = useRef("");
    const footerWidthRef = useRef(0);
    useLayoutEffect(() => {
        const area = playerRef.current;
        const root = document.getElementById("root");
        const main = area?.closest("main");
        if (!area || !root || !main) return;
        const header = document.querySelector("header");
        const update = () => {
            if (document.fullscreenElement) {
                // the browser sizes the fullscreen player to the screen
                setPlayerArea(old => old && old.width === area.clientWidth && old.height === area.clientHeight ? old : { width: area.clientWidth, height: area.clientHeight });
                return;
            }
            const top = area.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop;
            const bottomPadding = parseFloat(getComputedStyle(main).paddingBottom) + parseFloat(getComputedStyle(area.parentElement!).paddingBottom);
            const width = area.clientWidth;
            const height = Math.floor(root.clientHeight - top - bottomPadding);
            setPlayerArea(old => old && old.width === width && old.height === height ? old : { width, height });
            const areaKey = `${width}x${height}`;
            const sameArea = areaKey === footerAreaKey.current;
            footerAreaKey.current = areaKey;
            if (footerElement) {
                // hidden while fullscreen, which leaves the last height for when it comes back
                const footerRect = footerElement.getBoundingClientRect();
                const footerHeight = Math.ceil(footerRect.height);
                if (footerHeight > 0) {
                    const footerWidth = Math.round(footerRect.width);
                    // The info's width follows the player's, which depends on the info's height, so a different height can
                    // rewrap it back and forth forever. Within one area size, a change that came with a new width only grows,
                    // which always settles. At the same width the content itself changed (e.g. reactions), so take it as is.
                    const sameWidth = footerWidth === footerWidthRef.current;
                    footerWidthRef.current = footerWidth;
                    setMeasuredFooterHeight(old => sameArea && !sameWidth && footerHeight < old ? old : footerHeight);
                }
            }
        };
        update();
        const observer = new ResizeObserver(update);
        // the window, and the player's width within it
        observer.observe(root);
        observer.observe(area);
        // the app bar wraps onto more lines on narrow screens, and the info's text rewraps
        if (header) observer.observe(header);
        if (footerElement) observer.observe(footerElement);
        window.addEventListener("resize", update);
        document.addEventListener("fullscreenchange", update);
        return () => {
            observer.disconnect();
            window.removeEventListener("resize", update);
            document.removeEventListener("fullscreenchange", update);
        };
    }, [error, footerElement]);

    // The canvas is sized to match what it's shown at whenever that changes. Watching the canvas itself catches every cause:
    // the window, the info rewrapping, fullscreen. It renders once there's a size, hence the callback ref.
    const [ canvasElement, setCanvasElementState ] = useState<HTMLCanvasElement | null>(null);
    const setCanvasElement = useCallback((canvas: HTMLCanvasElement | null) => {
        canvasRef.current = canvas;
        setCanvasElementState(canvas);
    }, []);


    // start measuring when auto has nothing saved for this device, once graphics are set up
    useEffect(() => {
        if (graphicsMode !== "auto" || autoLevel !== undefined || !graphicsReady) {
            tunerRef.current = null;
            setTuningLevel(undefined);
            return;
        }
        if (!tunerRef.current) {
            const start = guessGraphicsLevel();
            tunerRef.current = new AutoGraphicsTuner(start);
            setTuningLevel(start);
        }
    }, [graphicsMode, autoLevel, graphicsReady]);

    useLayoutEffect(() => {
        if (!canvasElement) return;
        const observer = new ResizeObserver(() => {
            canvasSizeDirty.current = true;
        });
        observer.observe(canvasElement);
        return () => observer.disconnect();
    }, [canvasElement]);

    const onSetPlayback = useCallback((time: number) => {
        playbackTime.set(time);
        const playback = playbackRef.current;
        const bot = botRef.current;
        const map = mapRef.current;
        if (playback && bot && map) {
            playback.set_bot_time(bot, map, sessionTimer.current, getSafeTime(time + botOffset, bot));
            if (!paused) {
                playback.set_paused(bot, map, sessionTimer.current, false);
            }
            pumpRef.current();
        }
    }, [botOffset, paused, playbackTime]);

    const onDragPlayback = useCallback((time: number) => {
        playbackTime.set(time);
        const playback = playbackRef.current;
        const bot = botRef.current;
        const map = mapRef.current;
        if (playback && bot && map) {
            playback.set_bot_time(bot, map, sessionTimer.current, getSafeTime(time + botOffset, bot));
            playback.set_paused(bot, map, sessionTimer.current, true);
            pumpRef.current();
        }
    }, [botOffset, playbackTime]);

    const onSeek = useCallback((offset: number) => {
        const playback = playbackRef.current;
        const bot = botRef.current;
        const map = mapRef.current;
        if (playback && bot && map) {
            const curTime = playback.get_bot_time();
            const newTime = curTime + offset;
            playback.set_bot_time(bot, map, sessionTimer.current, getSafeTime(newTime, bot));
            pumpRef.current();
        }
    }, []);

    const onReset = useCallback(() => {
        const playback = playbackRef.current;
        const bot = botRef.current;
        const map = mapRef.current;
        if (playback && bot && map) {
            playback.set_bot_time(bot, map, sessionTimer.current, 0.0001);
            pumpRef.current();
        }
    }, []);

    const onSetPause = useCallback((paused: boolean) => {
        setPaused(paused);
        const playback = playbackRef.current;
        const bot = botRef.current;
        const map = mapRef.current;
        if (playback && bot && map) {
            playback.set_paused(bot, map, sessionTimer.current, paused);
        }
    }, []);

    const onFullscreen = useCallback((fullscreen: boolean) => {
        setFullscreen(fullscreen);
        if (fullscreen) {
            playerRef.current?.requestFullscreen();
        }
        else if (document.fullscreenElement !== null) {
            document.exitFullscreen();
        }
    }, []);

    const onCameraClick = useCallback(() => {
        freeCameraRef.current?.lockMouse();
        thirdPersonRef.current?.lockMouse();
    }, []);

    const onChangePlaybackSpeed = useCallback((speed: number) => {
        setPlaybackSpeed(speed);
        const playback = playbackRef.current;
        const bot = botRef.current;
        const map = mapRef.current;
        if (playback && bot && map) {
            playback.set_scale(bot, map, sessionTimer.current, speed);
        }
    }, []);

    const getRecordingSources = useCallback((): RecordingSources | undefined => {
        const graphics = graphicsRef.current;
        const map = mapRef.current;
        const bot = botRef.current;
        if (!graphics || !map || !bot) return undefined;
        return {
            graphics, map, bot, compareBot: diffBotRef.current ?? undefined, pump: () => pumpRef.current(),
            takeGraphicsErrors: () => takeGraphicsErrors(graphics),
        };
    }, []);

    const onRecordingChange = useCallback((recording: boolean) => {
        recordingRef.current = recording;
        // the recording draws with its own preset
        if (!recording) graphicsRef.current?.set_graphics_quality(toGraphicsQuality(graphicsLevelRef.current));
    }, []);

    // Draws the player's view as a screenshot, or undefined while there's nothing to draw or a video is recording
    const captureScreenshot = useCallback((settings: ScreenshotSettings, onProgress?: (fraction: number) => void) => {
        const graphics = graphicsRef.current;
        const map = mapRef.current;
        const bot = botRef.current;
        const session = playbackRef.current;
        if (!graphics || !map || !bot || !session || !replay || lostGraphics.has(graphics) || recordingRef.current) {
            return undefined;
        }
        const filename = screenshotFilename(replay, session.get_bot_time() - botOffset);
        recordingRef.current = true;
        return takeScreenshot({ graphics, map, bot, session, settings, onProgress })
            .then(png => ({ png, filename }))
            .finally(() => {
                recordingRef.current = false;
            });
    }, [replay, botOffset]);

    // what happened to the last screenshot taken with the shortcut
    const [ screenshotNotice, setScreenshotNotice ] = useState<string>();
    const screenshotNoticeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
    // `stays` keeps it until the next one
    const showScreenshotNotice = useCallback((notice: string, stays = false) => {
        setScreenshotNotice(notice);
        clearTimeout(screenshotNoticeTimer.current);
        if (!stays) {
            screenshotNoticeTimer.current = setTimeout(() => setScreenshotNotice(undefined), SCREENSHOT_NOTICE_MS);
        }
    }, []);
    useEffect(() => () => clearTimeout(screenshotNoticeTimer.current), []);
    const onScreenshot = useCallback(async () => {
        try {
            const settings = readScreenshotSettings();
            const capture = captureScreenshot(settings, fraction => showScreenshotNotice(`Taking screenshot: ${Math.floor(fraction * 100)}%`, true));
            if (!capture) return;
            const { png, filename } = await capture;
            downloadBlob(png, filename);
            showScreenshotNotice("Screenshot saved");
        }
        catch (err) {
            console.error(err);
            showScreenshotNotice(`Couldn't take the screenshot: ${err instanceof Error ? err.message : String(err)}`);
        }
    }, [captureScreenshot, showScreenshotNotice]);

    const section = videoSection && videoSection.replayId === replay?.id ? videoSection.section : undefined;
    const replayId = replay?.id;
    const onChangeSection = useCallback((section: VideoSection | undefined) => {
        setVideoSection(section && replayId !== undefined ? { replayId, section } : undefined);
    }, [replayId]);
    const getPlayerTime = useCallback(() => playbackTime.get() + botOffset, [playbackTime, botOffset]);
    const onShowTime = useCallback((time: number) => {
        onDragPlayback(time - botOffset);
        setPaused(true);
    }, [onDragPlayback, botOffset]);

    const onOpenVideo = useCallback(() => setVideoOpen(true), []);
    const onCloseVideo = useCallback(() => setVideoOpen(false), []);

    // Also scrolls back up to the player
    const onCommentSeek = useCallback((seconds: number) => {
        onSetPlayback(seconds);
        document.getElementById("root")?.scrollTo({ top: 0, behavior: "smooth" });
    }, [onSetPlayback]);

    const setThumbTime = useCallback((reqTime: number) => {
        const time = reqTime + botOffset;
        const bot = botRef.current;
        const playback = thumbPlaybackRef.current;
        if (playback && bot) {
            try {
                playback.set_time(bot, time);
                pumpRef.current();
            }
            catch {}
        }
    }, [botOffset]);

    const setShowingThumb = useCallback((showing: boolean) => {
        isShowingThumb.current = showing;
    }, []);

    useEffect(() => {
        const handler = () => {
            if (!document.fullscreenElement) {
                onFullscreen(false);
            }
        }
        document.addEventListener("fullscreenchange", handler)

        return () => {
            document.removeEventListener("fullscreenchange", handler);
        };
    }, [onFullscreen]);

    let gameColor = "";
    let styleColor = "";
    if (replay) {
        gameColor = getGameColor(replay.game, theme);
        styleColor = getStyleColor(replay.style, theme);
    }

    const footerHeight = fullscreen ? 0 : measuredFooterHeight;
    // The space measured for the player and the info, grown to fit the smallest player allowed. Fullscreen is the screen.
    const areaHeight = !playerArea ? 0
        : fullscreen ? playerArea.height
        : Math.max(playerArea.height, Math.min(MIN_PLAYER_HEIGHT, playerArea.width / PLAYER_ASPECT_RATIO) + footerHeight);
    const { playerWidth, playerHeight } = playerArea ? getPlayerSize(playerArea.width, areaHeight - footerHeight, fullscreen) : { playerWidth: 0, playerHeight: 0 };

    const thumbSize = FOOTER_HEIGHT - 12;
    const mapLink = replay ? `/maps/${replay.mapId}?game=${replay.game}&style=${replay.style}&course=${replay.course}` : "";
    const mapInfo = replay ? maps[replay.mapId] : undefined;
    const tierColor = getMapTierColor(mapInfo?.tier);
    const allowDiff = Boolean(replay?.compareTimeId && diffReady);

    return (
        <Box
            sx={{
                flexGrow: 1,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center"
            }}>
            {error !== null &&
            <Alert
                severity="error"
                sx={{ mb: 1 }}
                action={replayQuery.isError &&
                    <Button color="inherit" size="small" disabled={replayQuery.isFetching} onClick={() => {
                        setErrorState(null);
                        setLoading(true);
                        replayQuery.refetch();
                    }}>
                        Try again
                    </Button>}>
                {error}
            </Alert>}
            <Box
                ref={playerRef}
                style={{ height: fullscreen || !playerArea ? "100%" : areaHeight }}
                sx={{
                    width: "100%"
                }}
            >
                {playerArea &&
                <Box
                    style={{
                        width: playerArea.width,
                        height: areaHeight
                    }}
                    sx={{
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "center",
                        justifyContent: "center"
                    }}>
                    <ThemeProvider theme={playerTheme}>
                        <Box
                            style={{
                                width: playerWidth,
                                height: playerHeight
                            }}
                            sx={{
                                position: "relative",
                                // sized exactly, like the info below
                                flexShrink: 0,
                                bgcolor: "black",
                                // drawn over the video whatever the site's theme, see playerTheme
                                colorScheme: "dark"
                            }}>
                            <canvas
                                ref={setCanvasElement}
                                style={{
                                    position: "absolute",
                                    top: 0,
                                    left: 0,
                                    width: playerWidth,
                                    height: playerHeight
                                }}
                            />
                            <Box
                                style={{
                                    width: playerWidth,
                                    height: playerHeight
                                }}
                                sx={{
                                    position: "absolute",
                                    top: 0
                                }}>
                                <PlaybackOverlay
                                    time={playbackTime}
                                    downloadStats={downloadStats}
                                    duration={duration}
                                    paused={paused}
                                    offset={botOffset}
                                    fullscreen={fullscreen}
                                    speed={playbackSpeed}
                                    onDragPlayback={onDragPlayback}
                                    onSetPlayback={onSetPlayback}
                                    onSetPause={onSetPause}
                                    onFullscreen={onFullscreen}
                                    onSeek={onSeek}
                                    onReset={onReset}
                                    onSetSpeed={onChangePlaybackSpeed}
                                    speedTextRef={speedTextRef}
                                    jhudRef={jhudRef}
                                    playerWidth={playerWidth}
                                    playerHeight={playerHeight}
                                    inputContainerRef={inputContainerRef}
                                    loading={loading}
                                    errorReplay={!!error}
                                    diffSpeedTextRef={diffSpeedTextRef}
                                    diffTimeTextRef={diffTimeTextRef}
                                    allowDiff={allowDiff}
                                    thumbCanvasRef={thumbCanvasRef}
                                    setThumbTime={setThumbTime}
                                    showThumb={graphicsReady}
                                    thumbEnabled={thumbEnabled}
                                    debugInfo={debugInfo}
                                    fpsTextRef={fpsTextRef}
                                    frameStatsTextRef={frameStatsTextRef}
                                    setShowingThumb={setShowingThumb}
                                    graphicsSettings={graphicsSettings}
                                    graphicsLevel={graphicsLevel}
                                    commentMarkers={commentMarkers}
                                    onOpenVideo={graphicsReady && !error && canRecordVideo() ? onOpenVideo : undefined}
                                    onScreenshot={graphicsReady && !error ? onScreenshot : undefined}
                                    onCameraClick={showsAvatar ? onCameraClick : undefined}
                                    freeCameraSpeed={freeCameraSpeed}
                                    thirdPerson={thirdPerson}
                                    avatarStatus={avatarStatus}
                                />
                            </Box>
                            {(loading && !error && !videoOpen) &&
                            <Box
                                sx={{
                                    position: "absolute",
                                    top: "50%",
                                    left: "50%",
                                    display: "flex",
                                    flexDirection: "column",
                                    alignItems: "center",
                                    justifyContent: "center",
                                    transform: "translate(-50%, -50%)",
                                    userSelect: "none"
                                }}>
                                <CircularProgress size={Math.max(40, Math.round(playerHeight / 10))} />
                                <Box
                                    sx={{
                                        mt: 1.5,
                                        display: "flex",
                                        flexDirection: "column",
                                        alignItems: "center",
                                        gap: 0.75,
                                        px: 1.25,
                                        py: 0.75,
                                        borderRadius: 1,
                                        bgcolor: "rgba(0, 0, 0, 0.5)",
                                        color: "common.white"
                                    }}>
                                    <Typography variant="body2" sx={{ whiteSpace: "nowrap" }}>
                                        {LOAD_STEPS[loadStep]}
                                    </Typography>
                                    <Box sx={{ display: "flex", gap: 0.75 }} aria-hidden>
                                        {LOAD_STEP_ORDER.map((step, index) => (
                                            <Box
                                                key={step}
                                                sx={{
                                                    width: 6,
                                                    height: 6,
                                                    borderRadius: "50%",
                                                    bgcolor: index <= LOAD_STEP_ORDER.indexOf(loadStep) ? "primary.main" : "rgba(255, 255, 255, 0.3)",
                                                    transition: "background-color 0.2s"
                                                }} />
                                        ))}
                                    </Box>
                                </Box>
                            </Box>}
                            {screenshotNotice &&
                            <Box
                                role="status"
                                sx={{
                                    position: "absolute",
                                    top: 12,
                                    left: "50%",
                                    transform: "translateX(-50%)",
                                    px: 1.5,
                                    py: 0.5,
                                    borderRadius: "8px",
                                    bgcolor: "rgba(20, 20, 20, 0.85)",
                                    color: "white",
                                    fontSize: "14px",
                                    pointerEvents: "none",
                                    userSelect: "none"
                                }}>
                                {screenshotNotice}
                            </Box>}
                            {videoOpen && replay &&
                            <VideoPanel
                                // a recording belongs to the replay it started on
                                key={replay.id}
                                getSources={getRecordingSources}
                                captureScreenshot={captureScreenshot}
                                filename={videoFilename(replay, section, botOffset)}
                                replaySeconds={duration + botOffset}
                                runStart={botOffset}
                                section={section}
                                onChangeSection={onChangeSection}
                                getPlayerTime={getPlayerTime}
                                onShowTime={onShowTime}
                                canCompare={allowDiff}
                                onRecordingChange={onRecordingChange}
                                onClose={onCloseVideo} />}
                        </Box>
                    </ThemeProvider>
                    <Box
                        ref={setFooterElement}
                        style={{ width: playerWidth }}
                        sx={{
                            display: fullscreen ? "none" : "flex",
                            flexDirection: "row",
                            // Never squeezed to fit, which would leave a long map name spilling out of a box that measures
                            // too short. The player is sized from this height instead.
                            flexShrink: 0,
                            pt: smallScreen ? 0.5 : 0.75,
                            minHeight: FOOTER_HEIGHT
                        }}>
                        {replay &&
                        <>
                        {!smallScreen &&
                        <Box
                            sx={{
                                display: "flex",
                                mr: 1.25
                            }}>
                            <Link
                                underline="none"
                                component={RouterLink}
                                to={mapLink}
                                sx={{
                                    display: "flex",
                                    alignItems: "center"
                                }}>
                                <Box
                                    sx={{
                                        width: thumbSize,
                                        height: thumbSize,
                                        overflow: "hidden",
                                        borderRadius: "4px",

                                        ":hover": {
                                            ".mapThumb": {
                                                transform: "scale(1.08)"
                                            }
                                        }
                                    }}>
                                    <MapThumb size={thumbSize} map={mapInfo} className="mapThumb" useLargeThumb sx={{ borderRadius: "4px", transition: "transform .2s ease" }} />
                                </Box>
                            </Link>
                        </Box>}
                        <Box
                            sx={{
                                display: "flex",
                                flexDirection: "column",
                                flexGrow: 1,
                                overflow: "hidden",
                                justifyContent: "space-evenly",

                                "p": {
                                    overflowWrap: "break-word",
                                    wordBreak: "break-word",
                                    whiteSpace: "normal",
                                    textWrap: "wrap"
                                }
                            }}>
                            <Box
                                sx={{
                                    display: "inline-flex",
                                    alignItems: "center"
                                }}>
                                {smallScreen &&
                                <Link
                                    underline="none"
                                    component={RouterLink}
                                    to={mapLink}
                                    sx={{
                                        mr: 1.25
                                    }}
                                >
                                    <Box
                                        sx={{
                                            width: 48,
                                            height: 48,
                                            overflow: "hidden",
                                            borderRadius: "4px",

                                            ":hover": {
                                                "img": {
                                                    transform: "scale(1.08)"
                                                }
                                            }
                                        }}>
                                        <MapThumb size={48} map={mapInfo} useLargeThumb sx={{ borderRadius: "4px", transition: "transform .2s ease" }} />
                                    </Box>
                                </Link>}
                                <Typography
                                    variant="h5"
                                    sx={{
                                        minWidth: 0,
                                        lineHeight: 1.4,
                                        overflowWrap: "break-word"
                                    }}>
                                    <Link
                                        underline="hover"
                                        component={RouterLink}
                                        color="textPrimary"
                                        to={mapLink}>
                                        {getMapTitle(replay)}
                                    </Link>
                                    <ColorChip color={tierColor} label={formatTier(mapInfo?.tier, true)} sx={{ ml: 0.75, verticalAlign: "middle", position: "relative", top: "-2px" }} />
                                </Typography>
                                {(replay.hasBot) &&
                                <ReplayReactions
                                    timeId={replay.id}
                                    loginUser={loginUser}
                                    sx={{
                                        // Uses the space beside the map name, wrapping once it reaches half the width
                                        ml: "auto",
                                        pl: 1,
                                        flexShrink: 0,
                                        maxWidth: (smallScreen && replay?.map.length > 16) ? "40%" : "50%",
                                        justifyContent: "flex-end"
                                    }} />}
                            </Box>
                            <Box
                                sx={{
                                    display: "inline-flex",
                                    alignItems: "center",
                                    pb: 0.25,
                                    pt: smallScreen ? 0.75 : 0.25
                                }}>
                                <ColorChip color={gameColor} label={formatGame(replay.game)} />
                                <ColorChip color={styleColor} label={formatStyle(replay.style)} sx={{ ml: 0.5 }} />
                            </Box>
                            <Box
                                sx={{
                                    py: 0.5,
                                    display: "inline-flex",
                                    alignItems: "center"
                                }}>
                                <UserLink
                                    userId={replay.userId}
                                    username={replay.username}
                                    userRoles={replay.userRoles}
                                    userCountry={replay.userCountry}
                                    userThumb={replay.userThumb}
                                    game={replay.game}
                                    strafesStyle={replay.style}
                                    showAt
                                    underline="hover"
                                    variant="body1"
                                    sx={{ minWidth: 0 }}
                                />
                            </Box>
                            <Box
                                sx={{
                                    display: "flex",
                                    alignItems: "center"
                                }}>
                                <Typography
                                    variant="body1"
                                    sx={{
                                        display: "inline-block",
                                        fontFamily: '"Geist Mono", monospace'
                                    }}>
                                    {formatPlacement(replay.placement)}
                                </Typography>
                                <Typography
                                    variant="body1"
                                    sx={{
                                        display: "inline-block",
                                        ml: 0.75,
                                        mr: 0.75
                                    }}>
                                    -
                                </Typography>
                                <Typography
                                    variant="body1"
                                    sx={{
                                        display: "inline-block",
                                        mr: 0.75
                                    }}>
                                    {formatTime(replay.time)}
                                </Typography>
                                <DiffDisplay ms={replay.time} diff={replay.wrDiff} />
                            </Box>
                            <Box
                                sx={{
                                    display: "inline-flex",
                                    flexDirection: "row",
                                    alignItems: "center",
                                    justifyContent: "space-between"
                                }}>
                                <Typography
                                    variant="body2"
                                    sx={{
                                        fontWeight: "bold",
                                        display: "inline-block"
                                    }}>
                                    {replay.views === 1 ? "1 view" : `${replay.views} views`}
                                </Typography>
                                <Box sx={{
                                    display: "inline-block"
                                }}>
                                    <DateDisplay date={replay.date} useDateTime={!smallScreen} color={theme.palette.text.secondary} variant="body2" />
                                </Box>
                            </Box>
                        </Box>
                        </>}
                    </Box>
                </Box>}
            </Box>
            {(replay?.hasBot && playerArea) &&
            <ReplayComments
                // Starts fresh (open threads, reply boxes) on another replay
                key={replay.id}
                replay={replay}
                loginUser={loginUser}
                playbackTime={playbackTime}
                duration={duration}
                onSeek={onCommentSeek}
                // Hidden rather than removed while
                // fullscreen, so it keeps listening for new comments (for the player's pop-ups) and keeps open threads.
                sx={{ width: playerWidth, maxWidth: "100%", mt: 3, mb: 2, display: fullscreen ? "none" : "flex" }}
            />}
        </Box>
    );
}

export default Replays;
