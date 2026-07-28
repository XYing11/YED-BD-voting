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

module.exports = async function handler(req, res) {
    if (req.method !== 'GET') {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    try {
        const cookies = parseCookies(req.headers.cookie);
        const currentVersion = (parseInt(await redis.get('poll_version')) || 0).toString();

        // Check vote status for each category
        const voted = {};

        for (const [key, value] of Object.entries(cookies)) {
            if (key.startsWith('voted_version_')) {
                const category = key.replace('voted_version_', '');
                if (value === currentVersion && cookies[`voted_${category}`]) {
                    try {
                        voted[category] = JSON.parse(decodeURIComponent(cookies[`voted_${category}`]));
                    } catch (e) {
                        // Legacy single-vote format
                        voted[category] = cookies[`voted_${category}`];
                    }
                }
            }
        }

        return res.status(200).json({ voted });
    } catch (error) {
        console.error('Error checking vote status:', error);
        return res.status(200).json({ voted: {} });
    }
};
