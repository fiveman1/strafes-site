import { FreeCamera, StreamableBot, StreamableSession } from "../../wasm/strafesnet_roblox_bot_player_wasm_module";
import { isTyping } from "../../common/utils";

/** Radians turned per pixel of mouse movement */
const TURN_PER_PIXEL = 0.003;
/** Units per second before Shift, C or the scroll wheel */
const DEFAULT_SPEED = 50;
const MIN_SPEED = 2;
const MAX_SPEED = 2000;
/** Speed change per scroll wheel notch */
const SCROLL_STEP = 1.25;
const FAST_FACTOR = 4;
const SLOW_FACTOR = 0.25;

/** One direction per key, as (right, up, forward) */
const MOVE_KEYS: Record<string, [number, number, number]> = {
    KeyW: [0, 0, 1],
    KeyS: [0, 0, -1],
    KeyD: [1, 0, 0],
    KeyA: [-1, 0, 0],
    KeyE: [0, 1, 0],
    KeyQ: [0, -1, 0],
};

/**
 * Flies a camera around the map with the keyboard and mouse while the replay keeps playing. X turns it on and off.
 * WASD moves, E/Q go up and down, Shift is faster, C is slower and the scroll wheel sets the speed. G (in PlaybackOverlay)
 * hides the controls help.
 */
export class FreeCameraController {
    private camera: FreeCamera | undefined;
    /** The replay the camera was started in, since its position only means something on that map */
    private session: StreamableSession | undefined;
    private held = new Set<string>();
    private speed = DEFAULT_SPEED;
    private lastFrame: number | undefined;

    constructor(
        /** The element the mouse is locked to */
        private readonly player: () => HTMLElement | null,
        private readonly replay: () => { bot: StreamableBot, session: StreamableSession } | undefined,
        /** Called with the base speed while on, or undefined when turned off */
        private readonly onChange: (speed: number | undefined) => void,
    ) {}

    /** Starts listening for input; returns a function that stops listening and turns the camera off. */
    attach(): () => void {
        const onKeyDown = (event: KeyboardEvent) => {
            if (isTyping(event.target) || event.ctrlKey || event.altKey || event.metaKey) return;
            if (event.code === "KeyX") {
                if (!event.repeat) this.toggle();
                event.preventDefault();
                return;
            }
            if (this.camera) {
                this.held.add(event.code);
                if (event.code in MOVE_KEYS || event.code === "KeyC") event.preventDefault();
            }
        };
        const onKeyUp = (event: KeyboardEvent) => {
            this.held.delete(event.code);
        };
        // keys let go while the page wasn't focused never send keyup
        const onBlur = () => this.held.clear();
        const onMouseMove = (event: MouseEvent) => {
            if (this.camera && document.pointerLockElement === this.player()) {
                this.camera.turn(event.movementX * TURN_PER_PIXEL, -event.movementY * TURN_PER_PIXEL);
            }
        };
        const onWheel = (event: WheelEvent) => {
            // only while the mouse is locked, so the settings menu and the rest of the page scroll as usual otherwise
            if (!this.camera || document.pointerLockElement !== this.player()) return;
            event.preventDefault();
            if (event.deltaY === 0) return;
            const factor = event.deltaY < 0 ? SCROLL_STEP : 1 / SCROLL_STEP;
            this.speed = Math.min(Math.max(this.speed * factor, MIN_SPEED), MAX_SPEED);
            this.onChange(this.speed);
        };
        document.addEventListener("keydown", onKeyDown);
        document.addEventListener("keyup", onKeyUp);
        window.addEventListener("blur", onBlur);
        document.addEventListener("mousemove", onMouseMove);
        document.addEventListener("wheel", onWheel, { passive: false });
        return () => {
            document.removeEventListener("keydown", onKeyDown);
            document.removeEventListener("keyup", onKeyUp);
            window.removeEventListener("blur", onBlur);
            document.removeEventListener("mousemove", onMouseMove);
            document.removeEventListener("wheel", onWheel);
            this.stop();
        };
    }

    get active() {
        return this.camera !== undefined;
    }

    toggle() {
        if (this.camera) {
            this.stop();
            return;
        }
        const replay = this.replay();
        if (!replay) return;
        this.camera = new FreeCamera(replay.bot, replay.session);
        this.session = replay.session;
        this.lastFrame = undefined;
        this.onChange(this.speed);
        this.lockMouse();
    }

    /** Locks the mouse to the player again after Esc let it go. */
    lockMouse() {
        const player = this.player();
        if (this.camera && player && document.pointerLockElement !== player) {
            // rejects when the browser wants a click first, which lockMouse on click handles
            player.requestPointerLock()?.catch?.(() => {});
        }
    }

    /** Turns the camera off; keepMouse leaves the mouse locked for the other camera. */
    stop(keepMouse = false) {
        if (!this.camera) return;
        this.camera.free();
        this.camera = undefined;
        this.session = undefined;
        this.held.clear();
        if (!keepMouse && document.pointerLockElement && document.pointerLockElement === this.player()) {
            document.exitPointerLock();
        }
        this.onChange(undefined);
    }

    /** The camera to draw this replay from, or undefined to use the replay camera. */
    cameraFor(session: StreamableSession): FreeCamera | undefined {
        if (this.camera && this.session !== session) {
            // a different replay started; this camera was on the old one's map
            this.stop();
        }
        return this.camera;
    }

    /** Moves the camera by the keys held since the last frame. timeMs is the requestAnimationFrame time. */
    step(timeMs: number) {
        const last = this.lastFrame;
        this.lastFrame = timeMs;
        if (!this.camera || last === undefined) return;
        // a long gap (the tab in the background) shouldn't jump the camera far away
        const seconds = Math.min((timeMs - last) / 1000, 0.1);
        let right = 0, up = 0, forward = 0;
        for (const code of this.held) {
            const move = MOVE_KEYS[code];
            if (move) {
                right += move[0];
                up += move[1];
                forward += move[2];
            }
        }
        const length = Math.hypot(right, up, forward);
        if (length === 0) return;
        let speed = this.speed;
        if (this.held.has("ShiftLeft") || this.held.has("ShiftRight")) speed *= FAST_FACTOR;
        if (this.held.has("KeyC")) speed *= SLOW_FACTOR;
        const distance = speed * seconds / length;
        this.camera.fly(right * distance, up * distance, forward * distance);
    }
}
