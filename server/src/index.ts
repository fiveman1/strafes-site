import apicache from "apicache";
import express from "express";
import path from "path";
import { rateLimit } from "express-rate-limit";
import { fileURLToPath } from "url";
import cookieParser from "cookie-parser";
import { Game, Pagination, Rank, TimeSortBy, Style, Time, LeaderboardCount, LeaderboardSortBy, formatCourse, formatGame, formatStyle, MAIN_COURSE, UserSearchDataComplete, WRCount, MAX_TIER, Map as StrafesMap, formatTime, formatPlacement, formatStyleShort, allReplayReactions, MAX_REACTIONS_PER_USER } from "shared";
import { calcRank, IS_DEV_MODE } from "./util.js";
import { GlobalsClient, GlobalCountSQL } from "./globals.js";
import { tryGetCached } from "./requests.js";
import { sendUpstreamError, unlessFailed, UpstreamFailure } from "./upstream.js";
import { AuthClient } from "./auth.js";
import { getUserData, getUserId, setUserInfoForList, setUserThumbsForList } from "./users.js";
import { getBotDownloadURL, getMapDownloadURL, getPlacements, getRanks, getTimeById, getTimes, getUserRank } from "./strafes_api/api.js";
import { PagedTotalResponseTime, Time as ApiTime } from "./strafes_api/generated/strafes.js";
import { exit } from "process";
import vine, { errors } from "@vinejs/vine";
import * as validators from "./validators.js";
import escapeHTML from "escape-html";
import { canUserVoteOnMap, getAllMapsWithTiers, getUserTierForMap, loadTierVotingEligibility, setUserTierForMap } from "./tiers.js";
import { convertTimeToReplay, logViewForReplay } from "./replays.js";
import { getReactionsForReplay, setReactionForReplay } from "./reactions.js";
import { saveReplayRun } from "./replayRuns.js";
import { broadcastReactions, openReplayStream } from "./replayStream.js";
import { createCommentRouter } from "./comments/routes.js";
import { createInboxRouter } from "./inbox.js";
import { getCommentRole } from "./comments/roles.js";
import { RolesUnavailableError, startRoleRefresh } from "./roles.js";
import { readdir, readFile, stat } from "fs/promises";
import { IMMUTABLE_CACHE_CONTROL, precompressedMiddleware, rateLimiterMiddleware, staticCacheHeaders } from "./middleware.js";
import { isBot } from "isbot";
import memoize from "memoize";
import { LinksClient } from "./links/db.js";
import { createLinkPageRouter, createLinksApiRouter } from "./links/routes.js";
import { createLegacyRouter } from "./links/legacy.js";
import { apiErrorHandler } from "./links/middleware.js";
import { getAccessoryEffects } from "./avatarEffects.js";
import { getAvatarFiles } from "./avatars.js";
import { getLatestVideo } from "./youtube.js";
import { startUpstreamBudget, upstreamBudgetMiddleware } from "./upstreamBudget.js";

// Log instead of crashing the whole server when a stray promise rejects
process.on("unhandledRejection", (reason) => {
    console.error("Unhandled promise rejection:", reason);
});

const STRAFES_DB_USER = process.env.STRAFES_DB_USER;
const STRAFES_DB_PASSWORD = process.env.STRAFES_DB_PASSWORD;

if (!STRAFES_DB_USER || !STRAFES_DB_PASSWORD) {
    console.error("Missing strafes global database user/password");
    exit(1);
}

const globalsClient = new GlobalsClient(STRAFES_DB_USER, STRAFES_DB_PASSWORD);
startUpstreamBudget(globalsClient.pool);

const CLIENT_ID = process.env.ROBLOX_CLIENT_ID;
const CLIENT_SECRET = process.env.ROBLOX_CLIENT_SECRET;
const AUTH_DB_USER = process.env.AUTH_DB_USER;
const AUTH_DB_PASSWORD = process.env.AUTH_DB_PASSWORD;
const BASE_URL = process.env.BASE_URL ?? "http://localhost:8080";

if (!CLIENT_ID || !CLIENT_SECRET || !AUTH_DB_USER || !AUTH_DB_PASSWORD) {
    console.error("Missing client ID/secret or auth DB user/password");
    exit(1);
}

const authClient = await AuthClient.Create(CLIENT_ID, CLIENT_SECRET, AUTH_DB_USER, AUTH_DB_PASSWORD, BASE_URL);

// Discord <-> Roblox links (strafes_links). Uses the auth DB's user unless it has its own.
const linksClient = new LinksClient(process.env.LINKS_DB_USER ?? AUTH_DB_USER, process.env.LINKS_DB_PASSWORD ?? AUTH_DB_PASSWORD);

const app = express();

const TRUST_PROXY = process.env.TRUST_PROXY;
if (TRUST_PROXY) {
    app.set("trust proxy", +TRUST_PROXY);
}

const PORT = process.env.PORT ?? "8080";
// Only accept local connections by default (nginx / vite proxy); set HOST=0.0.0.0 to expose directly
const HOST = process.env.HOST ?? "127.0.0.1";
const GOOGLE_SITE_VERIFICATION = process.env.GOOGLE_SITE_VERIFICATION;

// Only successful responses are cached, so a failure (like StrafesNET being down) doesn't stick around for minutes
apicache.options({ statusCodes: { include: [200] } });
const cache = (IS_DEV_MODE ? apicache.options({ headers: { "cache-control": "no-cache" } }).middleware : apicache.middleware) as (duration?: string | number) => any;

const publicApiRateLimitSettings = rateLimit({ windowMs: 60 * 1000, limit: 20, validate: { xForwardedForHeader: !IS_DEV_MODE } });

const dirName = path.dirname(fileURLToPath(import.meta.url));
const buildDir = path.join(dirName, "../../client/build/");
const mapDir = path.join(dirName, "../maps/");
const openapiDir = path.join(dirName, "../openapi/");

const COOKIE_SECRET = process.env.COOKIE_SECRET;
app.use(cookieParser(COOKIE_SECRET));
app.use(upstreamBudgetMiddleware);

app.use(express.json());

app.get("/api/login", async (req, res) => {
    await authClient.redirectToAuthURL(req, res);
});

app.get("/api/logout", async (req, res) => {
    await authClient.logout(req, res);
});

app.get("/oauth/callback", async (req, res) => {
    await authClient.authorizeAndSetTokens(req, res);
});

