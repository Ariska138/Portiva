# Portiva implementation plan

## 1. Local ownership

Bootstrap the first administrator once, then close registration. Use local sessions and document recovery. Keep project authorization and scoped API tokens independent of the dashboard login.

Check that a fresh instance works without Clerk or external identity services. Reject a second bootstrap, expired sessions and anonymous admin requests.

## 2. Remove commercial flows

Remove payment callbacks, top-ups, balances, plans, expenses and finance from routes, UI, background jobs, configuration and fresh database setup. Remove billing-driven suspension. Keep operational safeguards such as query timeouts, upload limits and disk warnings.

Check that no payment credentials are required and that background jobs never suspend a project for missing credit.

## 3. Project isolation

Keep PostgreSQL provisioning, SQL and table editing, private file storage and credential rotation. Document a server-side connection from a deployed app. Defer MCP, realtime, SSH tunnels and provider-specific automation.

Create projects A and B. Verify A cannot query B or read its files. Rotate A's credentials and verify old credentials fail while B still works.

## 4. Reproducible self-hosting

Provide Docker Compose with persistent volumes, health checks and a documented upgrade path. Start with local backups. Make remote backup destinations optional.

Restart with existing volumes, then restore onto an empty host. Compare rows, file checksums and access permissions. Document encryption key recovery and test failure with a missing key.
