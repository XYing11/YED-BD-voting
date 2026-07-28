# 🏆 Ranking Tool

A real-time ranked voting app for event awards (e.g., Best Dress contests). Deployed on Vercel with Upstash Redis for persistent storage.

Voters rank all candidates in each category. Points are awarded based on ranking position, with cascading tie-breakers to determine winners.

## Setup

### 1. Create an Upstash Redis Database (free)

1. Sign up at [upstash.com](https://upstash.com)
2. Create a new Redis database (select the region closest to you)
3. Copy the **REST URL** and **REST Token** from the database details page

### 2. Deploy to Vercel

**Option A: Deploy from GitHub**

1. Push this project to a new GitHub repository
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
│   ├── config.js    # GET/POST - poll configuration (categories, candidates)
│   ├── vote.js      # POST - submit a ranked vote
│   ├── votes.js     # GET - fetch current rankings and champions
│   ├── reset.js     # POST - reset all votes
│   ├── status.js    # GET/POST - per-category voting status (open/closed/ended)
│   └── check.js     # GET - check if user has already voted
├── public/
│   ├── index.html   # Voter UI (drag-to-rank interface)
│   ├── admin.html   # Admin panel (configure poll, control voting)
│   └── live.html    # Live results display (for projection)
├── vercel.json      # Vercel routing config
└── package.json
```

## API Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/config` | Get poll configuration |
| POST | `/api/config` | Update poll configuration (resets votes) |
| POST | `/api/vote` | Submit a ranked vote for a category |
| GET | `/api/votes` | Get current rankings, champions, and tie-breaker data |
| POST | `/api/reset` | Reset all votes to zero |
| GET/POST | `/api/status` | Get or set per-category voting status |
| GET | `/api/check` | Check current user's vote status |

## How Scoring Works

- Voters must rank **all** candidates in a category
- Points awarded by position: 1st gets `N×2`, 2nd gets `N`, rest descend from `N-2`
- **Tie-breakers** (in order): Total points → Most #1 votes → Most ballot appearances → Earliest first #1 vote

## Customization

Edit poll settings via the admin panel (`/admin.html`) — no code changes needed. You can configure:
- Event title and theme
- Categories (e.g., Male Best Dress, Female Best Dress)
- Candidates per category