app.get("/api/auth/user", async (req, res) => {
    const user = await authClient.requestAuthenticatedUserInfo(req, res, async (user) => ({
        // Without a role rather than failing the whole login check
        commentRole: await getCommentRole(globalsClient, user.userId).catch((err) => {
            console.error("Failed to load comment role:", err);
            return undefined;
        })
    }));
    if (user?.username) {
        globalsClient.updateUsername(user.userId, user.username);
    }
});

app.get("/api/auth/user/tiers", async (req, res) => {
    const user = await authClient.getAuthenticatedUser(req, res);
    if (!user) {
        res.status(401).json({ error: "You are not logged in" });
        return;
    }

    const tierInfo = await loadTierVotingEligibility(user.userId);
    if (tierInfo instanceof UpstreamFailure) {
        sendUpstreamError(res, tierInfo);
        return;
    }
    res.status(200).json(tierInfo);
});

const getTierVoteValidator = vine.create({
    mapId: vine.number().withoutDecimals().nonNegative()
});

app.get("/api/auth/tiers", async (req, res) => {
    const [error, result] = await getTierVoteValidator.tryValidate(req.query);
    if (error) {
        res.status(400).json({ error: error instanceof errors.E_VALIDATION_ERROR ? error.messages : "Invalid input" });
        return;
    }

    const user = await authClient.getAuthenticatedUser(req, res);
    if (!user) {
        res.status(401).json({ error: "You are not logged in" });
        return;
    }

    const mapTierInfo = await getUserTierForMap(globalsClient, user.userId, result.mapId);

    // null when the user hasn't voted on this map, since res.json(undefined) sends an empty body
    res.status(200).json(mapTierInfo ?? null);
});

const submitTierVoteValidator = vine.create({
    tier: vine.number().withoutDecimals().range([1, MAX_TIER]).optional(),
    mapId: vine.number().withoutDecimals().nonNegative()
});

app.post("/api/auth/tiers", rateLimiterMiddleware(2), async (req, res) => {
    const [error, result] = await submitTierVoteValidator.tryValidate(req.body);
    if (error) {
        res.status(400).json({ error: error instanceof errors.E_VALIDATION_ERROR ? error.messages : "Invalid input" });
        return;
    }

    const user = await authClient.getAuthenticatedUser(req, res);
    if (!user) {
        res.status(401).json({ error: "You are not logged in" });
        return;
    }

    const map = await globalsClient.getMap(result.mapId);
    if (!map) {
        res.status(400).json({ error: "Invalid map ID" });
        return;
    }

    // Removing a vote is always allowed
    if (result.tier !== undefined) {
        const canVote = await canUserVoteOnMap(globalsClient, user.userId, map.id);
        if (canVote instanceof UpstreamFailure) {
            sendUpstreamError(res, canVote);
            return;
        }
        if (!canVote) {
            res.status(403).json({ error: "You can't vote on this map's tier yet" });
            return;
        }
    }

    const tier = await setUserTierForMap(globalsClient, user.userId, map, result.tier);

    res.status(200).json({ result: tier });
});

app.post("/api/auth/settings", async (req, res) => {
    await authClient.updateSettings(req, res);
});

app.get("/api/username", rateLimiterMiddleware(1), cache("5 minutes"), async (req, res) => {
    const [error, result] = await validators.usernameValidator.tryValidate(req.query);
    if (error) {
        res.status(400).json({ error: error instanceof errors.E_VALIDATION_ERROR ? error.messages : "Invalid input" });
        return;
    }
    const username = result.username;

    const userId = await getUserId(username);
    if (userId instanceof UpstreamFailure) {
        sendUpstreamError(res, userId);
        return;
    }
    if (userId === null) {
        res.status(404).json({ error: "Not found" });
        return;
    }

    res.status(200).json({ id: userId });
});

const searchGUID = crypto.randomUUID();
app.get("/api/usersearch", rateLimiterMiddleware(1), cache("5 minutes"), async (req, res) => {
    const [error, result] = await validators.usernameValidator.tryValidate(req.query);
    if (error) {
        res.status(400).json({ error: error instanceof errors.E_VALIDATION_ERROR ? error.messages : "Invalid input" });
        return;
    }
    const username = result.username;

    const usernames: UserSearchDataComplete[] = [];
    const searchRes = await tryGetCached("Roblox", "https://apis.roproxy.com/search-api/omni-search", {
        verticalType: "user",
        searchQuery: username,
        sessionId: searchGUID
    });

    if (searchRes instanceof UpstreamFailure) {
        sendUpstreamError(res, searchRes);
        return;
    }
    if (!searchRes || searchRes.data.searchResults.length === 0) {
        res.status(404).json({ error: "Not found" });
        return;
    }

    for (const result of searchRes.data.searchResults[0].contents) {
        usernames.push({
            username: result.username,
            userId: result.contentId,
            previousUsernames: result.previousUsernames
        });
    }

    await setUserInfoForList(authClient, usernames);

    res.status(200).json({ usernames: usernames });
});

app.get("/api/user/:id", rateLimiterMiddleware(4), cache("5 minutes"), async (req, res) => {
    const [error, result] = await validators.idValidator.tryValidate(req.params);
    if (error) {
        res.status(400).json({ error: error instanceof errors.E_VALIDATION_ERROR ? error.messages : "Invalid input" });
        return;
    }

    const userId = result.id;

    const user = await getUserData(authClient, userId);
    if (user instanceof UpstreamFailure) {
        sendUpstreamError(res, user);
        return;
    }
    if (user === null) {
        res.status(404).json({ error: "Not found" });
        return;
    }

    res.status(200).json(user);
});

// the runner's avatar for the replay player's free camera, see getAvatarFiles
app.get("/api/avatar/:id", rateLimiterMiddleware(2), cache("1 hour"), async (req, res) => {
    const [error, result] = await validators.idValidator.tryValidate(req.params);
    if (error) {
        res.status(400).json({ error: error instanceof errors.E_VALIDATION_ERROR ? error.messages : "Invalid input" });
        return;
    }

    const files = await getAvatarFiles(result.id);
    if (files instanceof UpstreamFailure) {
        sendUpstreamError(res, files);
        return;
    }
    if (files === null) {
        res.status(404).json({ error: "Not found" });
        return;
    }
    if (files === "pending") {
        // not cached, so asking again later can find it
        res.status(202).json({ pending: true });
        return;
    }

    res.status(200).json(files);
});

