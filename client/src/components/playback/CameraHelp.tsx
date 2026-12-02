import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import Keycap from "./Keycap";
import { ThirdPersonState } from "./thirdPerson";

/** A mouse, with the scroll wheel lit when `wheel` is set */
function MouseIcon({ wheel }: { wheel?: boolean }) {
    return (
        <svg className="cameraMouse" viewBox="0 0 16 24" aria-hidden="true">
            <rect x="1.5" y="1.5" width="13" height="21" rx="6.5" fill="rgba(255, 255, 255, 0.12)" stroke="currentColor" strokeWidth="1.5" />
            <line x1="1.5" y1="10" x2="14.5" y2="10" stroke="currentColor" strokeWidth="1.5" />
            <line x1="8" y1="1.5" x2="8" y2="10" stroke="currentColor" strokeWidth="1.5" />
            <rect x="6.5" y="4" width="3" height="4.5" rx="1.5" fill={wheel ? "#ffd54f" : "currentColor"} stroke="none" />
        </svg>
    );
}

/** A camera's name centered at the top of the player, with why the runner is drawn as a stand-in under it */
function CameraLabel({ label, avatarStatus }: { label: string, avatarStatus?: string }) {
    return (
        <Typography
            variant="caption"
            sx={{
                position: "absolute",
                top: 8,
                left: "50%",
                transform: "translateX(-50%)",
                width: "max-content",
                maxWidth: "90%",
                textAlign: "center",
                px: 1,
                borderRadius: 1,
                bgcolor: "#00000080",
                color: "white",
                whiteSpace: "nowrap",
                pointerEvents: "none",
                userSelect: "none"
            }}>
            {label}
            {avatarStatus &&
            <Box component="span" sx={{ display: "block", whiteSpace: "normal", opacity: 0.8 }}>{avatarStatus}</Box>}
        </Typography>
    );
}

/** A camera's controls in the bottom left corner: keys, then what they do, one row each */
function ControlsPanel({ hudScale, children }: { hudScale: string, children: React.ReactNode }) {
    return (
        <Box
            style={{ transform: `scale(${hudScale})` }}
            sx={{
                position: "absolute",
                left: 8,
                bottom: 8,
                transformOrigin: "0 100%",
                display: "grid",
                gridTemplateColumns: "auto auto",
                alignItems: "center",
                columnGap: 1.25,
                rowGap: 0.75,
                px: 1.25,
                py: 1,
                borderRadius: "6px",
                bgcolor: "#00000080",
                color: "white",
                pointerEvents: "none",
                userSelect: "none",

                ".cameraKeys": {
                    display: "flex",
                    alignItems: "center",
                    gap: 0.5
                },
                ".cameraMouse": {
                    width: "16px",
                    height: "24px"
                },
                ".cameraAction": {
                    fontSize: "13px",
                    whiteSpace: "nowrap"
                }
            }}>
            {children}
        </Box>
    );
}

interface FreeCameraHelpProps {
    /** The base speed, in units per second */
    speed: number
    /** Scale of the other HUD elements, so this one matches */
    hudScale: string
    /** Why the runner is drawn as a stand-in, while it is */
    avatarStatus?: string
}

/** The free camera's label and controls, drawn over the player while it's on */
export function FreeCameraHelp({ speed, hudScale, avatarStatus }: FreeCameraHelpProps) {
    return (
        <>
            <CameraLabel label="Free camera" avatarStatus={avatarStatus} />
            <ControlsPanel hudScale={hudScale}>
                <Box className="cameraKeys"><Keycap>W</Keycap><Keycap>A</Keycap><Keycap>S</Keycap><Keycap>D</Keycap></Box>
                <span className="cameraAction">Move</span>
                <Box className="cameraKeys"><Keycap>E</Keycap><Keycap>Q</Keycap></Box>
                <span className="cameraAction">Up / down</span>
                <Box className="cameraKeys"><MouseIcon /></Box>
                <span className="cameraAction">Look</span>
                <Box className="cameraKeys"><MouseIcon wheel /></Box>
                <span className="cameraAction">Speed: {Math.round(speed)}</span>
                <Box className="cameraKeys"><Keycap>Shift</Keycap></Box>
                <span className="cameraAction">Faster</span>
                <Box className="cameraKeys"><Keycap>C</Keycap></Box>
                <span className="cameraAction">Slower</span>
                <Box className="cameraKeys"><Keycap>P</Keycap></Box>
                <span className="cameraAction">Screenshot</span>
                <Box className="cameraKeys"><Keycap>G</Keycap></Box>
                <span className="cameraAction">Hide controls</span>
                <Box className="cameraKeys"><Keycap>X</Keycap></Box>
                <span className="cameraAction">Exit free camera</span>
            </ControlsPanel>
        </>
    );
}

interface ThirdPersonHelpProps {
    state: ThirdPersonState
    /** Scale of the other HUD elements, so this one matches */
    hudScale: string
    /** Why the runner is drawn as a stand-in, while it is */
    avatarStatus?: string
}

/** The third person camera's label and controls, drawn over the player while it's on */
export function ThirdPersonHelp({ state, hudScale, avatarStatus }: ThirdPersonHelpProps) {
    return (
        <>
            <CameraLabel label="Third person" avatarStatus={avatarStatus} />
            <ControlsPanel hudScale={hudScale}>
                <Box className="cameraKeys"><MouseIcon /></Box>
                <span className="cameraAction">Turn around the runner</span>
                {!state.following && <>
                <Box className="cameraKeys"><Keycap>B</Keycap></Box>
                <span className="cameraAction">Look where the runner looks</span>
                </>}
                <Box className="cameraKeys"><MouseIcon wheel /></Box>
                <span className="cameraAction">Distance: {Math.round(state.distance)}</span>
                <Box className="cameraKeys"><Keycap>G</Keycap></Box>
                <span className="cameraAction">Hide controls</span>
                <Box className="cameraKeys"><Keycap>V</Keycap></Box>
                <span className="cameraAction">Exit third person</span>
            </ControlsPanel>
        </>
    );
}
