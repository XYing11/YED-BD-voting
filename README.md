# 🗳️ Voting Tool

A simple, real-time voting app deployed on Vercel with Upstash Redis for persistent storage.

## Setup

### 1. Create an Upstash Redis Database (free)

1. Sign up at [upstash.com](https://upstash.com)
2. Create a new Redis database (select the region closest to you)
3. Copy the **REST URL** and **REST Token** from the database details page

### 2. Deploy to Vercel

**Option A: Deploy from GitHub**

1. Push this project to a GitHub repository
2. Go to [vercel.com](https://vercel.com) and sign in
3. Click "Add New Project" → Import your GitHub repo
4. Add environment variables:
   - `UPSTASH_REDIS_REST_URL` = your Upstash REST URL
   - `UPSTASH_REDIS_REST_TOKEN` = your Upstash REST Token
5. Click Deploy

**Option B: Deploy from CLI**

```bash
npm install -g vercel
vercel login
vercel
```

When prompted, add environment variables:
```bash
vercel env add UPSTASH_REDIS_REST_URL
vercel env add UPSTASH_REDIS_REST_TOKEN
```

Then redeploy:
```bash
vercel --prod
```

## Project Structure

```
├── api/
│   ├── vote.js      # POST - submit a vote
│   ├── votes.js     # GET - fetch current votes
│   └── reset.js     # POST - reset all votes
├── public/
│   └── index.html   # Frontend UI
├── vercel.json      # Vercel routing config
└── package.json
```

## API Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/votes` | Get current vote counts |
| POST | `/api/vote` | Submit a vote (`{ "option": "python" }`) |
| POST | `/api/reset` | Reset all votes to zero |

## How Voting & Tie-Breaking Works

This app uses **ranked-choice voting**. In each category, every voter ranks
**all** candidates from favourite to least favourite. Points are awarded by rank
(the top pick is weighted highest), and the candidate with the most total points
is the champion.

When two or more candidates finish with the **same points**, the winner is
decided by this cascade, in order:

1. **Total points** — highest wins.
2. **First-place votes** — most #1 rankings wins.
3. **Head-to-head preference** — among the tied candidates, whoever was ranked
   higher by more voters in direct match-ups wins. (For every voter and every
   pair of tied candidates, the one ranked higher scores a point; highest total
   wins.)
4. **Earliest first #1 vote** — final fallback if the head-to-head is also an
   exact tie.

> Note: an earlier version used "total ballot appearances" as tie-breaker #3,
> but because every voter ranks every candidate, that value is always equal and
> never resolved anything. It has been replaced with the head-to-head rule above.

To support the head-to-head rule, each voter's ballot is stored per category in
Redis (`all_ballots:<pollVersion>:<category>`), keyed by a stable `voter_id`
cookie so re-voting overwrites the same ballot rather than adding a duplicate.

## Customization

To change the poll question or options, edit:
- `public/index.html` — update the question text and option elements
- `api/vote.js` — update the `VALID_OPTIONS` array
- `api/votes.js` and `api/reset.js` — update the `DEFAULT_VOTES` object
