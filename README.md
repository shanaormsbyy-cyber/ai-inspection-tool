# AI Property Inspection Tool

An AI-powered property inspection system that integrates Breezeway, Slack, and Claude Vision to automatically analyze cleaning photos and alert your team to quality issues.

## Architecture Overview

```
                      ┌─────────────────────────────────────────────┐
                      │               Breezeway                      │
                      │  (Cleaner submits checklist with photos)      │
                      └──────────────────┬──────────────────────────┘
                                         │ Webhook POST
                                         ▼
┌─────────────────────────────────────────────────────────────────────┐
│                    AI Inspection Tool (Node.js)                      │
│                                                                      │
│  ┌─────────────┐    ┌─────────────┐    ┌──────────────────────────┐ │
│  │  Express     │    │  Bull Queue  │    │  Photo Processor Worker  │ │
│  │  Webhooks   │───▶│  (Redis)    │───▶│  1. Download photo       │ │
│  │  REST API   │    │             │    │  2. Lookup standards      │ │
│  │  Dashboard  │    │  Concurrency│    │  3. Claude Vision AI     │ │
│  └─────────────┘    │  = 3 workers│    │  4. Save results (PG)    │ │
│                     └─────────────┘    │  5. Slack alert          │ │
│                                        └──────────────────────────┘ │
│  ┌──────────────────┐    ┌────────────────────────────────────────┐ │
│  │  PostgreSQL      │    │              Slack                      │ │
│  │  - properties    │    │  - Fail alerts (Block Kit)             │ │
│  │  - units         │    │  - Pass notifications                  │ │
│  │  - standards     │    │  - Daily digest                        │ │
│  │  - inspections   │    │  - Resolve/Escalate buttons            │ │
│  │  - photos        │    └────────────────────────────────────────┘ │
│  │  - alerts        │                                               │
│  └──────────────────┘                                               │
└─────────────────────────────────────────────────────────────────────┘
                                         │
                                         ▼
                         ┌───────────────────────────┐
                         │   Admin Dashboard          │
                         │   (Vanilla JS SPA)         │
                         │   - Inspection history     │
                         │   - Photo + AI results     │
                         │   - Standards editor       │
                         │   - Cleaner performance    │
                         └───────────────────────────┘
```

---

## Prerequisites

