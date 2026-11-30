import { StreamableBot, StreamableSession, ThirdPersonCamera } from "../../wasm/strafesnet_roblox_bot_player_wasm_module";
import { isTyping } from "../../common/utils";

/** Radians turned per pixel of mouse movement */
const TURN_PER_PIXEL = 0.003;
/** Units behind the runner's eyes before the scroll wheel */
const DEFAULT_DISTANCE = 12;
const MIN_DISTANCE = 4;
const MAX_DISTANCE = 100;
/** Distance change per scroll wheel notch */
const SCROLL_STEP = 1.15;

/** What the controls help shows while the third person camera is on */
export interface ThirdPersonState {
    /** Units behind the runner's eyes */
    distance: number
    /** Whether it looks the way the replay camera looks, instead of where the mouse turned it */
    following: boolean
}

/**
 * Follows the runner from behind, looking the way the replay camera looks, with the runner's avatar in view. V turns it
 * on and off, the mouse turns it around the runner, B follows the replay camera's direction again and the scroll wheel
 * sets the distance.
 */
export class ThirdPersonController {
    private camera: ThirdPersonCamera | undefined;
    private distance = DEFAULT_DISTANCE;

    constructor(
        /** The element the mouse is locked to */
        private readonly player: () => HTMLElement | null,
        private readonly replay: () => { bot: StreamableBot, session: StreamableSession } | undefined,
        /** Called with the state while on, or undefined when turned off */
        private readonly onChange: (state: ThirdPersonState | undefined) => void,
    ) {}

    /** Starts listening for input; returns a function that stops listening and turns the camera off. */
    attach(): () => void {
        const onKeyDown = (event: KeyboardEvent) => {
            if (isTyping(event.target) || event.ctrlKey || event.altKey || event.metaKey) return;
            if (event.code === "KeyV") {
                if (!event.repeat) this.toggle();
                event.preventDefault();
            }
            else if (event.code === "KeyB" && this.camera) {
                this.camera.follow();
                this.report();
                event.preventDefault();
            }
        };
        const onMouseMove = (event: MouseEvent) => {
            const replay = this.replay();
            if (!this.camera || !replay || document.pointerLockElement !== this.player()) return;
            const wasFollowing = this.camera.is_following();
            this.camera.turn(replay.bot, replay.session, event.movementX * TURN_PER_PIXEL, -event.movementY * TURN_PER_PIXEL);
            if (wasFollowing) this.report();
        };
        const onWheel = (event: WheelEvent) => {
            // only while the mouse is locked, so the settings menu and the rest of the page scroll as usual otherwise
            if (!this.camera || document.pointerLockElement !== this.player()) return;
            event.preventDefault();
            if (event.deltaY === 0) return;
            const factor = event.deltaY < 0 ? 1 / SCROLL_STEP : SCROLL_STEP;
            this.distance = Math.min(Math.max(this.distance * factor, MIN_DISTANCE), MAX_DISTANCE);
            this.camera.set_distance(this.distance);
            this.report();
        };
        document.addEventListener("keydown", onKeyDown);
        document.addEventListener("mousemove", onMouseMove);
        document.addEventListener("wheel", onWheel, { passive: false });
        return () => {
            document.removeEventListener("keydown", onKeyDown);
            document.removeEventListener("mousemove", onMouseMove);
            document.removeEventListener("wheel", onWheel);
            this.stop();
        };
    }

    /** The camera to draw from, or undefined to use the replay camera. */
    get active(): ThirdPersonCamera | undefined {
        return this.camera;
    }

    toggle() {
        if (this.camera) {
            this.stop();
            return;
        }
        this.camera = new ThirdPersonCamera(this.distance);
        this.report();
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
        if (!keepMouse && document.pointerLockElement && document.pointerLockElement === this.player()) {
            document.exitPointerLock();
        }
        this.onChange(undefined);
    }

    private report() {
        if (this.camera) this.onChange({ distance: this.distance, following: this.camera.is_following() });
    }
}
