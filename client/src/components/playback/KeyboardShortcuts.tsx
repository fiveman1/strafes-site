import Box from "@mui/material/Box";
import IconButton from "@mui/material/IconButton";
import Typography from "@mui/material/Typography";
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import KeyboardArrowLeftIcon from '@mui/icons-material/KeyboardArrowLeft';
import KeyboardArrowRightIcon from '@mui/icons-material/KeyboardArrowRight';
import Keycap from "./Keycap";

interface KeyboardShortcutsProps {
    /** Goes back to the rest of the settings menu */
    onBack: () => void
}

/** The player's keyboard shortcuts, as a page of the settings menu */
function KeyboardShortcuts({ onBack }: KeyboardShortcutsProps) {
    return (
        <>
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
                <IconButton size="small" aria-label="Back" onClick={onBack}>
                    <ArrowBackIcon fontSize="small" />
                </IconButton>
                <Typography variant="subtitle2">
                    Keyboard shortcuts
                </Typography>
            </Box>
            <Box
                sx={{
                    mt: 1,
                    display: "grid",
                    gridTemplateColumns: "auto 1fr",
                    alignItems: "center",
                    columnGap: 1.25,
                    rowGap: 0.75,

                    ".shortcutKeys": {
                        display: "flex",
                        alignItems: "center",
                        gap: 0.5
                    },
                    ".shortcutAction": {
                        fontSize: "13px"
                    }
                }}>
                <Box className="shortcutKeys"><Keycap>Space</Keycap></Box>
                <span className="shortcutAction">Play / pause</span>
                <Box className="shortcutKeys">
                    <Keycap><KeyboardArrowLeftIcon /></Keycap>
                    <Keycap><KeyboardArrowRightIcon /></Keycap>
                </Box>
                <span className="shortcutAction">Back / forward 3 seconds</span>
                <Box className="shortcutKeys"><Keycap>,</Keycap><Keycap>.</Keycap></Box>
                <span className="shortcutAction">Step back / forward</span>
                <Box className="shortcutKeys"><Keycap>R</Keycap></Box>
                <span className="shortcutAction">Return to the start</span>
                <Box className="shortcutKeys"><Keycap>F</Keycap></Box>
                <span className="shortcutAction">Fullscreen</span>
                <Box className="shortcutKeys"><Keycap>P</Keycap></Box>
                <span className="shortcutAction">Screenshot</span>
                <Box className="shortcutKeys"><Keycap>X</Keycap></Box>
                <span className="shortcutAction">Free camera</span>
                <Box className="shortcutKeys"><Keycap>V</Keycap></Box>
                <span className="shortcutAction">Third person camera</span>
                <Box className="shortcutKeys"><Keycap>?</Keycap></Box>
                <span className="shortcutAction">This list</span>
            </Box>
        </>
    );
}

export default KeyboardShortcuts;
