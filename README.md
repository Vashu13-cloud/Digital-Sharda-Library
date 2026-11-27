# Sharda Library Management System (RC.8 – Email OTP)

Full-stack library seat, student, fee, booking, and backup management portal powered by a zero-framework Node.js HTTP backend, Supabase PostgreSQL storage, and SMTP/MSG91 OTP password recovery.

## Requirements
- Node.js 20 or newer
- A Supabase PostgreSQL database (for production)
- SMTP credentials (default `OTP_CHANNEL=email`, e.g. Gmail App Password) or MSG91 credentials (`OTP_CHANNEL=sms`)
- A **single persistent Node.js host** (sessions, OTP codes, and rate limits are stored in memory; do not deploy to serverless platforms like Vercel or scale horizontally to multiple instances)

## Quick Start (Local)
1. Install dependencies:
   ```bash
   npm ci
   ```
2. Copy `.env.example` to `.env` and fill in your values (never commit or share `.env`).
3. If using Supabase, run `migrations/000_core_schema.sql` and `migrations/001_server_extensions.sql` in the Supabase SQL Editor, then verify the schema:
   ```bash
   npm run check:schema
   ```
4. Start the server:
   ```bash
   npm start
   ```
5. Check `http://127.0.0.1:3000/api/health` to confirm `ok: true`, `database`, and `otpChannel`.

## Verification Commands
- Syntax checks: `npm run check:syntax`
- Isolated API, schema & production-guard tests: `npm test` (or `npm run test:api`)
- Read-only Supabase schema & RLS check: `npm run check:schema`

See [BACKEND_SETUP.md](BACKEND_SETUP.md) for detailed database, OTP, backup, and deployment instructions, and [RELEASE_NOTES_RC8.md](RELEASE_NOTES_RC8.md) for RC.8 changes.