// one accessory's effects, which the avatar from /api/avatar/:id listed, see getAccessoryEffects
app.get("/api/avatar-effects/:id", rateLimiterMiddleware(0.5), async (req, res) => {
    const [error, result] = await validators.idValidator.tryValidate(req.params);
    if (error) {
        res.status(400).json({ error: error instanceof errors.E_VALIDATION_ERROR ? error.messages : "Invalid input" });
        return;
    }

    const effects = await getAccessoryEffects(String(result.id));
    if (effects instanceof UpstreamFailure) {
        sendUpstreamError(res, effects);
        return;
    }
    if (effects === "unknown") {
        res.status(404).json({ error: "Not found" });
        return;
    }
    res.setHeader("Cache-Control", "public, max-age=86400");
    if (effects === null) {
        res.status(204).end();
        return;
    }
    res.status(200).type("application/octet-stream").send(effects);
});

const userRankValidator = vine.create({
    game: validators.game(),
    style: validators.style()
});

app.get("/api/user/rank/:id", rateLimiterMiddleware(4), cache("15 minutes"), async (req, res) => {
    const [paramsError, paramsResult] = await validators.idValidator.tryValidate(req.params);
    if (paramsError) {
        res.status(400).json({ error: paramsError instanceof errors.E_VALIDATION_ERROR ? paramsError.messages : "Invalid input" });
        return;
    }

    const [error, result] = await userRankValidator.tryValidate(req.query);
    if (error) {
        res.status(400).json({ error: error instanceof errors.E_VALIDATION_ERROR ? error.messages : "Invalid input" });
        return;
    }

    const userId = paramsResult.id;
    const game = result.game;
    const style = result.style;

    const data = await getUserRank(userId, game, style);

    if (data instanceof UpstreamFailure) {
        sendUpstreamError(res, data);
        return;
    }
    // Unranked
    if (!data) {
        res.status(404).json({ error: "Not found" });
        return;
    }

    const rank = calcRank(data.rank);

    const rankData: Rank = {
        id: data.id,
        style: style,
        game: game,
        rank: rank,
        skill: data.skill,
        userId: userId,
        username: data.user.username,
    };

    res.status(200).json(rankData);
});

const wrLeaderboardValidator = vine.create({
    game: validators.gameOrAll(),
    style: validators.styleOrAll(),
    start: vine.number().withoutDecimals().nonNegative(),
    end: vine.number().withoutDecimals().nonNegative(),
    sort: validators.leaderboardSort().optional()
});

app.get("/api/wrs/leaderboard", rateLimiterMiddleware(1), cache("5 minutes"), async (req, res) => {
    const [error, result] = await wrLeaderboardValidator.tryValidate(req.query);
    if (error) {
        res.status(400).json({ error: error instanceof errors.E_VALIDATION_ERROR ? error.messages : "Invalid input" });
        return;
    }

    const game = result.game;
    const style = result.style;
    const start = result.start;
    const end = result.end;
    const sort = result.sort ?? LeaderboardSortBy.MainDesc;

    if (start >= end) {
        res.status(400).json({ error: "Start must be lower than end" });
        return;
    }

    const pageRes = await globalsClient.getWRLeaderboardPage(start, end, game, style, sort);

    if (!pageRes) {
        res.status(404).json({ error: "Not found" });
        return;
    }

    const promises = [];
    for (const page of pageRes.data) {
        promises.push(convertToLeaderboardCount(page, game, style));
    }

    const data = await Promise.all(promises);
    await setUserInfoForList(authClient, data);

    res.status(200).json({
        total: pageRes.total,
        data: data
    });
});

async function convertToLeaderboardCount(page: GlobalCountSQL, game: Game, style: Style): Promise<LeaderboardCount> {
    const wrs = await globalsClient.getUserWRs(+page.userId, game, style) || [];

    let earliestTime: Time | undefined = undefined;
    let latestTime: Time | undefined = undefined;
    for (const wr of wrs) {
        const wrDate = new Date(wr.date);
        if (!earliestTime || wrDate < new Date(earliestTime.date)) {
            earliestTime = wr;
        }

        if (!latestTime || wrDate > new Date(latestTime.date)) {
            latestTime = wr;
        }
    }

    return {
        userId: +page.userId,
        username: page.username,
        count: +page.count,
        bonusCount: +page.bonusCount,
        earliestTime: earliestTime!,
        latestTime: latestTime!
    };
}

const ranksValidator = vine.create({
    game: validators.game(),
    style: validators.style(),
    start: vine.number().withoutDecimals().nonNegative(),
    end: vine.number().withoutDecimals().nonNegative(),
    sort: validators.rankSort()
});

app.get("/api/ranks", rateLimiterMiddleware(1), cache("15 minutes"), async (req, res) => {
    const [error, result] = await ranksValidator.tryValidate(req.query);
    if (error) {
        res.status(400).json({ error: error instanceof errors.E_VALIDATION_ERROR ? error.messages : "Invalid input" });
        return;
    }

    const game = result.game;
    const style = result.style;
    const start = result.start;
    const end = result.end;
    const sort = result.sort;

    if (start >= end) {
        res.status(400).json({ error: "Start must be lower than end" });
        return;
    }

    const page = Math.floor(start / 100) + 1;
    const ranksData = await getRanks(100, page, game, style, sort);

    if (ranksData instanceof UpstreamFailure) {
        sendUpstreamError(res, ranksData);
        return;
    }

    const pageStart = start % 100;
    const pageEnd = end % 100;
    const ranks = ranksData.data;
    const rankArr: Rank[] = [];

    for (let i = pageStart; (i < ranks.length) && (i <= pageEnd); ++i) {
        const data = ranks[i];
        const rank = calcRank(data.rank);
        rankArr.push({
            id: data.id,
            style: style,
            game: game,
            rank: rank,
            skill: data.skill,
            userId: data.user.id,
            username: data.user.username,
            placement: ((page - 1) * 100) + i + 1
        });
    }

    await setUserInfoForList(authClient, rankArr);

    const promises = [];
    for (const rank of rankArr) {
        promises.push(globalsClient.getUserWRs(rank.userId, game, style));
    }

    const resolved = await Promise.all(promises);

    for (let i = 0; i < resolved.length; ++i) {
        const wrs = resolved[i];
        const counts = getUserWRCounts(wrs);
        rankArr[i].mainWrs = counts.mainWrs;
        rankArr[i].bonusWrs = counts.bonusWrs;
    }

    res.status(200).json(rankArr);
});

