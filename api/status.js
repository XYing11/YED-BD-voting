const { Redis } = require('@upstash/redis');

const redis = new Redis({
    url: process.env.UPSTASH_REDIS_REST_URL,
    token: process.env.UPSTASH_REDIS_REST_TOKEN,
});

module.exports = async function handler(req, res) {
    if (req.method === 'GET') {
        try {
            // Return per-category status
            let categoryStatus = await redis.get('poll_category_status');
            if (!categoryStatus) {
                categoryStatus = {}; // Empty means all closed by default
            } else if (typeof categoryStatus === 'string') {
                categoryStatus = JSON.parse(categoryStatus);
            }

            return res.status(200).json({ categories: categoryStatus });
        } catch (error) {
            console.error('Error fetching poll status:', error);
            return res.status(500).json({ error: 'Failed to fetch status' });
        }
    }

    if (req.method === 'POST') {
        let body = req.body;
        if (typeof body === 'string') {
            try { body = JSON.parse(body); } catch (e) {
                return res.status(400).json({ error: 'Invalid JSON body.' });
            }
        }

        const { category, status } = body;

        if (!category || !category.trim()) {
            return res.status(400).json({ error: 'Category is required.' });
        }

        if (!status || !['open', 'closed', 'ended', 'preview'].includes(status)) {
            return res.status(400).json({ error: 'Invalid status. Use "open", "closed", "ended", or "preview".' });
        }

        try {
            let categoryStatus = await redis.get('poll_category_status');
            if (!categoryStatus) {
                categoryStatus = {};
            } else if (typeof categoryStatus === 'string') {
                categoryStatus = JSON.parse(categoryStatus);
            }

            categoryStatus[category] = status;
            await redis.set('poll_category_status', JSON.stringify(categoryStatus));

            return res.status(200).json({ success: true, categories: categoryStatus });
        } catch (error) {
            console.error('Error setting poll status:', error);
            return res.status(500).json({ error: 'Failed to update status' });
        }
    }

    return res.status(405).json({ error: 'Method not allowed' });
};
