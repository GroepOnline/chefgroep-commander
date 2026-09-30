# Observability Configuration

This repository supports automated error triage and user behavior analysis via Sentry and PostHog.

## Enable/Disable Observability

Set repository variables to enable/disable observability features:

```bash
# Enable Sentry error triage
gh variable set SENTRY_ENABLED -v "true" -R GroepOnline/chefgroep-commander

# Enable PostHog analysis
gh variable set POSTHOG_ENABLED -v "true" -R GroepOnline/chefgroep-commander

# Disable features
gh variable set SENTRY_ENABLED -v "false" -R GroepOnline/chefgroep-commander
gh variable set POSTHOG_ENABLED -v "false" -R GroepOnline/chefgroep-commander
```

## Required Secrets

For Sentry triage:
- `SENTRY_DSN` - Sentry DSN for error reporting
- `SENTRY_AUTH_TOKEN` - Sentry auth token for API access
- `SENTRY_ORG` - Sentry organization slug
- `SENTRY_PROJECT` - Sentry project slug

For PostHog analysis:
- `POSTHOG_API_KEY` - PostHog project API key
- `POSTHOG_HOST` - PostHog instance URL (optional, defaults to app.posthog.com)

## GitHub Actions Workflows

### Sentry Error Triage
- Schedule: Every 6 hours
- Workflow: `.github/workflows/sentry-triage.yml`
- Requires: `SENTRY_ENABLED=true`
- Function: Fetches errors, creates GitHub issues for critical errors

### PostHog Analysis
- Schedule: Daily
- Workflow: `.github/workflows/posthog-analysis.yml`
- Requires: `POSTHOG_ENABLED=true`
- Function: Analyzes user behavior, creates UX improvement issues

## Auto-Triage Behavior

### Critical Errors
- Create GitHub issue immediately
- Tag with `priority:immediate` and `severity:critical`
- Escalate to team

### High Severity Errors
- Create GitHub issue
- Tag with `priority:high` and `severity:high`
- Schedule for next sprint

### Medium/Low Severity Errors
- Aggregate similar errors
- Create weekly summary issue
- Tag with `priority:medium` or `priority:low`

## PostHog Analysis

### User Behavior Patterns
- Most used features
- Abandoned flows (>50% dropoff)
- Error patterns in user journeys
- Performance bottlenecks

### UX Improvements
- Identify high-dropoff flows
- Suggest UX improvements
- Create issues for systematic fixes
