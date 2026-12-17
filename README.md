# Portiva

**Self-hosted PostgreSQL and file storage for your projects.**

Run Portiva on infrastructure you control. Deploy your app on Vercel, Netlify, or your own server. Connect its server-side code to a project database and file storage with separate credentials for each project.

## First release goals

1. Start a private instance and create a local administrator without a cloud account.
2. Create a project with an isolated PostgreSQL role and database. Inspect tables and run SQL.
3. Upload and retrieve private files within the project. Rotate credentials independently.
4. Back up and restore a project on a fresh instance, including its files and access settings.

One installation serves one owner or trusted team. Public signup, subscriptions, usage billing and payment processing are outside the product scope.

## Status

Portiva is under development. These goals describe the intended release. See the [implementation plan](ROADMAP.md) for milestones and acceptance checks.

The source snapshot comes from pg-portal commit 3833692. It still depends on Clerk and includes SaaS features. The inherited documentation and scripts describe the previous service. Use an isolated development environment and fresh credentials. Never point this build at a production registry.
