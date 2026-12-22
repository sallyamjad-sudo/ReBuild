# ReBuild Demo Accounts

These accounts are for isolated local development and graduation project demonstrations only.

## Jana
Email: jana@rebuild.demo
Password: RebuildDemo2026!

## Sally
Email: sally@rebuild.demo
Password: SallyDemo2026!

Both accounts have company-level demo administrator permissions.

## Setup

Create a local PostgreSQL database named rebuild_demo.
Configure DATABASE_URL and JWT_SECRET in the backend .env file.

From apps/backend, run:

    npm ci
    npx prisma migrate deploy --config prisma7.config.ts
    npx prisma generate --config prisma7.config.ts
    npx prisma db seed --config prisma7.config.ts
    npx tsx prisma/seed-demo.ts
    npm run start:dev

From apps/web, run:

    npm ci
    npm run dev

Open http://localhost:5173

Never use these public demo credentials in production.
Running the demo seed restores the documented demo passwords.
