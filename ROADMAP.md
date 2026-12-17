# Portiva v2 release checks

The development branch covers local owner setup, PostgreSQL provisioning, SQL and table editing, private files, token rotation, local encrypted backup and recovery. Basic status includes database size, app uptime, free backup space and a database health check.

The scope excludes hosted signup, billing, subscriptions, payment gateways, commercial quotas, third-party identity services, MCP, realtime and SSH tunnel automation. The v1.0.0 tag retains the previous implementation.

Before a production release

- Build and start Compose on a clean Docker host. Restart both services and verify volume persistence.
- Rehearse backup export and restore using the documented Compose commands and compare checksums.
- Verify the deployment's TLS, private network, connection limits and storage capacity.
- Review resource limits for large SQL results and simultaneous uploads. This build assumes trusted project owners.
- Validate a migration separately for each V1 application that needs one. No automatic V1 conversion is supplied.
