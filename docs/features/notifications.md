# ReBuild notifications

The Notifications module stores deduplicated per-user events and serves the shared notification bell. Transfer logistics and its dynamic approval adapter are the first producers. The module has authenticated inbox, read-state and device subscription endpoints.

A producer verifies the resource's tenant and permissions inside its transaction, derives recipients from authorized scopes or domain assignments, then calls `NotificationsService.enqueue`. Supply a stable event key for each transition and a typed resource reference. Never accept a recipient or a navigation URL from the client. Extend the known resource and event mapping when a new feature joins the system. The feature endpoint remains the authority for navigation and access.

Web Push activation and real-device delivery testing are deferred until final mobile and deployment integration. In-app notices remain available. The optional worker, security controls, and configuration support are retained. See the [logistics guide](reservation-transfer-logistics.md#shared-notifications-and-web-push) for deployment setup.
