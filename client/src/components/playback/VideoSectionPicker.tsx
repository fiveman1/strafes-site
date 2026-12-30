import Box from "@mui/material/Box";
import Slider from "@mui/material/Slider";
import React, { useCallback, useState } from "react";
import { formatTime } from "shared";
import { clamp } from "../../common/utils";
import { VideoSection } from "./videoRecorder";

/** The shortest section, in seconds */
export const MIN_SECTION_SECONDS = 1;
/** Seconds between the slider's steps. Arrow keys move one step, or SLIDER_SHIFT_STEP with shift. */
const SLIDER_STEP = 0.1;
const SLIDER_SHIFT_STEP = 1;

/** Seconds from a time like 83.4, 1:23.4 or 1:02:03, or undefined if it isn't one. */
function parseTime(text: string) {
    const match = /^(-?)(?:(?:(\d+):)?(\d+):)?(\d+(?:\.\d*)?)$/.exec(text.trim());
    if (!match) return undefined;
    const [, sign, hours = "0", minutes = "0", seconds] = match;
    const time = Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
    return sign ? -time : time;
}

interface TimeFieldProps {
    label: string
    seconds: number
    onChange: (seconds: number) => void
}

/** Shows a time, which can be typed over. Text that isn't a time goes back to the last one. */
function TimeField(props: TimeFieldProps) {
    const { label, seconds, onChange } = props;
    // what's being typed
    const [ draft, setDraft ] = useState<string>();
    const text = formatTime(Math.round(seconds * 1000));
    const onBlur = () => {
        const typed = draft !== undefined && draft !== text ? parseTime(draft) : undefined;
        setDraft(undefined);
        if (typed !== undefined) onChange(typed);
    };
    return (
        <Box
            component="input"
            type="text"
            aria-label={label}
            value={draft ?? text}
            onChange={(event: React.ChangeEvent<HTMLInputElement>) => setDraft(event.target.value)}
            onFocus={(event: React.FocusEvent<HTMLInputElement>) => event.target.select()}
            onBlur={onBlur}
            onKeyDown={(event: React.KeyboardEvent<HTMLInputElement>) => {
                if (event.key === "Enter") event.currentTarget.blur();
            }}
            sx={{
                width: "92px",
                flexShrink: 0,
                py: 0.5,
                px: 0.75,
                border: 0,
                borderRadius: "8px",
                bgcolor: "#ffffff1a",
                color: "white",
                fontFamily: '"Geist Mono", monospace',
                fontSize: "13px",
                textAlign: "center"
            }} />
    );
}

interface VideoSectionPickerProps {
    section: VideoSection
    /** Seconds of replay, from its start to its end */
    replaySeconds: number
    /** Seconds of replay before the run's timer starts, which times are shown from */
    runStart: number
    /** `edge` is the end that moved, in seconds since the replay's start */
    onChange: (section: VideoSection, edge: number) => void
    /** Called when a change is finished, e.g. the slider was let go */
    onChangeEnd: () => void
}

/** Picks where a section of the replay starts and ends, by dragging or typing. */
function VideoSectionPicker(props: VideoSectionPickerProps) {
    const { section, replaySeconds, runStart, onChange, onChangeEnd } = props;
    const { start, end } = section;

    // typing a time past the other end moves that one too
    const setStart = useCallback((time: number) => {
        const start = clamp(time, 0, replaySeconds - MIN_SECTION_SECONDS);
        onChange({ start, end: Math.max(end, start + MIN_SECTION_SECONDS) }, start);
    }, [end, replaySeconds, onChange]);
    const setEnd = useCallback((time: number) => {
        const end = clamp(time, MIN_SECTION_SECONDS, replaySeconds);
        onChange({ start: Math.min(start, end - MIN_SECTION_SECONDS), end }, end);
    }, [start, replaySeconds, onChange]);

    const onSlide = (_: Event, value: number | number[], thumb: number) => {
        if (!Array.isArray(value)) return;
        if (thumb === 0) {
            setStart(Math.min(value[0], end - MIN_SECTION_SECONDS));
        }
        else {
            // the replay's end is rarely on a step
            const time = replaySeconds - value[1] <= SLIDER_STEP / 2 ? replaySeconds : value[1];
            setEnd(Math.max(time, start + MIN_SECTION_SECONDS));
        }
    };

    return (
        <Box sx={{ display: "flex", alignItems: "center", columnGap: 2 }}>
            <TimeField
                label="Section start"
                seconds={start - runStart}
                onChange={seconds => {
                    setStart(seconds + runStart);
                    onChangeEnd();
                }} />
            <Slider
                size="small"
                getAriaLabel={index => index === 0 ? "Section start" : "Section end"}
                getAriaValueText={value => formatTime(Math.round((value - runStart) * 1000))}
                min={0}
                max={replaySeconds}
                step={SLIDER_STEP}
                shiftStep={SLIDER_SHIFT_STEP}
                disableSwap
                value={[start, end]}
                onChange={onSlide}
                onChangeCommitted={onChangeEnd}
                onKeyDown={(event: React.KeyboardEvent) => {
                    // the player's shortcuts seek with these
                    if (event.key.startsWith("Arrow")) event.stopPropagation();
                }} />
            <TimeField
                label="Section end"
                seconds={end - runStart}
                onChange={seconds => {
                    setEnd(seconds + runStart);
                    onChangeEnd();
                }} />
        </Box>
    );
}

export default VideoSectionPicker;