- **Node.js** 18+ (or Docker)
- **PostgreSQL** 15+
- **Redis** 7+
- **Anthropic API key** ([console.anthropic.com](https://console.anthropic.com/))
- **Breezeway account** with API access
- **Slack workspace** with a bot app

---

## Quick Start (Docker Compose)

```bash
# 1. Clone the repository
cd C:\Users\dener\ai-inspection-tool

# 2. Create your .env file
cp .env.example .env

# 3. Edit .env and fill in your API keys:
#    - ANTHROPIC_API_KEY
#    - BREEZEWAY_API_KEY + BREEZEWAY_WEBHOOK_SECRET
#    - SLACK_BOT_TOKEN
#    - API_KEY (choose a strong random string)

# 4. Start all services
docker-compose up -d

# 5. Run the database migration
docker-compose exec app npm run migrate

# 6. Open the dashboard
# http://localhost:3000
# Enter your API_KEY when prompted
```

---

## Manual Setup (Without Docker)

### 1. Install Dependencies

```bash
cd C:\Users\dener\ai-inspection-tool
npm install
```

### 2. Configure Environment

```bash
cp .env.example .env
# Edit .env with your actual values
```

### 3. Start PostgreSQL and Redis

Make sure PostgreSQL and Redis are running locally, or update the connection settings in `.env`.

### 4. Run Database Migration

```bash
npm run migrate
```

### 5. Start the Application

```bash
# Development (with auto-reload)
npm run dev

# Production
npm start
```

### 6. Open Dashboard

Navigate to `http://localhost:3000` and enter your `API_KEY`.

---

## Connecting Breezeway Webhooks

### Step 1: Expose Your Server

Your server must be publicly accessible. Options:
- **Production:** Use your actual domain (e.g., `https://inspect.yourcompany.com`)
- **Development:** Use [ngrok](https://ngrok.com): `ngrok http 3000`

### Step 2: Configure Webhook in Breezeway

1. Log in to Breezeway → **Settings** → **Integrations** → **Webhooks**
2. Click **Add Webhook**
3. Set the URL to: `https://your-domain.com/webhooks/breezeway`
4. Select these events:
   - `checklist.submitted`
   - `checklist.photo_added`
   - `checklist.completed`
5. Copy the **Webhook Secret** Breezeway generates
6. Paste it into your `.env` as `BREEZEWAY_WEBHOOK_SECRET`
7. Save and test

### Step 3: Verify

When a cleaner submits a checklist in Breezeway, you should see:
- An inspection record created in the database
- Jobs queued in Redis
- Slack alerts sent for any failed photos

---

## Configuring Property Standards

Standards define what the AI should look for in each photo. Set them up via the dashboard or API.

### Via Dashboard

1. Go to the **Properties & Standards** tab
2. Create a **Property** → Add **Units** → Add **Standards** per unit
3. For each standard, specify:
   - **Task Name**: Must match exactly what Breezeway sends (e.g., `Master Bedroom`, `Bathroom 1`)
   - **Required Description**: The gold standard — what the photo MUST show
   - **Severity**: CRITICAL (send immediate alert) / WARNING / INFO
   - **Towel Count**: If > 0, AI will count and verify towels

### Via API

```bash
# Create a property
curl -X POST http://localhost:3000/properties \
  -H "X-Api-Key: your-api-key" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Ocean View Villas",
    "address": "123 Beach Rd",
    "slack_channel": "#inspection-alerts",
    "global_standards_json": {
      "noPersonalBelongings": true,
      "allLightsOff": true,
      "toiletLidDown": true,
      "trashRemoved": true
    }
  }'

# Create a unit
curl -X POST http://localhost:3000/properties/{propertyId}/units \
  -H "X-Api-Key: your-api-key" \
  -H "Content-Type: application/json" \
  -d '{"name": "Unit 101", "breezeway_unit_id": "bw-unit-123"}'

# Create a standard
curl -X POST http://localhost:3000/standards \
  -H "X-Api-Key: your-api-key" \
  -H "Content-Type: application/json" \
  -d '{
    "unit_id": "uuid-of-unit",
    "task_name": "Master Bedroom",
    "required_description": "Bed must be made with hospital corners, pillows arranged symmetrically, no wrinkles in duvet, nightstands clear",
    "severity": "CRITICAL",
    "towel_count": 0
  }'
```

---

## Setting Up Slack Bot

### Step 1: Create a Slack App

1. Go to [api.slack.com/apps](https://api.slack.com/apps)
2. Click **Create New App** → **From scratch**
3. Name it `AI Inspector` and select your workspace

### Step 2: Configure OAuth Scopes

Under **OAuth & Permissions** → **Bot Token Scopes**, add:
- `chat:write` — Send messages
- `chat:write.public` — Send to public channels without joining
- `chat:update` — Update messages (for marking resolved)
- `files:write` — Upload files if needed

### Step 3: Install the App

1. Click **Install to Workspace** under OAuth & Permissions
2. Copy the **Bot User OAuth Token** (starts with `xoxb-`)
3. Add to `.env` as `SLACK_BOT_TOKEN`

### Step 4: Enable Interactivity (Optional)

For the Resolve/Escalate buttons to work:
1. Go to **Interactivity & Shortcuts** → Enable Interactivity
2. Set Request URL to: `https://your-domain.com/slack/interactivity`

### Step 5: Copy Signing Secret

Under **Basic Information** → **App Credentials**, copy **Signing Secret** to `SLACK_SIGNING_SECRET`.

### Step 6: Invite Bot to Channels

In Slack, type `/invite @AI Inspector` in each channel you want alerts in.

---

## API Reference

All endpoints (except `/health` and `/webhooks/*`) require authentication:
```
Authorization: Bearer <API_KEY>
# or
X-Api-Key: <API_KEY>
```

### Health

| Method | Path | Description |
|--------|------|-------------|
| GET | `/health` | Server health, DB status, queue stats |

### Webhooks

| Method | Path | Description |
|--------|------|-------------|
| POST | `/webhooks/breezeway` | Receive Breezeway events |

### Properties

| Method | Path | Description |
|--------|------|-------------|
| GET | `/properties` | List all properties |
| POST | `/properties` | Create property |
| GET | `/properties/:id` | Get property with units |
| PUT | `/properties/:id` | Update property |
| DELETE | `/properties/:id` | Delete property |
| GET | `/properties/:id/units` | List units |
| POST | `/properties/:id/units` | Create unit |
| PUT | `/properties/units/:id` | Update unit |
| DELETE | `/properties/units/:id` | Delete unit |

### Standards

| Method | Path | Description |
|--------|------|-------------|
| GET | `/standards` | List standards (filter: unit_id, task_name, active) |
| POST | `/standards` | Create standard |
| GET | `/standards/:id` | Get standard |
| PUT | `/standards/:id` | Update standard |
| DELETE | `/standards/:id` | Delete standard |
| POST | `/standards/upload-reference` | Upload reference image |
| GET | `/standards/task-names` | List unique task names |

### Inspections

| Method | Path | Description |
|--------|------|-------------|
| GET | `/inspections` | List inspections (filter: unit_id, date_from, date_to, pass_fail, cleaner_name) |
| GET | `/inspections/:id` | Get inspection with photos + AI results |
| POST | `/inspections/:id/photos/:photoId/rerun` | Re-run AI analysis |
| GET | `/inspections/stats/cleaners` | Cleaner performance stats |
| GET | `/inspections/stats/properties` | Property-level stats |
| POST | `/inspections/alerts/:id/resolve` | Resolve an alert |
| POST | `/inspections/alerts/:id/escalate` | Escalate an alert |

---

## Adding New AI Checks

The AI checks are defined in `src/services/aiAnalysis.js`. To add new checks:

### 1. Add to the Mandatory Checks Section

Edit `buildSystemPrompt()` and add your check to the numbered list under `## MANDATORY CHECKS`.

### 2. Add Context-Specific Logic

Add a new `if (name.includes('your-room-type'))` block in `buildContextChecks()`:

```javascript
if (name.includes('gym') || name.includes('fitness')) {
  checks.push(
    'GYM CHECKS:',
    '- Equipment: wiped down, properly stored',
    '- Mirrors: spotless',
    '- Floor: swept and mopped'
  );
}
```

### 3. Global Rules

Add new flags to a property's `global_standards_json`:
```json
{
  "requireWelcomeBooklet": true,
  "checkSmartTVRemote": true
}
```

These are automatically included in the AI prompt via `globalRulesList`.

---

## Environment Variables Reference

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `NODE_ENV` | No | `development` | Runtime environment |
| `PORT` | No | `3000` | HTTP port |
| `API_KEY` | Yes | — | API authentication key |
| `DB_HOST` | Yes | `localhost` | PostgreSQL host |
| `DB_PORT` | No | `5432` | PostgreSQL port |
| `DB_NAME` | No | `inspection_tool` | Database name |
| `DB_USER` | No | `postgres` | Database user |
| `DB_PASSWORD` | Yes | — | Database password |
| `DB_SSL` | No | `false` | Enable SSL for DB |
| `REDIS_HOST` | Yes | `localhost` | Redis host |
| `REDIS_PORT` | No | `6379` | Redis port |
| `REDIS_PASSWORD` | No | — | Redis password |
| `ANTHROPIC_API_KEY` | Yes | — | Claude AI API key |
| `ANTHROPIC_MODEL` | No | `claude-sonnet-4-20250514` | Claude model |
| `BREEZEWAY_API_KEY` | Yes | — | Breezeway API key |
| `BREEZEWAY_WEBHOOK_SECRET` | Yes | — | Webhook signature secret |
| `SLACK_BOT_TOKEN` | Yes | — | Slack bot OAuth token |
| `SLACK_DEFAULT_CHANNEL` | No | `#inspection-alerts` | Default fail channel |
| `SLACK_WINS_CHANNEL` | No | `#inspection-wins` | Pass notifications |
| `SLACK_ESCALATION_CHANNEL` | No | `#inspection-escalations` | Escalation channel |
| `S3_BUCKET` | No | — | AWS S3 bucket (optional) |
| `LOCAL_STORAGE_PATH` | No | `./uploads` | Local photo storage |
| `QUEUE_CONCURRENCY` | No | `3` | Parallel AI workers |
| `PASS_THRESHOLD` | No | `70` | Minimum passing score |
| `DAILY_DIGEST_TIME` | No | `0 8 * * *` | Cron for daily digest |
| `LOG_LEVEL` | No | `info` | Winston log level |

---

## License

MIT — Built for LCA Cleaning Services property inspection workflows.
