import { AsyncLocalStorage } from "async_hooks";
import { Request, Response } from "express";
import mysql, { RowDataPacket } from "mysql2/promise";
import { RateLimiterMemory, RateLimiterRes } from "rate-limiter-flexible";
import { IS_DEV_MODE } from "./util.js";

// StrafesNET allows 100 requests a minute and 35k a day (750k a month) for the whole site. Visitors who aren't logged
// in share these, so traffic from them can't use up the burst for everyone or the month's quota. What's left over is
// for logged-in users and the site's own background work.
const ANONYMOUS_PER_MINUTE = 40;
// Per UTC day, like StrafesNET's
const ANONYMOUS_PER_DAY = 20000;
// The day's count is saved this often, so a restart loses at most this much of it
const FLUSH_INTERVAL_MS = 15 * 1000;

const minuteLimiter = new RateLimiterMemory({ points: ANONYMOUS_PER_MINUTE, duration: 60 });

const requestContext = new AsyncLocalStorage<{ anonymous: boolean }>();

/** Marks everything a request does as done for a logged-in user or not. Goes after cookieParser. */
export function upstreamBudgetMiddleware(req: Request, res: Response, next: () => void) {
    const anonymous = !(req.signedCookies as { session?: string } | undefined)?.session;
    requestContext.run({ anonymous: anonymous }, next);
}

/** A StrafesNET request that wasn't made because visitors who aren't logged in have used their share. */
export class UpstreamBudgetError extends Error {
    constructor(readonly retryAfterMs: number) {
        super("anonymous StrafesNET budget used up");
    }
}

let pool: mysql.Pool | undefined;
// The UTC date (YYYY-MM-DD) the counts are for, and its calls so far, including the ones not saved yet
let day = "";
let used = 0;
let unsaved = 0;
let loadingDay: Promise<void> | undefined;

/** Keeps the day's count in the upstream_usage table. Without it, the count starts over with each restart. */
export function startUpstreamBudget(dbPool: mysql.Pool) {
    pool = dbPool;
    setInterval(saveCount, FLUSH_INTERVAL_MS).unref();
}

async function saveCount() {
    const count = unsaved;
    if (!pool || count === 0) {
        return;
    }
    unsaved = 0;
    try {
        const query = `INSERT INTO upstream_usage (day, anonymous_calls) VALUES (?, ?) AS new
            ON DUPLICATE KEY UPDATE anonymous_calls = upstream_usage.anonymous_calls + new.anonymous_calls;`;
        await pool.execute(query, [day, count]);
    }
    catch (err) {
        console.error("Couldn't save the anonymous StrafesNET count", err);
        unsaved += count;
    }
}

async function loadDay(today: string) {
    // What's left of the previous day goes to it, not today
    await saveCount();
    let saved = 0;
    if (pool) {
        try {
            const [rows] = await pool.execute<RowDataPacket[]>(`SELECT anonymous_calls FROM upstream_usage WHERE day = ?`, [today]);
            saved = Number(rows[0]?.anonymous_calls ?? 0);
        }
        catch (err) {
            console.error("Couldn't load the anonymous StrafesNET count, starting from 0", err);
        }
    }
    day = today;
    used = saved;
    unsaved = 0;
}

let outOfBudget = false;

function refuse(name: string, retryAfterMs: number): never {
    // Once per run of refusals, not for each one
    if (!outOfBudget) {
        outOfBudget = true;
        console.warn(`Anonymous ${name} StrafesNET budget used up, refusing for ${Math.ceil(retryAfterMs / 1000)}s`);
    }
    throw new UpstreamBudgetError(retryAfterMs);
}

/** Throws UpstreamBudgetError when the current request is anonymous and their share is used up. */
export async function consumeUpstreamBudget() {
    // Local testing sends far more requests than browsing
    if (IS_DEV_MODE || !requestContext.getStore()?.anonymous) {
        return;
    }

    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    if (day !== today) {
        loadingDay ??= loadDay(today).finally(() => {
            loadingDay = undefined;
        });
        await loadingDay;
    }

    if (used >= ANONYMOUS_PER_DAY) {
        const nextDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
        refuse("daily", nextDay - now.getTime());
    }
    try {
        await minuteLimiter.consume("anonymous");
    }
    catch (result) {
        if (result instanceof RateLimiterRes) {
            refuse("per-minute", result.msBeforeNext);
        }
    }

    used += 1;
    unsaved += 1;
    outOfBudget = false;
}
