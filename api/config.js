const { Redis } = require('@upstash/redis');

const redis = new Redis({
    url: process.env.UPSTASH_REDIS_REST_URL,
    token: process.env.UPSTASH_REDIS_REST_TOKEN,
});

const DEFAULT_CONFIG = {
    eventTitle: "Year-End Dinner 2026",
    theme: "70s / 80s / 90s",
    categories: [
        {
            id: "male",
            title: "👔 Male Best Dressed",
            candidates: [
                { id: "m1", label: "Candidate 1" },
                { id: "m2", label: "Candidate 2" },
                { id: "m3", label: "Candidate 3" }
            ]
        },
        {
            id: "female",
            title: "👗 Female Best Dressed",
            candidates: [
                { id: "f1", label: "Candidate 1" },
                { id: "f2", label: "Candidate 2" },
                { id: "f3", label: "Candidate 3" }
            ]
        }
    ]
};

module.exports = async function handler(req, res) {
    if (req.method === 'GET') {
        try {
            let config = await redis.get('poll_config');
            if (!config) {
                await redis.set('poll_config', JSON.stringify(DEFAULT_CONFIG));
                config = DEFAULT_CONFIG;
            } else if (typeof config === 'string') {
                config = JSON.parse(config);
            }

            // Migrate old format (had "question" + "options" instead of "categories")
            if (!config.categories) {
                await redis.set('poll_config', JSON.stringify(DEFAULT_CONFIG));
                config = DEFAULT_CONFIG;
            }

            return res.status(200).json(config);
        } catch (error) {
            console.error('Error fetching config:', error);
            return res.status(500).json({ error: 'Failed to fetch config' });
        }
    }

    if (req.method === 'POST') {
        let body = req.body;
        if (typeof body === 'string') {
            try { body = JSON.parse(body); } catch (e) {
                return res.status(400).json({ error: 'Invalid JSON body.' });
            }
        }

        const { eventTitle, theme, categories } = body;

        if (!eventTitle || !eventTitle.trim()) {
            return res.status(400).json({ error: 'Event title is required.' });
        }

        if (!categories || !Array.isArray(categories) || categories.length < 1) {
            return res.status(400).json({ error: 'At least 1 category is required.' });
        }

        // Validate each category
        for (const cat of categories) {
            if (!cat.id || !cat.title || !cat.id.trim() || !cat.title.trim()) {
                return res.status(400).json({ error: 'Each category must have an id and title.' });
            }
            if (!cat.candidates || !Array.isArray(cat.candidates) || cat.candidates.length < 2) {
                return res.status(400).json({ error: `Category "${cat.title}" must have at least 2 candidates.` });
            }
            for (const cand of cat.candidates) {
                if (!cand.id || !cand.label || !cand.id.trim() || !cand.label.trim()) {
                    return res.status(400).json({ error: 'Each candidate must have an id and label.' });
                }
                // image is optional - validate it's a string if provided
                if (cand.image !== undefined && cand.image !== null && typeof cand.image !== 'string') {
                    return res.status(400).json({ error: 'Candidate image must be a URL string.' });
                }
            }
        }

        try {
            const config = {
                eventTitle: eventTitle.trim(),
                theme: (theme || '').trim(),
                categories
            };
            await redis.set('poll_config', JSON.stringify(config));

            // If photosOnly flag is set, skip vote reset
            if (body.photosOnly) {
                return res.status(200).json({ success: true, config });
            }

            // Reset votes for all categories
            const votes = {};
            for (const cat of categories) {
                votes[cat.id] = {};
                for (const cand of cat.candidates) {
                    votes[cat.id][cand.id] = 0;
                }
            }
            await redis.set('votes', JSON.stringify(votes));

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

            // Reset all category statuses to closed so the live results screen is
            // blank (voting-not-started) after saving a new config / resetting.
            await redis.set('poll_category_status', JSON.stringify({}));

            return res.status(200).json({ success: true, config });
        } catch (error) {
            console.error('Error saving config:', error);
            return res.status(500).json({ error: 'Failed to save config' });
        }
    }

    return res.status(405).json({ error: 'Method not allowed' });
};
