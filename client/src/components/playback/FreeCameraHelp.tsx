import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import Keycap from "./Keycap";

/** A mouse, with the scroll wheel lit when `wheel` is set */
function MouseIcon({ wheel }: { wheel?: boolean }) {
    return (
        <svg className="freeCameraMouse" viewBox="0 0 16 24" aria-hidden="true">
            <rect x="1.5" y="1.5" width="13" height="21" rx="6.5" fill="rgba(255, 255, 255, 0.12)" stroke="currentColor" strokeWidth="1.5" />
            <line x1="1.5" y1="10" x2="14.5" y2="10" stroke="currentColor" strokeWidth="1.5" />
            <line x1="8" y1="1.5" x2="8" y2="10" stroke="currentColor" strokeWidth="1.5" />
            <rect x="6.5" y="4" width="3" height="4.5" rx="1.5" fill={wheel ? "#ffd54f" : "currentColor"} stroke="none" />
        </svg>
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
function FreeCameraHelp({ speed, hudScale, avatarStatus }: FreeCameraHelpProps) {
    return (
        <>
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
                Free camera
                {avatarStatus &&
                <Box component="span" sx={{ display: "block", whiteSpace: "normal", opacity: 0.8 }}>{avatarStatus}</Box>}
            </Typography>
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

                    ".freeCameraKeys": {
                        display: "flex",
                        alignItems: "center",
                        gap: 0.5
                    },
                    ".freeCameraMouse": {
                        width: "16px",
                        height: "24px"
                    },
                    ".freeCameraAction": {
                        fontSize: "13px",
                        whiteSpace: "nowrap"
                    }
                }}>
                <Box className="freeCameraKeys"><Keycap>W</Keycap><Keycap>A</Keycap><Keycap>S</Keycap><Keycap>D</Keycap></Box>
                <span className="freeCameraAction">Move</span>
                <Box className="freeCameraKeys"><Keycap>E</Keycap><Keycap>Q</Keycap></Box>
                <span className="freeCameraAction">Up / down</span>
                <Box className="freeCameraKeys"><MouseIcon /></Box>
                <span className="freeCameraAction">Look</span>
                <Box className="freeCameraKeys"><MouseIcon wheel /></Box>
                <span className="freeCameraAction">Speed: {Math.round(speed)}</span>
                <Box className="freeCameraKeys"><Keycap>Shift</Keycap></Box>
                <span className="freeCameraAction">Faster</span>
                <Box className="freeCameraKeys"><Keycap>C</Keycap></Box>
                <span className="freeCameraAction">Slower</span>
                <Box className="freeCameraKeys"><Keycap>G</Keycap></Box>
                <span className="freeCameraAction">Hide controls</span>
                <Box className="freeCameraKeys"><Keycap>X</Keycap></Box>
                <span className="freeCameraAction">Exit free camera</span>
            </Box>
        </>
    );
}

export default FreeCameraHelp;
