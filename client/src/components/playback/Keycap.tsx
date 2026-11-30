import Box from "@mui/material/Box";
import React from "react";

/** A keyboard key drawn as a keycap, for the player's shortcut lists */
function Keycap({ children }: { children: React.ReactNode }) {
    return (
        <Box
            component="kbd"
            sx={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                boxSizing: "border-box",
                minWidth: "22px",
                height: "22px",
                px: 0.5,
                border: "1px solid rgba(255, 255, 255, 0.7)",
                borderBottomWidth: "3px",
                borderRadius: "4px",
                bgcolor: "rgba(255, 255, 255, 0.12)",
                color: "white",
                fontFamily: "inherit",
                fontSize: "11px",
                fontWeight: "bold",
                lineHeight: 1,
                ".MuiSvgIcon-root": {
                    fontSize: "14px"
                }
            }}>
            {children}
        </Box>
    );
}

export default Keycap;