const timesValidator = vine.create({
    mapId: vine.number().withoutDecimals().nonNegative().optional(),
    userId: vine.number().withoutDecimals().nonNegative().optional(),
    game: validators.gameOrAll(),
    filterGames: validators.gameList().optional(),
    style: validators.styleOrAll(),
    course: vine.number().withoutDecimals(),
    onlyWR: vine.boolean().optional(),
    start: vine.number().withoutDecimals().nonNegative(),
    end: vine.number().withoutDecimals().nonNegative(),
    sort: validators.timesSort()
});

app.get("/api/times", rateLimiterMiddleware(1), cache("5 minutes"), async (req, res) => {
    const [error, result] = await timesValidator.tryValidate(req.query);
    if (error) {
        res.status(400).json({ error: error instanceof errors.E_VALIDATION_ERROR ? error.messages : "Invalid input" });
        return;
    }

    const userId = result.userId;
    const mapId = result.mapId;
    const game = result.game;
    const filterGames = result.filterGames;
    const style = result.style;
    const course = result.course;
    const onlyWR = !!result.onlyWR;
    const start = result.start;
    const end = result.end;
    const sort = result.sort;

    if (start >= end) {
        res.status(400).json({ error: "Start must be lower than end" });
        return;
    }

    if (filterGames) {
        if (!onlyWR) {
            res.status(400).json({ error: "filterGames is only allowed when onlyWR is true" });
            return;
        }

        if (game !== Game.all) {
            res.status(400).json({ error: "filterGames is only allowed when game is All" });
            return;
        }
    }

    const timeData = await getTimesPaged(start, end, sort, course, onlyWR, game, style, { userId: userId, mapId: mapId }, filterGames);

    if (timeData instanceof UpstreamFailure) {
        sendUpstreamError(res, timeData);
        return;
    }

    const times = timeData.data;
    if (!onlyWR) {
        if (userId === undefined && mapId !== undefined && (sort === TimeSortBy.TimeAsc || sort === TimeSortBy.TimeDesc)) {
            // Can determine placemnts on a map sorted by time ourself
            // Also sort ties by date (because the API doesn't for some reason)
            sortTimes(times, sort === TimeSortBy.TimeAsc);
            let i = 1;
            for (const time of times) {
                if (sort === TimeSortBy.TimeAsc) {
                    time.placement = start + i;
                }
                else if (sort === TimeSortBy.TimeDesc) {
                    time.placement = timeData.pagination.totalItems - (start + i) + 1;
                }
                ++i;
            }
        }

        await setTimeDiffs(times);
    }

    res.status(200).json(timeData);
});

function sortTimes(times: Time[], isAsc: boolean) {
    times.sort((a, b) => {
        const timeDiff = a.time - b.time;
        if (timeDiff !== 0) {
            return isAsc ? timeDiff : -timeDiff;
        }
        // Sort by date
        const dateDiff = new Date(a.date).getTime() - new Date(b.date).getTime();
        return isAsc ? dateDiff : -dateDiff;
    });
}

const userCompletionsValidator = vine.create({
    game: validators.game(),
    style: validators.style()
});

app.get("/api/user/times/completions/:id", rateLimiterMiddleware(4), cache("5 minutes"), async (req, res) => {
    const [paramsError, paramsResult] = await validators.idValidator.tryValidate(req.params);
    if (paramsError) {
        res.status(400).json({ error: paramsError instanceof errors.E_VALIDATION_ERROR ? paramsError.messages : "Invalid input" });
        return;
    }

    const [error, result] = await userCompletionsValidator.tryValidate(req.query);
    if (error) {
        res.status(400).json({ error: error instanceof errors.E_VALIDATION_ERROR ? error.messages : "Invalid input" });
        return;
    }

    const userId = paramsResult.id;
    const game = result.game;
    const style = result.style;

    const timeData = await getTimes(userId, undefined, 1, 1, game, style, 0);

    if (timeData instanceof UpstreamFailure) {
        sendUpstreamError(res, timeData);
        return;
    }

    res.status(200).json({ completions: timeData.pagination.total_items });
});

const userWRsValidator = vine.create({
    game: validators.gameOrAll(),
    style: validators.styleOrAll()
});

app.get("/api/user/times/wrs/:id", rateLimiterMiddleware(1), cache("5 minutes"), async (req, res) => {
    const [paramsError, paramsResult] = await validators.idValidator.tryValidate(req.params);
    if (paramsError) {
        res.status(400).json({ error: paramsError instanceof errors.E_VALIDATION_ERROR ? paramsError.messages : "Invalid input" });
        return;
    }

    const [error, result] = await userWRsValidator.tryValidate(req.query);
    if (error) {
        res.status(400).json({ error: error instanceof errors.E_VALIDATION_ERROR ? error.messages : "Invalid input" });
        return;
    }

    const userId = paramsResult.id;
    const game = result.game;
    const style = result.style;

    const wrs = await globalsClient.getUserWRs(userId, game, style);

    res.status(200).json(getUserWRCounts(wrs));
});

function getUserWRCounts(wrs?: Time[]): WRCount {
    let mainWrs = 0;
    let bonusWrs = 0;

    if (wrs !== undefined) {
        for (const wr of wrs) {
            if (wr.course === 0) {
                mainWrs += 1;
            }
            else {
                bonusWrs += 1;
            }
        }
    }

    return {
        mainWrs: mainWrs,
        bonusWrs: bonusWrs
    };
}

const userAllTimesValidator = vine.create({
    game: validators.game(),
    style: validators.style()
});

