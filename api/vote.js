const { Redis } = require('@upstash/redis');
const crypto = require('crypto');

const redis = new Redis({
    url: process.env.UPSTASH_REDIS_REST_URL,
    token: process.env.UPSTASH_REDIS_REST_TOKEN,
});

function parseCookies(cookieHeader) {
    const cookies = {};
    if (!cookieHeader) return cookies;
    cookieHeader.split(';').forEach(cookie => {
        const [name, ...rest] = cookie.trim().split('=');
        if (name && rest.length) cookies[name.trim()] = rest.join('=').trim();
    });
    return cookies;
}

const POINTS = [5, 3, 1]; // Base points for top 3; remaining get 0

// Generate points array for N candidates: top gets N*2-1, decreasing by 2, minimum 1
function getPoints(numCandidates) {
    const pts = [];
    for (let i = 0; i < numCandidates; i++) {
        pts.push(Math.max(numCandidates - i, 1));
    }
    // Widen the gap: top gets extra weight
    if (numCandidates >= 3) {
        pts[0] = numCandidates * 2;
        pts[1] = numCandidates;
        // Rest stay as descending from numCandidates-2
        for (let i = 2; i < numCandidates; i++) {
            pts[i] = Math.max(numCandidates - i, 1);
        }
    }
    return pts;
}

