const { put, del } = require('@vercel/blob');

module.exports = async function handler(req, res) {
    if (req.method === 'PUT') {
        let body = req.body;
        if (typeof body === 'string') {
            try { body = JSON.parse(body); } catch (e) {
                return res.status(400).json({ error: 'Invalid JSON' });
            }
        }

        const { filename, data } = body;
        if (!filename || !data) {
            return res.status(400).json({ error: 'filename and data (base64) are required' });
        }

        try {
            // data is base64 encoded image
            const buffer = Buffer.from(data, 'base64');
            const blob = await put(`candidates/${filename}`, buffer, {
                access: 'public',
                addRandomSuffix: true,
                contentType: body.contentType || 'image/jpeg',
            });

            return res.status(200).json({ url: blob.url });
        } catch (error) {
            console.error('Upload error:', error);
            return res.status(500).json({ error: 'Upload failed: ' + error.message });
        }
    }

    if (req.method === 'DELETE') {
        let body = req.body;
        if (typeof body === 'string') {
            try { body = JSON.parse(body); } catch (e) {
                return res.status(400).json({ error: 'Invalid JSON' });
            }
        }

        const { url } = body;
        if (!url) {
            return res.status(400).json({ error: 'url is required' });
        }

        try {
            await del(url);
            return res.status(200).json({ success: true });
        } catch (error) {
            console.error('Delete error:', error);
            return res.status(500).json({ error: 'Delete failed' });
        }
    }

    return res.status(405).json({ error: 'Method not allowed' });
};
