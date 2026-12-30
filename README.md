# Workday & Greenhouse Jobs Scraper and Tracker

Track new, changed and closed jobs on public Workday, Greenhouse, Lever, Ashby and five other supported ATS platforms. Export job listings and company hiring signals as CSV or JSON. A custom careers site needs a detectable link to a supported board.

## Did the hiring mix change?

A company can have 11 openings both weeks and still shift from engineering to sales. [Try the fictional example](https://github.com/spinodehong-web/apify-b2b-intelligence-starter#how-to-track-hiring-trends-by-company) or [preview the Greenhouse setup](https://apify.com/spinodehong/company-hiring-signals-ats/examples/track-greenhouse-hiring-trends-by-company) for free.

The preview limits the Jobs view to one open posting. For the board total and top five department labels, open Company hiring summaries. Compare complete checks only. A label outside the top five has an unknown count. Two live checks with one billable row each cost $0.008 in job fees plus start charges.

## Did a job close or did a page fail?

To track Workday hiring trends, compare complete checks. In our [offline test with 25 fictional postings](https://github.com/spinodehong-web/company-hiring-signals-ats/blob/cf004c470f1377b0efdfec81fe265a89bee4baf3/test/pagination.test.js#L247-L277), page two failed after 20 results. The tracker kept the previous 25 and marked none closed. When all 25 returned, none appeared new. A later complete check with 24 flagged one missing ID. Verify the application page before reporting a closure.

For Workday, replace both starter entries with one supported public Workday careers URL. Turn on `trackChanges` and `includeClosedJobs` and reuse the same snapshot store. In `RUN_SUMMARY`, check for board status `ok` and `limitReached` set to `false`. Skip `fetch-failed` boards. Compare `openJobs` and `topDepartmentGroups` in `COMPANY_SUMMARIES`. Workday groups are inferred from job titles. Opening counts do not measure hires.

[Try three fictional examples and the offline demo](https://github.com/spinodehong-web/apify-b2b-intelligence-starter#did-the-job-really-close) without starting an Actor. To check export fields, [preview a Greenhouse board](https://apify.com/spinodehong/company-hiring-signals-ats/examples/preview-greenhouse-jobs-for-google-sheets). That preview caps output at ten jobs and turns tracking off.

Live runs are billed separately. Ten billable job rows cost $0.04 plus the Actor start charge at the [current price](https://apify.com/spinodehong/company-hiring-signals-ats/pricing).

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

For a small first check, use the input below. It skips domain discovery and returns up to one open job per board. Tracking is off. The table above lists API defaults for omitted options. Two billable rows cost $0.008 plus the start charge.

```json
{
  "companies": ["greenhouse:stripe", "lever:palantir"],
  "trackChanges": false,
  "includeClosedJobs": false,
  "outputCompanySummaries": false,
  "includeDescription": false,
  "maxJobsPerCompany": 1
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
