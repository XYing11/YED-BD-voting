const { Redis } = require('@upstash/redis');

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

        // Get previous ranking (if changing vote)
        const votedCookie = cookies[`voted_${category}`];
        const versionCookie = cookies[`voted_version_${category}`];
        let previousRanking = null;

        if (versionCookie === currentVersion && votedCookie) {
            try {
                previousRanking = JSON.parse(decodeURIComponent(votedCookie));
            } catch (e) {
                previousRanking = null;
            }
        }

        // If same ranking, no change needed
        if (previousRanking && JSON.stringify(previousRanking) === JSON.stringify(ranking)) {
            return res.status(200).json({ success: true, category, ranking, unchanged: true });
        }

        // Update points
        let points = await redis.get('votes');
        if (!points) {
            points = {};
        } else if (typeof points === 'string') {
            points = JSON.parse(points);
        }

        if (!points[category]) {
            points[category] = {};
        }

        // Remove previous ranking points
        if (previousRanking) {
            for (let i = 0; i < previousRanking.length; i++) {
                const cand = previousRanking[i];
                points[category][cand] = Math.max((points[category][cand] || 0) - points_table[i], 0);
            }
        }

        // Add new ranking points
        for (let i = 0; i < ranking.length; i++) {
            const cand = ranking[i];
            points[category][cand] = (points[category][cand] || 0) + points_table[i];
        }

        await redis.set('votes', JSON.stringify(points));

        // Update first-place vote counts (tie-breaker #2)
        let firstPlaceVotes = await redis.get('vote_first_place');
        if (!firstPlaceVotes) {
            firstPlaceVotes = {};
        } else if (typeof firstPlaceVotes === 'string') {
            firstPlaceVotes = JSON.parse(firstPlaceVotes);
        }

        if (!firstPlaceVotes[category]) {
            firstPlaceVotes[category] = {};
        }

        // Remove previous first-place vote
        if (previousRanking) {
            firstPlaceVotes[category][previousRanking[0]] = Math.max((firstPlaceVotes[category][previousRanking[0]] || 0) - 1, 0);
        }

        // Add new first-place vote
        firstPlaceVotes[category][ranking[0]] = (firstPlaceVotes[category][ranking[0]] || 0) + 1;
        await redis.set('vote_first_place', JSON.stringify(firstPlaceVotes));

        // Update total appearances count (tie-breaker #3)
        let appearances = await redis.get('vote_appearances');
        if (!appearances) {
            appearances = {};
        } else if (typeof appearances === 'string') {
            appearances = JSON.parse(appearances);
        }

        if (!appearances[category]) {
            appearances[category] = {};
        }

        // Remove previous appearances
        if (previousRanking) {
            for (const cand of previousRanking) {
                appearances[category][cand] = Math.max((appearances[category][cand] || 0) - 1, 0);
            }
        }

        // Add new appearances
        for (const cand of ranking) {
            appearances[category][cand] = (appearances[category][cand] || 0) + 1;
        }
        await redis.set('vote_appearances', JSON.stringify(appearances));

        // Update earliest first-vote timestamp (tie-breaker #4)
        // Only record the FIRST time a candidate receives a #1 vote
        let timestamps = await redis.get('vote_timestamps');
        if (!timestamps) {
            timestamps = {};
        } else if (typeof timestamps === 'string') {
            timestamps = JSON.parse(timestamps);
        }

        if (!timestamps[category]) {
            timestamps[category] = {};
        }
        // Only set timestamp if candidate doesn't already have one
        if (!timestamps[category][ranking[0]]) {
            timestamps[category][ranking[0]] = Date.now();
        }
        await redis.set('vote_timestamps', JSON.stringify(timestamps));

        // Store ranking in cookie (URL-encoded JSON)
        const rankingCookie = encodeURIComponent(JSON.stringify(ranking));
        res.setHeader('Set-Cookie', [
            `voted_${category}=${rankingCookie}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000`,
            `voted_version_${category}=${currentVersion}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000`
        ]);

        return res.status(200).json({ success: true, category, ranking, changed: !!previousRanking });
    } catch (error) {
        console.error('Error submitting vote:', error);
        return res.status(500).json({ error: 'Failed to submit vote' });
    }
};
