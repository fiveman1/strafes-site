import { YouTubeVideo } from "shared";
import { tryGetRequest } from "./requests.js";
import { UpstreamFailure } from "./upstream.js";

const CHANNEL_ID = "UCuvR27AOWW2tqQeFRFXeMYw";
const FEED_URL = `https://www.youtube.com/feeds/videos.xml?channel_id=${CHANNEL_ID}`;

function unescapeXml(text: string) {
    return text
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, "\"")
        .replace(/&#39;|&apos;/g, "'")
        .replace(/&amp;/g, "&");
}

/** The channel's newest upload from its public feed, which lists uploads newest first. null if it has none. */
export async function getLatestVideo(): Promise<YouTubeVideo | null | UpstreamFailure> {
    const res = await tryGetRequest("YouTube", FEED_URL);
    if (res === null || res instanceof UpstreamFailure) {
        return res;
    }
    const entry = /<entry>([\s\S]*?)<\/entry>/.exec(String(res.data))?.[1];
    const id = entry && /<yt:videoId>([\w-]{11})<\/yt:videoId>/.exec(entry)?.[1];
    if (!entry || !id) {
        return null;
    }
    const title = /<title>([\s\S]*?)<\/title>/.exec(entry)?.[1];
    return { id: id, title: title ? unescapeXml(title) : "" };
}
