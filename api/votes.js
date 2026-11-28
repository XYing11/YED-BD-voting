const { Redis } = require('@upstash/redis');

const redis = new Redis({
    url: process.env.UPSTASH_REDIS_REST_URL,
    token: process.env.UPSTASH_REDIS_REST_TOKEN,
});

// Points by rank for N candidates. Must match api/vote.js getPoints():
// top pick = N*2, second = N, then descending N-i (min 1).
function getPoints(numCandidates) {
    const pts = [];
    for (let i = 0; i < numCandidates; i++) {
        pts.push(Math.max(numCandidates - i, 1));
    }
    if (numCandidates >= 3) {
        pts[0] = numCandidates * 2;
        pts[1] = numCandidates;
        for (let i = 2; i < numCandidates; i++) {
            pts[i] = Math.max(numCandidates - i, 1);
        }
    }
    return pts;
}

// Head-to-head tie-breaker.
// Given the tied candidate IDs and the list of all ballots (each an ordered
// array of candidate IDs, best-first), score each tied candidate by how many
// pairwise match-ups it wins against the other tied candidates: for every voter
// and every pair (A, B) of tied candidates, whoever that voter ranked higher
// gets +1. The candidate with the highest total pairwise "preference" score
// wins. Returns the winning candidate id, or null if it's still an exact tie.
function headToHeadWinner(tiedIds, ballots) {
    if (!Array.isArray(ballots) || ballots.length === 0) return null;

    const score = {};
    for (const id of tiedIds) score[id] = 0;

    for (const ballot of ballots) {
        if (!Array.isArray(ballot)) continue;
        // position lookup for this ballot (lower index = ranked higher)
        const pos = {};
        for (let i = 0; i < ballot.length; i++) pos[ballot[i]] = i;

        for (let a = 0; a < tiedIds.length; a++) {
            for (let b = a + 1; b < tiedIds.length; b++) {
                const idA = tiedIds[a];
                const idB = tiedIds[b];
                const pa = pos[idA];
                const pb = pos[idB];
                if (pa === undefined || pb === undefined) continue;
                if (pa < pb) score[idA]++;       // voter preferred A over B
                else if (pb < pa) score[idB]++;  // voter preferred B over A
            }
        }
    }

    const maxScore = Math.max(...tiedIds.map(id => score[id]));
    const winners = tiedIds.filter(id => score[id] === maxScore);
    return winners.length === 1 ? winners[0] : null;
}

module.exports = async function handler(req, res) {
    if (req.method !== 'GET') {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    try {
        // Load config so we know the categories/candidates to report on.
        let config = await redis.get('poll_config');
        if (config && typeof config === 'string') {
            config = JSON.parse(config);
        }
        const categories = (config && Array.isArray(config.categories)) ? config.categories : [];

        // Current poll version — used to locate this round's stored ballots.
        const currentVersion = (parseInt(await redis.get('poll_version')) || 0).toString();

        const points = {};
        const firstPlaceVotes = {};
        const appearances = {};
        const champions = {};
        const tieBreakers = {};

        for (const cat of categories) {
            const categoryId = cat.id;
            const candIds = cat.candidates.map(c => c.id);
            const numCands = candIds.length;
            const pointsTable = getPoints(numCands);

            // Initialise all counters to zero so every candidate appears.
            points[categoryId] = {};
            firstPlaceVotes[categoryId] = {};
            appearances[categoryId] = {};
            for (const id of candIds) {
                points[categoryId][id] = 0;
                firstPlaceVotes[categoryId][id] = 0;
                appearances[categoryId][id] = 0;
            }

            // Load every ballot for this category. Each field is one voter's
            // ballot record { r: [ranking], t: timestamp }. Because we read the
            // full hash at once, the result is a consistent snapshot — there is
            // no read-modify-write race here.
            let ballotRecords = [];
            try {
                const hash = await redis.hgetall(`all_ballots:${currentVersion}:${categoryId}`);
                if (hash && typeof hash === 'object') {
                    ballotRecords = Object.values(hash).map(v => {
                        let rec = v;
                        if (typeof rec === 'string') {
                            try { rec = JSON.parse(rec); } catch (e) { return null; }
                        }
                        // Support both new {r,t} shape and any legacy bare-array shape.
                        if (Array.isArray(rec)) return { r: rec, t: 0 };
                        if (rec && Array.isArray(rec.r)) return { r: rec.r, t: rec.t || 0 };
                        return null;
                    }).filter(Boolean);
                }
            } catch (e) {
                ballotRecords = [];
            }

            // Track earliest #1-vote timestamp per candidate for the final fallback.
            const earliestFirst = {};
            const ballots = []; // just the ranking arrays, for head-to-head

            for (const rec of ballotRecords) {
                const ranking = rec.r.filter(id => candIds.includes(id));
                if (ranking.length === 0) continue;
                ballots.push(ranking);

                // Points by rank position.
                for (let i = 0; i < ranking.length; i++) {
                    const cand = ranking[i];
                    points[categoryId][cand] += (pointsTable[i] || 0);
                    appearances[categoryId][cand] += 1;
                }
                // First-place vote.
                const top = ranking[0];
                firstPlaceVotes[categoryId][top] += 1;
                // Earliest first-place timestamp for this candidate.
                const t = rec.t || 0;
                if (t && (earliestFirst[top] === undefined || t < earliestFirst[top])) {
                    earliestFirst[top] = t;
                }
            }

            // --- Determine champion with cascading tie-breakers ---
            const entries = Object.entries(points[categoryId]);
            const maxPoints = Math.max(...entries.map(([, p]) => p));

            if (!maxPoints || maxPoints === 0) {
                champions[categoryId] = null;
                tieBreakers[categoryId] = null;
                continue;
            }

            let topCandidates = entries.filter(([, p]) => p === maxPoints);
            let resolvedBy = 'points';

            if (topCandidates.length > 1) {
                // #2 Most first-place votes
                const cf = firstPlaceVotes[categoryId];
                const maxFirst = Math.max(...topCandidates.map(([id]) => cf[id] || 0));
                const afterFirst = topCandidates.filter(([id]) => (cf[id] || 0) === maxFirst);

                if (afterFirst.length === 1) {
                    topCandidates = afterFirst;
                    resolvedBy = 'first_place_votes';
                } else {
                    // #3 Head-to-head preference among the tied candidates
                    const tiedIds = afterFirst.map(([id]) => id);
                    const h2hWinner = headToHeadWinner(tiedIds, ballots);
                    if (h2hWinner) {
                        topCandidates = afterFirst.filter(([id]) => id === h2hWinner);
                        resolvedBy = 'head_to_head';
                    } else {
                        // #4 Earliest first #1 vote (final fallback)
                        const sortedAfter = [...afterFirst].sort((a, b) => {
                            const tsA = earliestFirst[a[0]] || Infinity;
                            const tsB = earliestFirst[b[0]] || Infinity;
                            return tsA - tsB;
                        });
                        topCandidates = [sortedAfter[0]];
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