app.get("/api/user/times/all/:id", rateLimiterMiddleware(6), cache("5 minutes"), async (req, res) => {
    const [paramsError, paramsResult] = await validators.idValidator.tryValidate(req.params);
    if (paramsError) {
        res.status(400).json({ error: paramsError instanceof errors.E_VALIDATION_ERROR ? paramsError.messages : "Invalid input" });
        return;
    }

    const [error, result] = await userAllTimesValidator.tryValidate(req.query);
    if (error) {
        res.status(400).json({ error: error instanceof errors.E_VALIDATION_ERROR ? error.messages : "Invalid input" });
        return;
    }

    const userId = paramsResult.id;
    const game = result.game;
    const style = result.style;

    const firstTimeData = await getTimes(userId, undefined, 100, 1, game, style, 0, TimeSortBy.DateDesc);

    if (firstTimeData instanceof UpstreamFailure) {
        sendUpstreamError(res, firstTimeData);
        return;
    }

    const pageInfo = firstTimeData.pagination;
    const pagination: Pagination = {
        page: pageInfo.page,
        pageSize: pageInfo.page_size,
        totalItems: pageInfo.total_items,
        totalPages: pageInfo.total_pages
    };

    const promises: Promise<PagedTotalResponseTime | UpstreamFailure>[] = [];
    for (let i = 2; i <= pagination.totalPages; ++i) {
        promises.push(getTimes(userId, undefined, 100, i, game, style, 0, TimeSortBy.DateDesc));
    }
    const resolved = await Promise.all(promises);
    const allTimes = [firstTimeData];
    for (const timeData of resolved) {
        if (timeData instanceof UpstreamFailure) {
            sendUpstreamError(res, timeData);
            return;
        }
        allTimes.push(timeData);
    }

    const timeArr: Time[] = [];
    const timeIds = new Set<string>();
    for (const timeData of allTimes) {
        for (const time of timeData.data) {
            if (timeIds.has(time.id)) {
                // There is a bug with the API where sometimes it returns duplicate times! Awesome!
                continue;
            }
            timeIds.add(time.id);
            timeArr.push(apiTimeToTime(time));
        }
    }

    res.status(200).json({
        data: timeArr,
        pagination: pagination
    });
});

async function setTimeDiffs(times: Time[], skipUpdate?: boolean) {
    if (times.length < 1) {
        return;
    }

    const mapToWR = new Map<string, Time>();
    const keys = new Set<string>();
    for (const time of times) {
        keys.add(getMapKey(time));
    }

    const promises = [];
    for (const mapKey of keys) {
        const promise = async () => {
            const pieces = mapKey.split(",");
            const wr = await globalsClient.getMapWR(+pieces[0], +pieces[1], +pieces[2], +pieces[3]);
            if (wr) {
                mapToWR.set(mapKey, wr);
            }
        };
        promises.push(promise());
    }

    await Promise.all(promises);

    const newWrs: Time[] = [];

    for (const time of times) {
        const mapKey = getMapKey(time);
        const wr = mapToWR.get(mapKey);
        if (wr) {
            time.wrDiff = time.time - wr.time;
        }

        if (!skipUpdate && time.placement === 1 && (time.wrDiff === undefined || time.wrDiff < 0)) {
            newWrs.push(time);
        }
    }

    if (newWrs.length > 0) {
        await globalsClient.updateWRs(newWrs);
        await setTimeDiffs(times, true); // Recalculate
    }
}

function getMapKey(time: Time) {
    return `${time.mapId},${time.game},${time.style},${time.course}`;
}

const publicWrsValidator = vine.create({
    game: validators.game().optional(),
    style: validators.style().optional(),
    userId: vine.number().withoutDecimals().nonNegative().optional(),
    mapId: vine.number().withoutDecimals().nonNegative().optional(),
    course: vine.number().withoutDecimals().nonNegative().optional(),
    page: vine.number().withoutDecimals().positive()
});

app.get(["/public-api/wrs", "/public-api/v1/wrs"], publicApiRateLimitSettings, async (req, res) => {
    const [error, result] = await publicWrsValidator.tryValidate(req.query);
    if (error) {
        res.status(400).json({ error: error instanceof errors.E_VALIDATION_ERROR ? error.messages : "Invalid input" });
        return;
    }

    const game = result.game;
    const style = result.style;
    const userId = result.userId;
    const mapId = result.mapId;
    const course = result.course;
    const page = result.page;

    const start = (page - 1) * 100;
    const end = start + 99;

    const timeInfo = await getTimesPaged(start, end, TimeSortBy.DateDesc, course ?? -1, true, game ?? Game.all, style ?? Style.all, { userId: userId, mapId: mapId });

    if (timeInfo instanceof UpstreamFailure) {
        sendUpstreamError(res, timeInfo);
        return;
    }

    await setUserThumbsForList(timeInfo.data, true);
    const maps = await getAllMapsWithTiers(globalsClient);

    const idToMap = new Map<number, StrafesMap>();
    for (const map of maps) {
        idToMap.set(map.id, map);
    }

    const data = timeInfo.data.map((time) => {
        const map = idToMap.get(time.mapId);
        return {
            game_id: time.game,
            style_id: time.style,
            time: time.time,
            date: time.date,
            id: time.id,
            course: time.course,
            has_bot: time.hasBot,
            user: {
                id: time.userId,
                username: time.username,
                thumbnail: time.userThumb ?? null,
                country: time.userCountry ?? null,
                role: time.userRoles ?? null
            },
            map: {
                id: time.mapId,
                display_name: time.map,
                creator: map?.creator ?? null,
                released_on: map?.date ?? null,
                thumbnail: map?.largeThumb ?? null,
                game_id: map?.game ?? null,
                courses: map?.modes ?? null,
                tier: map?.tier ?? null
            }
        };
    });

    timeInfo.pagination.page = page;
    timeInfo.pagination.pageSize = 100;
    timeInfo.pagination.totalPages = Math.ceil(timeInfo.pagination.totalItems / 100);

    res.status(200).json({ data: data, pagination: timeInfo.pagination });
});

