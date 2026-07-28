const { Redis } = require('@upstash/redis');

const redis = new Redis({
    url: process.env.UPSTASH_REDIS_REST_URL,
    token: process.env.UPSTASH_REDIS_REST_TOKEN,
});

module.exports = async function handler(req, res) {
    if (req.method !== 'GET') {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    try {
        let points = await redis.get('votes');

        if (!points) {
            // Initialize from config
            let config = await redis.get('poll_config');
            if (config && typeof config === 'string') {
                config = JSON.parse(config);
            }

            const defaultPoints = {};
            if (config && config.categories) {
                for (const cat of config.categories) {
                    defaultPoints[cat.id] = {};
                    for (const cand of cat.candidates) {
                        defaultPoints[cat.id][cand.id] = 0;
                    }
                }
            }

            await redis.set('votes', JSON.stringify(defaultPoints));
            points = defaultPoints;
        } else if (typeof points === 'string') {
            points = JSON.parse(points);
        }

        // Get tie-breaker data
        let firstPlaceVotes = await redis.get('vote_first_place');
        if (!firstPlaceVotes) {
            firstPlaceVotes = {};
        } else if (typeof firstPlaceVotes === 'string') {
            firstPlaceVotes = JSON.parse(firstPlaceVotes);
        }

        let appearances = await redis.get('vote_appearances');
        if (!appearances) {
            appearances = {};
        } else if (typeof appearances === 'string') {
            appearances = JSON.parse(appearances);
        }

        let timestamps = await redis.get('vote_timestamps');
        if (!timestamps) {
            timestamps = {};
        } else if (typeof timestamps === 'string') {
            timestamps = JSON.parse(timestamps);
        }

        // Determine champion per category using cascading tie-breakers:
        // 1. Total points (highest wins)
        // 2. First-place vote count (more #1 votes wins)
        // 3. Total appearances on ballots (more appearances wins)
        // 4. Earliest first #1 vote timestamp (earlier wins)
        const champions = {};
        const tieBreakers = {};

        for (const [categoryId, candidatePoints] of Object.entries(points)) {
            const entries = Object.entries(candidatePoints);
            if (entries.length === 0) continue;

            const maxPoints = Math.max(...entries.map(([, p]) => p));
            if (maxPoints === 0) {
                champions[categoryId] = null;
                tieBreakers[categoryId] = null;
                continue;
            }

            let topCandidates = entries.filter(([, p]) => p === maxPoints);
            let resolvedBy = 'points';

            if (topCandidates.length > 1) {
                // Tie-breaker #2: Most first-place votes
                const catFirstPlace = firstPlaceVotes[categoryId] || {};
                const maxFirst = Math.max(...topCandidates.map(([id]) => catFirstPlace[id] || 0));
                const afterFirst = topCandidates.filter(([id]) => (catFirstPlace[id] || 0) === maxFirst);

                if (afterFirst.length === 1) {
                    topCandidates = afterFirst;
                    resolvedBy = 'first_place_votes';
                } else if (afterFirst.length > 1) {
                    // Tie-breaker #3: Most total appearances
                    const catAppearances = appearances[categoryId] || {};
                    const maxApp = Math.max(...afterFirst.map(([id]) => catAppearances[id] || 0));
                    const afterApp = afterFirst.filter(([id]) => (catAppearances[id] || 0) === maxApp);

                    if (afterApp.length === 1) {
                        topCandidates = afterApp;
                        resolvedBy = 'appearances';
                    } else {
                        // Tie-breaker #4: Earliest first #1 vote
                        const catTimestamps = timestamps[categoryId] || {};
                        afterApp.sort((a, b) => {
                            const tsA = catTimestamps[a[0]] || Infinity;
                            const tsB = catTimestamps[b[0]] || Infinity;
                            return tsA - tsB;
                        });
                        topCandidates = [afterApp[0]];
                        resolvedBy = 'earliest_vote';
                    }
                }
            }

            champions[categoryId] = topCandidates[0][0];
            tieBreakers[categoryId] = resolvedBy;
        }

        return res.status(200).json({
            votes: points,
            champions,
            tieBreakers,
            meta: { firstPlaceVotes, appearances }
        });
    } catch (error) {
        console.error('Error fetching votes:', error);
        return res.status(500).json({ error: 'Failed to fetch votes' });
    }
};
