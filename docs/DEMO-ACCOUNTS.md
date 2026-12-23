# ReBuild Demo Accounts

These are synthetic accounts for the isolated local graduation demo. Passwords are stored only in the ignored `apps/backend/.env.demo-users.json`; this document and tracked source intentionally contain no passwords. Do not use these accounts on a public deployment or shared database.

| Account | Email | Role |
|---|---|---|
| Jana | `jana@rebuild.demo` | Demo Administrator |
| Sally | `sally@rebuild.demo` | Demo Administrator |
Both administrator accounts remain unchanged. `seed-demo.ts` reads local credentials only if an administrator is missing; existing accounts do not require the file and their password hashes, membership, role permissions, and scope assignments are preserved. Six separate synthetic operational accounts are provisioned with project-scoped or single-purpose company-scoped roles. Their emails and permission scopes are listed in `GRADUATION-DEMO-GUIDE.md`; operational passwords are stored only in ignored `apps/backend/.env.demo-users.json`. The file must never be tracked or shared.

## Verified local setup

The local dedicated PostgreSQL 17 container is `rebuild-demo`; its database is `rebuild_demo`, published only at `127.0.0.1:55432`. The ignored `apps/backend/.env` contains the database connection and a local JWT secret. Do not copy it into Git or share its contents.

After starting Docker Desktop, start only the existing demo database container:

```powershell
docker start rebuild-demo
```

Start OSRM and the backend in one PowerShell terminal:

```powershell
Set-Location 'C:\Users\A\Desktop\ReBuild\.final-graduation-readiness\apps\backend'
.\tools\start-demo-osrm.ps1
$env:PORT = '3004'
npm.cmd run start:dev
```

In a second terminal:

```powershell
Set-Location 'C:\Users\A\Desktop\ReBuild\.final-graduation-readiness\apps\web'
$env:VITE_API_PROXY_TARGET = 'http://127.0.0.1:3004'
npm.cmd run dev -- --host 127.0.0.1 --port 5176 --strictPort
```

Open <http://127.0.0.1:5176/>. Keep all services bound to loopback. The verified database has one company, eight users, nine roles, three projects, five sites, three warehouses, fifteen materials, five suppliers, five BOQs, twelve material requests, twenty material demands and one completed purchase order plus one completed transfer. Exact receipt and stock quantities are in `DEMO-DATA-VERIFICATION.md`.

Sixteen migrations are already applied. Do not rerun migrations or seeds as part of routine startup. The local database also contains a site-scoped Renovation Site 1 inventory location used by the purchase receipt.

## Fresh demo database only

If Sally prepares a separate disposable local database, verify its container, target URL, role, and schema before using any fixtures. Current demo seed scripts are explicitly guarded to `127.0.0.1:55432/rebuild_demo` and will refuse a different target; do not weaken those guards or point Sally's environment at Jana's database. Review and adapt the allowlist for a distinct container and database before running seeds.

For a new disposable instance, the standard initial schema commands from `apps/backend` are:

```powershell
npm.cmd exec -- prisma migrate deploy --config prisma7.config.ts
npm.cmd exec -- prisma generate --config prisma7.config.ts
npm.cmd exec -- prisma db seed --config prisma7.config.ts
npm.cmd exec -- tsx prisma/seed-demo.ts
```

The base demo seed creates the permission catalog. `prisma/seed-demo.ts` creates only missing administrators from the ignored `.env.demo-users.json`; on reruns it preserves existing password hashes, memberships, role permissions, and scope assignments. It refuses database URLs outside `rebuild_demo` on `127.0.0.1:55432` with PostgreSQL role `rebuild`. The graduation fixtures create projects, operational users, inventory, BOQs and workflows. Review their code and safety guards before adapting them to a separate instance.

There is no demo reset command. Do not drop, truncate or recreate a database containing records you need to preserve. Keep any generated secrets in the ignored `.env` file and rotate the published demo passwords before using this setup outside a private local demonstration.