module.exports = async function handler(req, res) {
    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    const cookies = parseCookies(req.headers.cookie);

    // Stable per-browser voter id. Used for authoritative server-side dedup so
    // that double submits (concurrent requests before the previous Set-Cookie
    // has been applied) cannot double-count.
    let voterId = cookies['voter_id'];
    let voterIdIsNew = false;
    if (!voterId || !/^[a-f0-9]{32}$/.test(voterId)) {
        voterId = crypto.randomBytes(16).toString('hex');
        voterIdIsNew = true;
    }

    try {
        const currentVersion = (parseInt(await redis.get('poll_version')) || 0).toString();

        let body = req.body;
        if (typeof body === 'string') {
            try { body = JSON.parse(body); } catch (e) {
                return res.status(400).json({ error: 'Invalid JSON body.' });
            }
        }

        const { category, ranking } = body;

        if (!category || !ranking) {
            return res.status(400).json({ error: 'Category and ranking are required.' });
        }

        if (!Array.isArray(ranking) || ranking.length < 2) {
            return res.status(400).json({ error: 'Ranking must be an array of candidates.' });
        }

        // Check for duplicates in ranking
        if (new Set(ranking).size !== ranking.length) {
            return res.status(400).json({ error: 'Ranking must contain all different candidates.' });
        }

        // Check if this category is open
        let categoryStatus = await redis.get('poll_category_status');
        if (!categoryStatus) {
            categoryStatus = {};
        } else if (typeof categoryStatus === 'string') {
            categoryStatus = JSON.parse(categoryStatus);
        }

        if (categoryStatus[category] !== 'open') {
            return res.status(403).json({ error: 'Voting is not open for this category.' });
        }

        // Validate against current config
        let config = await redis.get('poll_config');
        if (config && typeof config === 'string') {
            config = JSON.parse(config);
        }

        if (!config) {
            return res.status(400).json({ error: 'Poll not configured.' });
        }

        const categoryConfig = config.categories.find(c => c.id === category);
        if (!categoryConfig) {
            return res.status(400).json({ error: 'Invalid category.' });
        }

        const validCandidates = categoryConfig.candidates.map(c => c.id);
        for (const cand of ranking) {
            if (!validCandidates.includes(cand)) {
                return res.status(400).json({ error: `Invalid candidate: ${cand}` });
            }
        }

        // Must rank ALL candidates
        if (ranking.length !== validCandidates.length) {
            return res.status(400).json({ error: `You must rank all ${validCandidates.length} candidates.` });
        }

        // Calculate points based on number of candidates
        const points_table = getPoints(validCandidates.length);

        // --- Authoritative previous-ranking lookup ---
        // The voter's last ranking for this (version, category) is stored in Redis
        // keyed by the stable voter_id. This is the source of truth for dedup so
        // that two rapid/concurrent submits cannot double-count: the second request
        // still sees the ranking the first request just wrote.
        const voterKey = `voter_ranking:${currentVersion}:${category}:${voterId}`;

        // Atomic lock so two concurrent submits for the same voter+category are
        // serialized. Without this, both requests could read previousRanking
        // before either writes, and both would add points (double count).
        const lockKey = `vote_lock:${currentVersion}:${category}:${voterId}`;
        const gotLock = await redis.set(lockKey, '1', { nx: true, ex: 10 });
        if (!gotLock) {
            // Another submit for this voter+category is in flight. Treat as a
            // duplicate click and succeed idempotently without adding points.
            setVoteCookies(res, category, ranking, currentVersion, voterId, voterIdIsNew);
            return res.status(200).json({ success: true, category, ranking, unchanged: true, deduped: true });
        }

        let previousRanking = null;
        let storedPrev = await redis.get(voterKey);
        if (storedPrev) {
            if (typeof storedPrev === 'string') {
                try { storedPrev = JSON.parse(storedPrev); } catch (e) { storedPrev = null; }
            }
            if (Array.isArray(storedPrev)) {
                previousRanking = storedPrev;
            }
        }

        // Fallback to cookie for legacy voters who voted before voter_id existed.
        if (!previousRanking) {
            const votedCookie = cookies[`voted_${category}`];
            const versionCookie = cookies[`voted_version_${category}`];
            if (versionCookie === currentVersion && votedCookie) {
                try {
                    previousRanking = JSON.parse(decodeURIComponent(votedCookie));
                } catch (e) {
                    previousRanking = null;
                }
            }
        }

        // Drop any previous-ranking candidates that no longer exist in the current
        // config so stale IDs never corrupt the point totals.
        if (Array.isArray(previousRanking)) {
            previousRanking = previousRanking.filter(c => validCandidates.includes(c));
            if (previousRanking.length === 0) previousRanking = null;
        }

        // If same ranking, no change needed. Persist the record (idempotent) and
        // ensure the voter_id cookie is set, then return.
        if (previousRanking && JSON.stringify(previousRanking) === JSON.stringify(ranking)) {
            await redis.set(voterKey, JSON.stringify(ranking));
            await redis.del(lockKey);
            setVoteCookies(res, category, ranking, currentVersion, voterId, voterIdIsNew);
            return res.status(200).json({ success: true, category, ranking, unchanged: true });
        }

        // --- Single source of truth: the per-voter ballot ---
        // All results (points, first-place counts, head-to-head, earliest vote)
        // are computed FROM the ballots at read time in votes.js. We only write
        // this voter's own ballot here.
        //
        // Concurrency: ballots live in a Redis HASH keyed by voterId as the field.
        // Different voters write DIFFERENT fields, so simultaneous voters never
        // clobber each other (unlike the old shared "votes" string, which had a
        // lost-update race). Re-voting overwrites the same field (no duplicates).
        const ballotRecord = JSON.stringify({ r: ranking, t: Date.now() });
        await redis.hset(`all_ballots:${currentVersion}:${category}`, { [voterId]: ballotRecord });

        // Keep the per-voter ranking key too (used as the authoritative
        // previousRanking on this voter's next submit / double-click dedup).
        await redis.set(voterKey, JSON.stringify(ranking));

        // Store ranking + voter_id in cookies (for UI display and legacy fallback).
        setVoteCookies(res, category, ranking, currentVersion, voterId, voterIdIsNew);

        await redis.del(lockKey);
        return res.status(200).json({ success: true, category, ranking, changed: !!previousRanking });
    } catch (error) {
        console.error('Error submitting vote:', error);
        // The lock has a short TTL and will auto-expire, so no explicit cleanup
        // is required here even if we error out mid-flight.
        return res.status(500).json({ error: 'Failed to submit vote' });
    }
};

// Sets the response cookies for a successful vote. The voter_id cookie is now
// owned by the client (set on page load, non-HttpOnly) so both concurrent
// first-clicks share the same id; we do NOT set it here to avoid creating a
// conflicting HttpOnly duplicate that could shadow the client's cookie.
function setVoteCookies(res, category, ranking, currentVersion, voterId, voterIdIsNew) {
    const rankingCookie = encodeURIComponent(JSON.stringify(ranking));
    const cookies = [
        `voted_${category}=${rankingCookie}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000`,
        `voted_version_${category}=${currentVersion}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000`
    ];
    // Only set voter_id as a fallback for clients that somehow arrived without
    // one (e.g. JS disabled). Use non-HttpOnly so it matches the client scheme.
    if (voterIdIsNew) {
        cookies.push(`voter_id=${voterId}; Path=/; Max-Age=31536000; SameSite=Strict`);
    }
    res.setHeader('Set-Cookie', cookies);
}