async function getTimesPaged(start: number, end: number, sort: TimeSortBy, course: number, onlyWR: boolean, game: Game, style: Style, searchInfo: { userId?: number, mapId?: number }, filterGames?: Game[]) {
    let times: Time[];
    let pagination: Pagination;
    const { userId, mapId } = searchInfo;
    const idToPlacement = new Map<string, number>();

    if (onlyWR) {
        const { total, wrs } = await globalsClient.getWRList(start, end, game, style, sort, course, userId, mapId, filterGames);
        times = wrs;
        pagination = {
            page: -1,
            pageSize: -1,
            totalItems: total,
            totalPages: -1
        };
    }
    else {
        const page = Math.floor(start / 100) + 1;
        const pageStart = (start % 100);
        const pageEnd = pageStart + (end - start);

        const promises = [getTimes(userId, mapId, 100, page, game, style, course, sort)];

        if (pageEnd >= 100) {
            promises.push(getTimes(userId, mapId, 100, page + 1, game, style, course, sort));
        }

        const pages: PagedTotalResponseTime[] = [];
        for (const page of await Promise.all(promises)) {
            if (page instanceof UpstreamFailure) {
                return page;
            }
            pages.push(page);
        }

        const resTimes: ApiTime[] = [];
        for (const page of pages) {
            resTimes.push(...page.data);
        }

        if (mapId === undefined || (sort !== TimeSortBy.TimeAsc && sort !== TimeSortBy.TimeDesc)) {
            // Calc placements, placements endpoint does 25 at a time
            // Batch them up efficiently into 25 time windows in order to reduce API calls
            // getPlacements caches each placement for 5 minutes
            const startWindow = Math.floor(pageStart / 25) * 25;
            const endWindow = Math.ceil((pageEnd + 1) / 25) * 25;
            const placementPromises = [];
            let timeIds: string[] = [];

            for (let i = startWindow; (i < resTimes.length) && (i < endWindow); ++i) {
                const time = resTimes[i];
                timeIds.push(time.id);
                if (timeIds.length >= 25) {
                    placementPromises.push(getPlacements(timeIds));
                    timeIds = [];
                }
            }
            if (timeIds.length > 0) {
                placementPromises.push(getPlacements(timeIds));
            }

            const resolved = await Promise.all(placementPromises);
            for (const result of resolved) {
                // Best effort, those times just go without a placement
                for (const placement of unlessFailed(result) ?? []) {
                    idToPlacement.set(placement.id, placement.placement);
                }
            }
        }

        times = [];
        const timeIds = new Set<string>();
        for (let i = pageStart; (i < resTimes.length) && (i <= pageEnd); ++i) {
            const time = resTimes[i];
            if (timeIds.has(time.id)) {
                // There is a bug with the API where sometimes it returns duplicate times! Awesome!
                continue;
            }
            timeIds.add(time.id);
            times.push(apiTimeToTime(time));
        }

        const pageInfo = pages[0].pagination;
        pagination = {
            page: pageInfo.page,
            pageSize: pageInfo.page_size,
            totalItems: pageInfo.total_items,
            totalPages: pageInfo.total_pages
        };
    }

    if (userId === undefined) {
        await setUserInfoForList(authClient, times);
    }

    if (idToPlacement.size > 0) {
        for (const time of times) {
            time.placement = idToPlacement.get(time.id);
        }
    }

    return {
        data: times,
        pagination: pagination
    };
}

function apiTimeToTime(time: ApiTime): Time {
    return {
        map: time.map.display_name,
        mapId: time.map.id,
        username: time.user.username,
        userId: time.user.id,
        time: time.time,
        date: time.date,
        game: time.game_id,
        style: time.style_id,
        id: time.id,
        course: time.mode_id,
        hasBot: time.has_bot
    };
}

app.get("/api/maps", rateLimiterMiddleware(1), cache("30 minutes"), async (req, res) => {
    const maps = await getAllMapsWithTiers(globalsClient);

    // The list is synced from StrafesNET, so it's never really empty
    if (maps.length === 0) {
        res.status(503).json({ error: "Maps aren't available right now, try again in a bit" });
        return;
    }

    res.status(200).json({
        data: maps
    });
});

app.get("/api/youtube/latest", rateLimiterMiddleware(1), cache("1 hour"), async (req, res) => {
    const video = await getLatestVideo();
    if (video instanceof UpstreamFailure) {
        sendUpstreamError(res, video);
        return;
    }
    if (video === null) {
        res.status(404).json({ error: "Not found" });
        return;
    }

    res.status(200).json(video);
});

app.get("/api/replays/bots/:id", rateLimiterMiddleware(4), cache("2 minutes"), async (req, res) => {
    const [error] = await validators.idValidator.tryValidate(req.params);
    if (error) {
        res.status(400).json({ error: error instanceof errors.E_VALIDATION_ERROR ? error.messages : "Invalid input" });
        return;
    }

    const id = req.params.id as string; // Don't want to convert to number

    const url = await getBotDownloadURL(id);
    if (url instanceof UpstreamFailure) {
        sendUpstreamError(res, url);
        return;
    }
    if (!url) {
        res.status(404).send({ error: "Bot not found" });
        return;
    }

    return res.status(200).json({ url: url });
});

export const getMapFiles = memoize(getMapFilesCore, {maxAge: IS_DEV_MODE ? 0 : 15 * 60 * 1000});
async function getMapFilesCore() {
    const fileNames = new Set<string>();
    const files = await readdir(mapDir);
    for (const file of files) {
        if (!file.endsWith(".snfm")) continue;
        const name = file.split(".", 2)[0];
        fileNames.add(name);
    }
    return fileNames;
}

// Changes whenever a map file is replaced, so its URL changes too and each version can be cached forever
async function getMapFileVersion(idStr: string) {
    const stats = await stat(path.join(mapDir, idStr + ".snfm"));
    return Math.floor(stats.mtimeMs).toString(36) + "-" + stats.size.toString(36);
}

// Not cached: a stale response would hand out the URL of a replaced map version, which 404s
app.get("/api/replays/maps/:id", rateLimiterMiddleware(4), async (req, res) => {
    const [error, result] = await validators.idValidator.tryValidate(req.params);
    if (error) {
        res.status(400).json({ error: error instanceof errors.E_VALIDATION_ERROR ? error.messages : "Invalid input" });
        return;
    }

    const id = result.id;
    const idStr = id.toString(10);

    const files = await getMapFiles();
    if (files.has(idStr)) {
        try {
            const version = await getMapFileVersion(idStr);
            return res.status(200).json({ url: "/api/files/maps/" + idStr + ".snfm?v=" + version });
        }
        catch {
            // The file was removed since the directory was listed; fall back to the download URL
        }
    }

    const url = await getMapDownloadURL(id);
    if (url instanceof UpstreamFailure) {
        sendUpstreamError(res, url);
        return;
    }
    if (!url) {
        res.status(400).json({ error: "Map not found" });
        return;
    }

    return res.status(200).json({ url: url });
});

