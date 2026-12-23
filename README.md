# ReBuild
Intelligent Construction Resource Management and Optimization Platform for reducing material waste and improving resource allocation across construction projects.

## Local graduation demo

The verified Windows startup commands and walkthrough are in the [Graduation Demo Guide](docs/GRADUATION-DEMO-GUIDE.md). The isolated local PostgreSQL database contains synthetic projects, inventory, BOQs, scoped role accounts and completed purchase and transfer demonstrations. The purchase order is received (120 each; 118 usable, 1 damaged, 1 quarantined) and its linked demand is 118/120. The existing completed transfer has no linked MaterialDemand. Tower synthetic requested-demand history is ESTIMATED from eight weekly samples; Commercial remains INSUFFICIENT_DATA. Flutter companion implementation and current acceptance limits are documented with the demo guide. See [Demo Data Verification](docs/DEMO-DATA-VERIFICATION.md) for database evidence and QA limitations.

## Integration V2 acceptance

Jana and Sally can follow the [local setup and QA instructions](docs/integration-v2-status.md). Build the backend before the browser suite because it starts the compiled NestJS server. From `apps/web`, run `npm run test:e2e:browser` with the allowlisted disposable Docker database running. Use the local ignored QA configuration only. The runner verifies the database and migration state before creating synthetic records. Each run keeps its fixtures in the disposable browser database and saves local traces under `.qa-artifacts`. Treat traces as sensitive because they can contain session data.

Production requires a separate database and credentials, reviewed migrations, HTTPS for geolocation and camera access, a configured routing provider, and push credentials for external notification delivery. The QA routing fixture and simulated location are test inputs only.

## Feature guides

- [Intelligent material matching](docs/features/intelligent-material-matching.md)
- [Reservation transfer logistics and browser demo](docs/features/reservation-transfer-logistics.md)
- [Shared notifications](docs/features/notifications.md)
- [Damage & Waste Management and isolated QA](docs/features/damage-waste-management.md)
- [QR & Barcode Traceability and isolated QA](docs/features/qr-barcode-traceability.md)
- [Integration V2 setup, QA safety, API map, and current acceptance status](docs/integration-v2-status.md)
