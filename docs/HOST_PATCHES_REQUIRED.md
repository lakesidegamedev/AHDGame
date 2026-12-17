# Host patches required

Before routing traffic to a release with readiness support, update the reverse proxy health check and deployment probe to request `/api/health/ready` and accept only HTTP 200 with `status` equal to `ready`. Update the deployment probe response validator and plan labels along with its request path. Keep `/api/health` for liveness checks. A degraded turn heartbeat remains ready and should be monitored separately.

Set `CRON_OWNER` explicitly to `worker`, `web`, or `none` on every production process before rollout. The worker must use `worker`; all web instances must use the same deployment ownership setting. Only one process should own a `web` schedule.
