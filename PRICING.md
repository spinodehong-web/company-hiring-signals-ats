# Recommended monetization (set in Apify Console > Actor > Publication > Monetization)

Model: PAY_PER_EVENT

| Event | Price (FREE tier) | Charged when |
| --- | --- | --- |
| `job-result` (primary) | $0.004 per job = **$4.00 / 1,000 jobs** | Each open job row pushed to the default dataset (`Actor.pushData(row, 'job-result')` in src/main.js) |
| Actor start (synthetic) | platform default | Per run start |

Not charged: company summary rows (named dataset), closed-job rows, companies that could not be resolved.

Optional tiered prices: BRONZE $0.0036, SILVER $0.0032, GOLD $0.0028 per job.

## Rationale (Apify Store API, 2026-12-26)
- Live career-site ATS scrapers cluster at $1.50-$4.00 per 1,000 jobs: memo23/career-site-ats-jobs-api $4.00, bovi/greenhouse-lever-ashby-job-scraper $1.50, yugenox/ats-jobs-search $2.00, zinin/careers-page-scraper $1.99, bytepulselabs/greenhouse-job-scraper $2.00.
- The category leader fantastic-jobs/career-site-job-listing-api charges $12.00 / 1,000 but sells a pre-indexed database enriched with AI and LinkedIn company data. That is a different product, so a new live-board Actor should not price against it.
- $4.00 / 1,000 matches the top of the live-board cluster. The change tracking, company summaries, domain auto-detection and salary/skill normalization justify not going lower. Revisit after the first reviews. A move to $5-$6 is reasonable if users value the change feed.

Profit formula (Apify docs): profit = 0.8 x revenue - platform costs. Runs use plain HTTP with no proxy, so platform cost per 1,000 jobs is small.
