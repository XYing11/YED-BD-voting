const { Redis } = require('@upstash/redis');

const redis = new Redis({
    url: process.env.UPSTASH_REDIS_REST_URL,
    token: process.env.UPSTASH_REDIS_REST_TOKEN,
});

module.exports = async function handler(req, res) {
    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    try {
        // Get current config to reset votes to matching structure
        let config = await redis.get('poll_config');
        if (config && typeof config === 'string') {
            config = JSON.parse(config);
        }

        const defaultVotes = {};
        if (config && config.categories) {
            for (const cat of config.categories) {
                defaultVotes[cat.id] = {};
                for (const cand of cat.candidates) {
                    defaultVotes[cat.id][cand.id] = 0;
                }
            }
        }

        // Reset timestamps
        await redis.set('vote_timestamps', JSON.stringify({}));

        // Reset first-place vote counts
        await redis.set('vote_first_place', JSON.stringify({}));

        // Reset appearances counts
        await redis.set('vote_appearances', JSON.stringify({}));

        // Increment poll version so voters can vote again
        const currentVersion = await redis.get('poll_version');
        const newVersion = (parseInt(currentVersion) || 0) + 1;
        await redis.set('poll_version', newVersion);

        await redis.set('votes', JSON.stringify(defaultVotes));

        // Reset all category statuses to "closed" so the live results screen goes
        // blank (back to the "voting hasn't started" state) after a reset. Without
        // this, a category left in "ended" would keep showing a (now empty)
        // champion banner instead of clearing.
        await redis.set('poll_category_status', JSON.stringify({}));

        return res.status(200).json({ success: true, votes: defaultVotes });
    } catch (error) {
        console.error('Error resetting votes:', error);
        return res.status(500).json({ error: 'Failed to reset votes' });
    }
};