app.get("/api/replays/times/:id", rateLimiterMiddleware(2), async (req, res) => {
    const [error] = await validators.idValidator.tryValidate(req.params);
    if (error) {
        res.status(400).json({ error: error instanceof errors.E_VALIDATION_ERROR ? error.messages : "Invalid input" });
        return;
    }

    const id = req.params.id as string; // Don't want to convert to number
    const apiTime = await getTimeById(id);
    if (apiTime instanceof UpstreamFailure) {
        sendUpstreamError(res, apiTime);
        return;
    }
    if (!apiTime) {
        res.status(404).send({ error: "Invalid time" });
        return;
    }

    const time = apiTimeToTime(apiTime);

    if (apiTime.has_bot) {
        // Doesn't hold up the page; it only keeps replay_runs fresh
        saveReplayRun(globalsClient, apiTime);
    }

    // Best effort, like the wr diff below
    const placements = unlessFailed(await getPlacements([id]));
    if (placements && placements.length > 0) {
        time.placement = placements[0].placement;
    }

    const promises = [setUserInfoForList(authClient, [time])];
    let compareTimeId: string | undefined = undefined;

    if (time.placement === 1) {
        const promise = async () => {
            // Uses same parameters that the maps page would use, more likely to hit cache that way
            const times = unlessFailed(await getTimes(undefined, time.mapId, 100, 1, time.game, time.style, time.course, TimeSortBy.TimeAsc));
            if (times && times.data.length > 1) {
                const second = times.data[1];
                time.wrDiff = time.time - second.time;
                compareTimeId = second.id;
            }
        };
        promises.push(promise());
    }
    else {
        const promise = async () => {
            const wr = await globalsClient.getMapWR(time.mapId, time.game, time.style, time.course);
            if (wr) {
                time.wrDiff = time.time - wr.time;
                compareTimeId = wr.id;
            }
        };
        promises.push(promise());
    }

    await Promise.all(promises);

    const replay = await convertTimeToReplay(globalsClient, time, compareTimeId);
    if (replay.hasBot && req.ip && !isBot(req.get("user-agent"))) {
        const user = await authClient.getAuthenticatedUser(req, res);
        await logViewForReplay(globalsClient, replay, req.ip, user?.userId);
    }

    res.status(200).send(replay);
});

app.get("/api/replays/times/:id/reactions", rateLimiterMiddleware(0.2), async (req, res) => {
    const [error] = await validators.idValidator.tryValidate(req.params);
    if (error) {
        res.status(400).json({ error: error instanceof errors.E_VALIDATION_ERROR ? error.messages : "Invalid input" });
        return;
    }

    const id = req.params.id as string; // Don't want to convert to number

    // Not cached since "reacted" depends on who's asking
    const user = await authClient.getAuthenticatedUser(req, res);
    const reactions = await getReactionsForReplay(globalsClient, id, user?.userId);

    res.status(200).json(reactions);
});

// Live updates for the replay page
app.get("/api/replays/times/:id/stream", rateLimiterMiddleware(0.5), async (req, res) => {
    const [error] = await validators.idValidator.tryValidate(req.params);
    if (error) {
        res.status(400).json({ error: error instanceof errors.E_VALIDATION_ERROR ? error.messages : "Invalid input" });
        return;
    }

    await openReplayStream(globalsClient, req, res, req.params.id as string);
});

app.use(createCommentRouter(globalsClient, authClient));
app.use(createLinkPageRouter(linksClient, authClient));

// The documented public API. Internal endpoints (under /api) can change whenever the site needs them to.
app.get("/public-api/docs", (req, res) => {
    res.setHeader("Cache-Control", "public, max-age=300");
    res.sendFile(path.join(openapiDir, "docs.html"));
});
app.get("/public-api/openapi.yaml", (req, res) => {
    res.setHeader("Cache-Control", "public, max-age=300");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.type("application/yaml").sendFile(path.join(openapiDir, "openapi.yaml"));
});
app.use("/public-api/v1", createLinksApiRouter(linksClient, BASE_URL), apiErrorHandler("v1"));
// rbhopdog-verify's API, which api.fiveman1.net is sent to
app.use("/public-api/legacy", createLegacyRouter(linksClient), apiErrorHandler("legacy"));
app.use(createInboxRouter(globalsClient, authClient));

const setReactionValidator = vine.create({
    // Kept as a string since time IDs can be too big for a JS number
    timeId: vine.string().regex(/^\d{1,20}$/),
    reaction: vine.enum(allReplayReactions),
    active: vine.boolean()
});

app.post("/api/auth/reactions", rateLimiterMiddleware(0.5), async (req, res) => {
    const [error, result] = await setReactionValidator.tryValidate(req.body);
    if (error) {
        res.status(400).json({ error: error instanceof errors.E_VALIDATION_ERROR ? error.messages : "Invalid input" });
        return;
    }

    const user = await authClient.getAuthenticatedUser(req, res);
    if (!user) {
        res.status(401).json({ error: "You are not logged in" });
        return;
    }

    // Only check when adding, so a reaction can still be removed if the replay goes away later
    if (result.active) {
        const time = await getTimeById(result.timeId);
        if (time instanceof UpstreamFailure) {
            sendUpstreamError(res, time);
            return;
        }
        if (!time) {
            res.status(404).json({ error: "Invalid time" });
            return;
        }
        if (!time.has_bot) {
            res.status(400).json({ error: "This time doesn't have a replay" });
            return;
        }
        await saveReplayRun(globalsClient, time);
    }

    const reactions = await setReactionForReplay(globalsClient, result.timeId, user, result.reaction, result.active);
    if (!reactions) {
        res.status(400).json({ error: `You can only add ${MAX_REACTIONS_PER_USER} reactions to a replay` });
        return;
    }

    broadcastReactions(globalsClient, result.timeId);

    res.status(200).json(reactions);
});

const mapFileValidator = vine.create({
    id: vine.number().withoutDecimals().nonNegative(),
    v: vine.string().maxLength(64).optional()
});

