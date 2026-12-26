# Company Hiring Signals: Jobs & Changes from Greenhouse, Lever, Ashby, Workday

Turn any **company domain, careers page or ATS board URL** into live, normalized job postings **plus hiring signals**: which jobs are **new, changed or closed since your last run**, how fast a company is posting, which departments it is hiring for, remote share, salary ranges and in-demand skills.

Built for B2B sales teams, recruiters, investors and job boards that track a watchlist of companies. It reads the **public job-board endpoints that each ATS publishes for career pages**, so it needs **no login, no cookies and no paid proxies**.

## Why use this instead of a job database or a $99+/month intent tool

- **Live, not stale.** Jobs are fetched from the company's own board at run time.
- **Change feed built in.** Schedule it daily or weekly. Each job is tagged `baseline`, `new`, `changed`, `unchanged` or `closed`, so you only act on what moved.
- **Company-level signals.** One summary row per company: open jobs vs last run, jobs posted in the last 7 and 30 days, median job age, remote share, top departments, seniority mix, top skills and salary coverage.
- **Just give a domain.** `stripe.com`, `notion.so` or `ramp.com` is enough. The Actor finds the careers page, detects the ATS and picks the main board.
- **Normalized across 9 ATS platforms.** Greenhouse, Lever, Ashby, Workday, Workable, SmartRecruiters, Recruitee, Personio and Teamtailor all map to the same fields.

## Input

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `companies` | array | prefilled | Domains (`stripe.com`), careers URLs, ATS board URLs, or explicit tokens such as `greenhouse:stripe` |
| `trackChanges` | boolean | `true` | Compare with the previous run and tag new, changed and closed jobs |
| `includeClosedJobs` | boolean | `true` | Output rows for jobs that disappeared since the last run (not charged) |
| `outputCompanySummaries` | boolean | `true` | One hiring-signal summary per company |
| `includeDescription` | boolean | `true` | Include plain-text descriptions (also used for salary and skill extraction) |
| `titleKeywords` | array | `[]` | Keep only jobs whose title contains one of these keywords |
| `departmentGroups` | array | `[]` | Keep only normalized department groups, e.g. `Engineering`, `Sales` |
| `remoteOnly` | boolean | `false` | Keep only remote jobs |
| `postedWithinDays` | integer | `0` | Keep only jobs posted in the last N days |
| `maxJobsPerCompany` | integer | `0` | Cap rows per company (0 = no limit) |
| `snapshotStoreName` | string | `company-hiring-signals-snapshots` | Named key-value store holding the previous snapshot of each board |

Example:

```json
{
  "companies": ["stripe.com", "https://jobs.lever.co/palantir", "https://jobs.ashbyhq.com/openai", "notion.so", "ramp.com"]
}
```

## Output

### Jobs (default dataset)

```json
{
  "companyName": "OpenAI",
  "companyKey": "ashby:openai",
  "ats": "ashby",
  "jobId": "a20b7fc6-6f01-4618-ba35-37b40083f93e",
  "title": "Software Engineer, Caching Infrastructure",
  "department": "Applied AI",
  "departmentGroup": "Engineering",
  "seniority": "mid",
  "location": "San Francisco",
  "country": "United States",
  "employmentType": "full-time",
  "postedAt": "2025-07-18T18:05:35.342Z",
  "daysSincePosted": 525.8,
  "salaryMin": 230000,
  "salaryMax": 385000,
  "salaryCurrency": "USD",
  "salaryPeriod": "year",
  "salaryText": "$230K - $385K",
  "salarySource": "ats",
  "skills": ["Kubernetes"],
  "jobUrl": "https://jobs.ashbyhq.com/openai/a20b7fc6-6f01-4618-ba35-37b40083f93e",
  "changeType": "unchanged"
}
```

### Company hiring summaries (`COMPANY_SUMMARIES` record and `company-summaries` dataset)

```json
{
  "companyName": "Stripe",
  "ats": "greenhouse",
  "detectionMethod": "slug-probe",
  "openJobs": 721,
  "previousOpenJobs": 721,
  "openJobsChange": 0,
  "newJobsSinceLastRun": 0,
  "closedJobsSinceLastRun": 0,
  "postedLast7Days": 19,
  "postedLast30Days": 146,
  "medianJobAgeDays": 63.8,
  "remoteSharePct": 15.1,
  "topDepartmentGroups": [{ "name": "Engineering", "count": 211 }, { "name": "Sales", "count": 158 }]
}
```

`RUN_SUMMARY` in the default key-value store lists, for every input, which ATS was detected and how, or why a company could not be resolved.

## Use cases

- **Sales triggers:** find target accounts that just opened roles in Sales, Engineering or Security, and reach out while the team is growing.
- **Recruiting and sourcing:** watch competitors' boards and see new openings the day they appear.
- **Investment and market research:** track hiring velocity and department mix across a portfolio.
- **Job boards and aggregators:** pull fresh, deduplicated postings straight from employer boards.
- **Compensation benchmarking:** collect posted salary ranges across companies (structured where the ATS provides them, parsed from descriptions otherwise).

## Pricing

Pay per job result. Company summaries, closed-job rows and failed lookups are free. See the pricing section on this page.

## Limits

- Only public boards on the 9 supported ATS platforms are covered. Companies with a fully custom careers site and no detectable ATS link are reported as `not-found`.
- Some Workday tenants put a Cloudflare bot challenge in front of their board. Those boards are skipped with a clear message. The Actor does not try to bypass bot challenges.
- Salary and skill fields are only filled when the posting publishes them.
- Workday boards with descriptions turned on are slower, because each job detail is fetched separately (about 1,160 jobs in roughly 3 minutes in local tests).

## Data and compliance

The Actor collects public job postings published by employers. It does not collect personal contact details, and it does not log in to any site.