// Versioned map URLs (?v=, from /api/replays/maps/:id) are cached forever, and a request for any version
// other than the current file's gets a 404, so a cache never holds a different map under the same URL.
// Unversioned URLs (from clients older than this) are served uncached as before.
app.get("/api/files/maps/:id.snfm", async (req, res, next) => {
    const [error, result] = await mapFileValidator.tryValidate({ ...req.params, ...req.query });
    if (error) {
        res.status(400).json({ error: error instanceof errors.E_VALIDATION_ERROR ? error.messages : "Invalid input" });
        return;
    }

    if (result.v === undefined) {
        return next();
    }

    let currentVersion: string;
    try {
        currentVersion = await getMapFileVersion(result.id.toString(10));
    }
    catch {
        return next();
    }

    if (result.v !== currentVersion) {
        res.status(404).json({ error: "Map version not found" });
        return;
    }

    res.setHeader("Cache-Control", IMMUTABLE_CACHE_CONTROL);
    next();
});
app.use("/api/files/maps", express.static(mapDir, { index: false }));
app.use(precompressedMiddleware(buildDir));
app.use(express.static(buildDir, { index: false, setHeaders: staticCacheHeaders(buildDir) }));
// A missing hashed asset (e.g. a chunk from before a deploy) should 404, not fall through to index.html
app.use("/assets", (req, res) => {
    res.status(404).end();
});
app.get("*splat", async (req, res): Promise<any> => {
    try {
        // Inject meta tags for title and description based on the requested URL
        // It's either this or SSR... I chose this
        let html = await readFile(path.resolve(buildDir, "index.html"), { encoding: "utf8" });
        let title = "strafes";
        let description = "Browse and view users, world records, maps, and ranks from the StrafesNET Roblox games (bhop and surf)";
        let imageUrl = "/favicon-32x32.png";
        try {
            const url = req.params.splat.slice(1);
            const game = req.query.game ? formatGame(+req.query.game) : formatGame(Game.bhop);
            const style = req.query.style ? formatStyle(+req.query.style) : formatStyle(Style.autohop);
            if (url[0] === "") {
                title = "home";
            }
            else if (url[0] === "globals") {
                title = "globals";
                description = `View the latest world records (game: ${game}, style: ${style})`;
            }
            else if (url[0] === "ranks") {
                title = "ranks";
                description = `Explore the leaderboards (game: ${game}, style: ${style})`;
            }
            else if (url[0] === "users") {
                title = "users";
                description = "Search user profiles and times";
                if (url.length > 1) {
                    const userId = url[1];
                    if (!isNaN(+userId)) {
                        const user = unlessFailed(await getUserData(authClient, +userId));
                        if (user) {
                            title = `@${user.username} - users`;
                            description = `View @${user.username}'s profile and times (game: ${game}, style: ${style})`;
                            if (user.userThumb) {
                                imageUrl = user.userThumb;
                            }
                        }
                    }
                }
            }
            else if (url[0] === "maps") {
                title = "maps";
                description = "Browse maps and view the top times";
                if (url.length > 1) {
                    const mapId = url[1];
                    if (!isNaN(+mapId)) {
                        const mapInfo = await globalsClient.getMap(+mapId);
                        if (mapInfo) {
                            const course = req.query.course ? formatCourse(+req.query.course) : formatCourse(MAIN_COURSE);
                            const courseAbrev = req.query.course ? formatCourse(+req.query.course, true) : formatCourse(MAIN_COURSE, true);
                            title = `${mapInfo.name} - maps`;
                            if (course !== "main") {
                                title += ` (${courseAbrev})`;
                            }
                            const mapGame = req.query.game ? game : formatGame(mapInfo.game);
                            description = `View the top times on ${mapInfo.name} (game: ${mapGame}, style: ${style}, course: ${course})`;
                            if (mapInfo.largeThumb) {
                                imageUrl = mapInfo.largeThumb;
                            }
                        }
                    }
                }
            }
            else if (url[0] === "compare") {
                title = "compare";
                description = "Compare users head-to-head";
                const users = req.query.users;
                if (users && typeof users === "string") {
                    const promises = [];
                    const entries = users.split(",")
                        .map(part => {
                            const [userId, styleStr] = part.split(":");
                            const style = Number(styleStr);
                            if (!userId || isNaN(style) || isNaN(+userId)) return null;
                            return { userId: +userId, style: style as Style };
                        })
                        .filter((entry) => entry !== null)
                        .slice(0, 4);
                    for (const entry of entries) {
                        const promise = async () => {
                            return {user: unlessFailed(await getUserData(authClient, entry.userId)), style: entry.style};
                        };
                        promises.push(promise());
                    }
                    const entryInfo = (await Promise.all(promises)).filter((entry) => entry.user);
                    if (entryInfo.length > 1) {
                        const versusString = entryInfo.map((entry) => `@${entry.user!.username} (${formatStyleShort(entry.style)})`).join(" vs ");
                        title = `${versusString} - compare`;
                        description = `Compare ${versusString} head-to-head (game: ${game})`;
                    }
                }
            }
            else if (url[0] === "replays") {
                title = "replays";
                description = "Watch replays";
                if (url.length > 1) {
                    const timeId = url[1];
                    if (!isNaN(+timeId)) {
                        const time = unlessFailed(await getTimeById(timeId));
                        if (time && time.has_bot) {
                            let mapFormatted = time.map.display_name;
                            if (time.mode_id !== MAIN_COURSE) {
                                mapFormatted += ` (${formatCourse(time.mode_id, true)})`;
                            }
                            const placements = unlessFailed(await getPlacements([time.id]));
                            if (placements && placements.length > 0) {
                                const placement = placements[0].placement;
                                const placementText = placement === 1 ? "WR" : `${formatPlacement(placement)} place`;
                                title = `${mapFormatted} in ${formatTime(time.time)} by ${time.user.username} (${placementText}) - replays`;
                            }
                            else {
                                title = `${mapFormatted} in ${formatTime(time.time)} by ${time.user.username} - replays`;
                            }
                            description = `Watch @${time.user.username} beat ${mapFormatted} in ${formatTime(time.time)} (game: ${formatGame(time.game_id)}, style: ${formatStyle(time.style_id)}, course: ${formatCourse(time.mode_id)})`;
                            const mapInfo = await globalsClient.getMap(time.map.id);
                            if (mapInfo?.largeThumb) {
                                imageUrl = mapInfo.largeThumb;
                            }
                        }
                    }
                }
            }
        }
        catch (err) {
            // Someone probably gave bad input
            console.log(err);
        }

        // Don't give anyone an XSS attack
        html = html.replace("__META_OG_TITLE__", escapeHTML(title));
        html = html.replaceAll("__META_DESCRIPTION__", escapeHTML(description));
        html = html.replace("__META_IMAGE__", escapeHTML(imageUrl));

        if (GOOGLE_SITE_VERIFICATION) {
            html = html.replace("__GOOGLE_SITE_VERIFICATION__", escapeHTML(GOOGLE_SITE_VERIFICATION));
        }

        // Always revalidate, since index.html is what points at the current hashed assets
        res.setHeader("Cache-Control", "no-cache");
        return res.send(html);
    }
    catch {
        return res.status(500).end();
    }
});

// Errors thrown from routes. The rest go to Express, which logs them and sends a 500.
app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err instanceof RolesUnavailableError && !res.headersSent) {
        res.status(503).json({ error: err.message });
        return;
    }
    next(err);
});

app.listen(+PORT, HOST, () => {
    console.log(`Strafes site on ${HOST}:${PORT}`);
    // Loads the group roles now, so they're ready by the time anything needs them
    startRoleRefresh();
});
