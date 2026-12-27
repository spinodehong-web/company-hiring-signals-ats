// Company Hiring Signals: live jobs + hiring-signal deltas from public ATS job boards.
// Uses only public, unauthenticated job-board endpoints/feeds published by each ATS for embedding.
import { Actor, log } from 'apify';
import * as cheerio from 'cheerio';
import { createHash } from 'node:crypto';

const UA = 'Mozilla/5.0 (compatible; CompanyHiringSignals/1.0; +https://apify.com)';
const STATE_VERSION = 1;

// ---------------------------------------------------------------- HTTP helpers
const BROWSER_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
    'Accept-Language': 'en-US,en;q=0.9',
};

async function httpGet(url, { accept = 'application/json, text/plain, */*', timeoutMs = 30000, retries = 3, headers = {} } = {}) {
    let lastErr;
    for (let attempt = 0; attempt <= retries; attempt++) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
        try {
            const res = await fetch(url, {
                headers: { 'User-Agent': UA, Accept: accept, 'Accept-Language': 'en-US,en;q=0.9', ...headers },
                redirect: 'follow',
                signal: ctrl.signal,
            });
            const text = await res.text();
            const challenged = res.headers.get('cf-mitigated') === 'challenge';
            if (!challenged && (res.status === 429 || res.status >= 500) && attempt < retries) {
                await sleep(800 * 2 ** attempt);
                continue;
            }
            return { status: res.status, url: res.url, text, ok: res.ok, challenged };
        } catch (err) {
            lastErr = err;
            if (attempt < retries) await sleep(800 * 2 ** attempt);
        } finally {
            clearTimeout(timer);
        }
    }
    throw new Error('Network error for ' + url + ': ' + (lastErr?.message || lastErr));
}

async function httpPostJson(url, body, { timeoutMs = 30000, retries = 3, headers = {} } = {}) {
    let lastErr;
    for (let attempt = 0; attempt <= retries; attempt++) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
        try {
            const res = await fetch(url, {
                method: 'POST',
                headers: { 'User-Agent': UA, Accept: 'application/json', 'Content-Type': 'application/json', ...headers },
                body: JSON.stringify(body),
                signal: ctrl.signal,
            });
            const text = await res.text();
            const challenged = res.headers.get('cf-mitigated') === 'challenge';
            if (!challenged && (res.status === 429 || res.status >= 500) && attempt < retries) {
                await sleep(800 * 2 ** attempt);
                continue;
            }
            return { status: res.status, url: res.url, text, ok: res.ok, challenged };
        } catch (err) {
            lastErr = err;
            if (attempt < retries) await sleep(800 * 2 ** attempt);
        } finally {
            clearTimeout(timer);
        }
    }
    throw new Error('Network error for ' + url + ': ' + (lastErr?.message || lastErr));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseJson(text) {
    try { return JSON.parse(text); } catch { return null; }
}

// ---------------------------------------------------------------- text helpers
function htmlToText(html) {
    if (!html) return '';
    let h = String(html);
    // Greenhouse returns entity-escaped HTML (&lt;p&gt;...). Decode once if so.
    if (/&lt;\w/.test(h) && !/<\w/.test(h)) h = cheerio.load('<textarea>' + h + '</textarea>')('textarea').text();
    const $ = cheerio.load('<div id="__root">' + h + '</div>');
    $('script, style, noscript').remove();
    $('br').replaceWith('\n');
    $('li').each((_, el) => { $(el).prepend('• '); $(el).append('\n'); });
    $('p, div, h1, h2, h3, h4, h5, h6, tr, ul, ol, section').each((_, el) => { $(el).append('\n'); });
    return $('#__root').text().replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function toIso(value) {
    if (value === null || value === undefined || value === '') return null;
    let d;
    if (typeof value === 'number') d = new Date(value);
    else {
        const s = String(value).trim().replace(' UTC', 'Z').replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})/, '$1T$2');
        d = new Date(s);
    }
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function daysBetween(iso, now) {
    if (!iso) return null;
    return Math.max(0, Math.round(((now - new Date(iso).getTime()) / 86400000) * 10) / 10);
}

const CURRENCY_BY_SYMBOL = { '$': 'USD', 'US$': 'USD', '€': 'EUR', '£': 'GBP', 'C$': 'CAD', 'A$': 'AUD', 'CA$': 'CAD', 'AU$': 'AUD', 'CHF': 'CHF' };

function parseAmount(raw, forceK = false) {
    if (!raw) return null;
    let s = String(raw).trim().toLowerCase().replace(/\s/g, '');
    let mult = 1;
    if (s.endsWith('k')) { mult = 1000; s = s.slice(0, -1); }
    // "124,000.00" / "124.000,00" / "124,000"
    if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, '');
    else if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
    else s = s.replace(/,/g, '');
    let n = Number(s);
    if (!Number.isFinite(n)) return null;
    n *= mult;
    if (forceK && n < 1000) n *= 1000;
    return Math.round(n);
}

const SALARY_RANGE_RE = /(?<cur>US\$|CA\$|AU\$|C\$|A\$|\$|€|£|USD|EUR|GBP|CAD|CHF)\s?(?<a>\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d+)?\s?[kK]?)(?:\s?(?<acur>USD|EUR|GBP|CAD))?\s*(?:-|–|—|to|bis)\s*(?<cur2>US\$|CA\$|AU\$|C\$|A\$|\$|€|£|USD|EUR|GBP|CAD|CHF)?\s?(?<b>\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d+)?\s?[kK]?)/g;

function extractSalaryFromText(text) {
    if (!text) return null;
    const candidates = [];
    for (const m of text.matchAll(SALARY_RANGE_RE)) {
        const g = m.groups;
        const aK = /k/i.test(g.a);
        const bK = /k/i.test(g.b);
        let min = parseAmount(g.a, bK && !aK);
        let max = parseAmount(g.b, aK && !bK);
        if (min === null || max === null) continue;
        if (min > max) [min, max] = [max, min];
        const ctx = text.slice(Math.max(0, m.index - 80), m.index + m[0].length + 80).toLowerCase();
        let period = 'year';
        if (/per hour|\/\s?hour|hourly|\/hr|an hour/.test(ctx)) period = 'hour';
        else if (/per month|\/\s?month|monthly/.test(ctx)) period = 'month';
        // Filter out obvious non-salary ranges (e.g. "$5 - $10 million revenue")
        if (period === 'year' && (max < 10000 || max > 5000000)) continue;
        if (period === 'hour' && max > 1000) continue;
        const curRaw = (g.cur || g.cur2 || g.acur || '').toUpperCase();
        const currency = CURRENCY_BY_SYMBOL[g.cur] || CURRENCY_BY_SYMBOL[curRaw] || (/^[A-Z]{3}$/.test(curRaw) ? curRaw : null);
        const salaryContext = /(salary|compensation|pay|base|range|ote|on-target|gehalt|€|£)/.test(ctx);
        candidates.push({ min, max, currency, period, text: m[0].trim(), score: (salaryContext ? 2 : 0) + (period === 'year' ? 1 : 0) });
    }
    if (!candidates.length) return null;
    candidates.sort((x, y) => y.score - x.score);
    const c = candidates[0];
    return { min: c.min, max: c.max, currency: c.currency, period: c.period, text: c.text, source: 'description' };
}

const SENIORITY_RULES = [
    ['executive', /\b(chief|c[teofp]o|cto|ceo|cfo|coo|cmo|ciso|president|vp|vice president|svp|evp|head of)\b/i],
    ['director', /\b(director|direktor)\b/i],
    ['manager', /\b(manager|engineering manager|people manager|leiter)\b/i],
    ['lead', /\b(lead|principal|staff|architect|distinguished)\b/i],
    ['senior', /\b(senior|sr\.?|snr)\b/i],
    ['intern', /\b(intern|internship|working student|werkstudent|praktikum|apprenti)/i],
    ['junior', /\b(junior|jr\.?|entry[- ]level|graduate|new grad|trainee)\b/i],
];
function inferSeniority(title, given) {
    if (given) return String(given).toLowerCase();
    for (const [level, re] of SENIORITY_RULES) if (re.test(title || '')) return level;
    return 'mid';
}

const DEPARTMENT_RULES = [
    ['Engineering', /\b(engineer|engineering|developer|software|devops|sre|backend|frontend|full[- ]?stack|mobile|ios|android|qa|quality assurance|architect|platform|infrastructure|firmware|embedded)\b/i],
    ['Data & AI', /\b(data scien|machine learning|\bml\b|\bai\b|data engineer|analytics|data analyst|business intelligence|research scientist|deep learning)\b/i],
    ['Product', /\b(product manager|product owner|product management|product)\b/i],
    ['Design', /\b(design|designer|ux|ui|creative)\b/i],
    ['Sales', /\b(sales|account executive|account manager|business development|bdr|sdr|partnerships?|revenue)\b/i],
    ['Marketing', /\b(marketing|growth|content|seo|brand|communications|social media|demand gen)\b/i],
    ['Customer Success & Support', /\b(customer success|customer support|support|customer experience|technical account|implementation|solutions)\b/i],
    ['Finance', /\b(finance|accounting|accountant|controller|fp&a|treasury|tax|payroll|billing)\b/i],
    ['People & HR', /\b(people|human resources|\bhr\b|recruit|talent|sourcer)\b/i],
    ['Legal & Compliance', /\b(legal|counsel|compliance|privacy|regulatory|risk)\b/i],
    ['Operations', /\b(operations|ops|logistics|supply chain|procurement|facilities|workplace)\b/i],
    ['Security & IT', /\b(security|it support|sysadmin|system administrator|helpdesk|help desk)\b/i],
];
function inferDepartmentGroup(department, title) {
    const hay = ((department || '') + ' ' + (title || '')).trim();
    for (const [group, re] of DEPARTMENT_RULES) if (re.test(hay)) return group;
    return 'Other';
}

const SKILL_PATTERNS = [
    ['Python', /\bpython\b/i], ['Java', /\bjava\b(?!script)/i], ['JavaScript', /\bjavascript\b|\bjs\b/i], ['TypeScript', /\btypescript\b/i],
    ['Go', /\bgolang\b|\bgo\b(?= programming| developer| engineer)/i], ['Rust', /\brust\b/i], ['C++', /\bc\+\+/i], ['C#', /\bc#|\.net\b/i],
    ['Ruby', /\bruby\b|\brails\b/i], ['PHP', /\bphp\b/i], ['Swift', /\bswift\b/i], ['Kotlin', /\bkotlin\b/i], ['Scala', /\bscala\b/i],
    ['React', /\breact(\.js|js)?\b/i], ['Node.js', /\bnode(\.js|js)\b/i], ['SQL', /\bsql\b/i], ['PostgreSQL', /\bpostgres(ql)?\b/i],
    ['AWS', /\baws\b|amazon web services/i], ['GCP', /\bgcp\b|google cloud/i], ['Azure', /\bazure\b/i], ['Kubernetes', /\bkubernetes\b|\bk8s\b/i],
    ['Docker', /\bdocker\b/i], ['Terraform', /\bterraform\b/i], ['Spark', /\bspark\b/i], ['Kafka', /\bkafka\b/i], ['Snowflake', /\bsnowflake\b/i],
    ['dbt', /\bdbt\b/i], ['PyTorch', /\bpytorch\b/i], ['TensorFlow', /\btensorflow\b/i], ['LLMs', /\bllms?\b|large language model/i],
    ['Salesforce', /\bsalesforce\b/i], ['HubSpot', /\bhubspot\b/i], ['SAP', /\bsap\b/], ['Figma', /\bfigma\b/i], ['Tableau', /\btableau\b/i],
    ['Looker', /\blooker\b/i], ['Excel', /\bexcel\b/i], ['Linux', /\blinux\b/i], ['GraphQL', /\bgraphql\b/i],
];
function extractSkills(text) {
    if (!text) return [];
    return SKILL_PATTERNS.filter(([, re]) => re.test(text)).map(([name]) => name);
}

function normalizeWorkplace(value, locationText = '', remoteFlag = null) {
    const v = String(value || '').toLowerCase();
    if (v.includes('hybrid')) return 'hybrid';
    if (v.includes('remote')) return 'remote';
    if (v.includes('on-site') || v.includes('onsite') || v.includes('on_site') || v.includes('office')) return 'on-site';
    const loc = String(locationText || '').toLowerCase();
    if (/\bhybrid\b/.test(loc)) return 'hybrid';
    if (/\bremote\b/.test(loc)) return 'remote';
    if (remoteFlag === true) return 'remote';
    return null;
}

function normalizeEmploymentType(value) {
    if (!value) return null;
    const v = String(value).toLowerCase().replace(/[_\s]+/g, '-');
    if (v.includes('full')) return 'full-time';
    if (v.includes('part')) return 'part-time';
    if (v.includes('intern')) return 'internship';
    if (v.includes('contract') || v.includes('temporary') || v.includes('temp') || v.includes('freelance')) return 'contract';
    return v;
}

const BRAND_NAMES = { openai: 'OpenAI', gitlab: 'GitLab', paypal: 'PayPal', ebay: 'eBay', linkedin: 'LinkedIn', youtube: 'YouTube', hubspot: 'HubSpot', mongodb: 'MongoDB', postgresql: 'PostgreSQL', doordash: 'DoorDash', coinbase: 'Coinbase', airbnb: 'Airbnb' };
function prettifyToken(token) {
    const t = String(token || '');
    if (BRAND_NAMES[t.toLowerCase()]) return BRAND_NAMES[t.toLowerCase()];
    return t.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function cleanText(v) {
    if (v === null || v === undefined) return null;
    const t = String(v).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
    return t || null;
}

function sha1(s) { return createHash('sha1').update(s).digest('hex'); }

// ---------------------------------------------------------------- ATS detection
const ATS_URL_PATTERNS = [
    { ats: 'greenhouse', re: /(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io\/(?:embed\/job_board(?:\/js)?\?for=)?([a-z0-9_-]+)/i },
    { ats: 'greenhouse', re: /boards-api\.greenhouse\.io\/v1\/boards\/([a-z0-9_-]+)/i },
    { ats: 'lever', re: /jobs(?:\.eu)?\.lever\.co\/([a-z0-9_.-]+)/i },
    { ats: 'lever', re: /api(?:\.eu)?\.lever\.co\/v0\/postings\/([a-z0-9_.-]+)/i },
    { ats: 'ashby', re: /jobs\.ashbyhq\.com\/([a-z0-9_.%-]+)/i },
    { ats: 'ashby', re: /api\.ashbyhq\.com\/posting-api\/job-board\/([a-z0-9_.%-]+)/i },
    { ats: 'workable', re: /apply\.workable\.com\/(?:api\/v1\/widget\/accounts\/)?([a-z0-9_-]+)/i },
    { ats: 'smartrecruiters', re: /(?:jobs|careers)\.smartrecruiters\.com\/([a-z0-9_-]+)/i },
    { ats: 'smartrecruiters', re: /api\.smartrecruiters\.com\/v1\/companies\/([a-z0-9_-]+)/i },
    { ats: 'recruitee', re: /([a-z0-9-]+)\.recruitee\.com/i },
    { ats: 'personio', re: /([a-z0-9-]+)\.jobs\.personio\.(de|com)/i },
    { ats: 'teamtailor', re: /([a-z0-9-]+)\.teamtailor\.com/i },
];
const WORKDAY_RE = /([a-z0-9-]+)\.(wd\d+)\.myworkdayjobs\.com\/(?:[a-z]{2}-[A-Z]{2}\/)?([a-z0-9_-]+)/i;
const RESERVED_SLUGS = new Set(['embed', 'api', 'v1', 'j', 'jobs', 'www', 'search', 'login']);

function detectFromText(text, sourceUrl) {
    const found = [];
    const wd = WORKDAY_RE.exec(text);
    if (wd) found.push({ ats: 'workday', token: wd[1].toLowerCase(), host: wd[1].toLowerCase() + '.' + wd[2].toLowerCase() + '.myworkdayjobs.com', site: wd[3], sourceUrl });
    for (const { ats, re } of ATS_URL_PATTERNS) {
        const g = new RegExp(re.source, 'gi');
        for (const m of text.matchAll(g)) {
            const token = decodeURIComponent(m[1]);
            if (RESERVED_SLUGS.has(token.toLowerCase())) continue;
            const extra = ats === 'personio' ? { tld: m[2].toLowerCase() } : {};
            found.push({ ats, token, sourceUrl, ...extra });
        }
    }
    // de-duplicate
    const seen = new Set();
    return found.filter((f) => { const k = f.ats + ':' + f.token.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}

function normalizeInputEntry(entry) {
    if (entry && typeof entry === 'object') entry = entry.url || entry.company || '';
    return String(entry || '').trim();
}

function slugCandidates(input) {
    let s = input.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[/?#]/)[0];
    const parts = s.split('.');
    const base = parts.length > 1 ? parts[0] : s;
    const joined = parts.length > 1 ? parts.slice(0, -1).join('') : s;
    return [...new Set([base, joined, base.replace(/-/g, '')].filter(Boolean))];
}

class IncompletePaginationError extends Error {
    constructor(message) {
        super(message);
        this.name = 'IncompletePaginationError';
    }
}

function incomplete(source, offset, reason) {
    return new IncompletePaginationError(source + ' incomplete scrape at offset ' + offset + ': ' + reason);
}

function readJsonPage(source, res, offset, field, totalField) {
    if (res.challenged) {
        if (source === 'Workday') throw new IncompletePaginationError('Workday tenant is protected by a Cloudflare bot challenge for this board; skipped (no challenge bypass attempted)');
        throw incomplete(source, offset, 'Cloudflare challenge');
    }
    if (!res.ok) throw incomplete(source, offset, source + ' HTTP ' + res.status);
    const data = parseJson(res.text);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw incomplete(source, offset, 'invalid JSON response (HTTP ' + res.status + ')');
    if (!Array.isArray(data[field])) throw incomplete(source, offset, 'missing or invalid ' + field + ' array');
    if (data[field].some((item) => !item || typeof item !== 'object' || Array.isArray(item))) throw incomplete(source, offset, 'invalid job entry');
    let total = data[totalField];
    if (typeof total === 'string' && /^\d+$/.test(total)) total = Number(total);
    if (total === undefined || total === null) total = null;
    else if (!Number.isSafeInteger(total) || total < 0) throw incomplete(source, offset, 'invalid ' + totalField);
    if (data.offset !== undefined && data.offset !== null && Number(data.offset) !== offset) {
        throw incomplete(source, offset, 'unexpected response offset ' + data.offset);
    }
    return { data, items: data[field], total };
}

// ---------------------------------------------------------------- ATS fetchers
// Each returns { companyName, boardUrl, jobs: [normalized job] }

async function fetchGreenhouse(token) {
    const res = await httpGet('https://boards-api.greenhouse.io/v1/boards/' + encodeURIComponent(token) + '/jobs?content=true');
    if (res.status === 404) return null;
    const data = parseJson(res.text);
    if (!res.ok || res.challenged || !data || !Array.isArray(data.jobs)) throw new Error('Greenhouse HTTP ' + res.status);
    if (data.meta?.total !== undefined && data.meta.total !== null && Number(data.meta.total) !== data.jobs.length) {
        throw incomplete('Greenhouse', 0, 'received ' + data.jobs.length + ' jobs but reported total is ' + data.meta.total);
    }
    const jobs = data.jobs.map((j) => {
        const desc = htmlToText(j.content);
        const dept = (j.departments || []).map((d) => d.name).filter(Boolean).join(', ') || null;
        return {
            jobId: String(j.id),
            title: (j.title || '').trim(),
            department: dept,
            team: null,
            location: cleanText(j.location?.name),
            country: null,
            workplaceType: normalizeWorkplace(null, j.location?.name),
            employmentType: null,
            seniority: null,
            postedAt: toIso(j.first_published) || toIso(j.updated_at),
            updatedAt: toIso(j.updated_at),
            jobUrl: j.absolute_url,
            applyUrl: j.absolute_url,
            descriptionText: desc,
            salary: extractSalaryFromText(desc),
            companyName: j.company_name || null,
        };
    });
    return { companyName: jobs.find((j) => j.companyName)?.companyName || null, boardUrl: 'https://job-boards.greenhouse.io/' + token, jobs, exists: true };
}

async function fetchLever(token) {
    let res = await httpGet('https://api.lever.co/v0/postings/' + encodeURIComponent(token) + '?mode=json');
    if (res.status === 404) res = await httpGet('https://api.eu.lever.co/v0/postings/' + encodeURIComponent(token) + '?mode=json');
    if (res.status === 404) return null;
    const data = parseJson(res.text);
    if (!res.ok || res.challenged || !Array.isArray(data)) throw new Error('Lever HTTP ' + res.status);
    const jobs = data.map((j) => {
        const lists = (j.lists || []).map((l) => (l.text || '') + '\n' + htmlToText(l.content || '')).join('\n');
        const desc = [j.descriptionPlain || htmlToText(j.description), lists, j.additionalPlain || htmlToText(j.additional)].filter(Boolean).join('\n\n');
        let salary = null;
        if (j.salaryRange && (j.salaryRange.min || j.salaryRange.max)) {
            salary = { min: j.salaryRange.min ?? null, max: j.salaryRange.max ?? null, currency: j.salaryRange.currency || null, period: (j.salaryRange.interval || '').replace('per-', '') || null, text: null, source: 'ats' };
        } else salary = extractSalaryFromText(desc);
        const loc = j.categories?.location || null;
        return {
            jobId: String(j.id),
            title: (j.text || '').trim(),
            department: j.categories?.department || null,
            team: j.categories?.team || null,
            location: loc,
            allLocations: j.categories?.allLocations || (loc ? [loc] : []),
            country: j.country || null,
            workplaceType: normalizeWorkplace(j.workplaceType, loc),
            employmentType: normalizeEmploymentType(j.categories?.commitment),
            seniority: null,
            postedAt: toIso(j.createdAt),
            updatedAt: null,
            jobUrl: j.hostedUrl,
            applyUrl: j.applyUrl || (j.hostedUrl ? j.hostedUrl + '/apply' : null),
            descriptionText: desc,
            salary,
        };
    });
    return { companyName: null, boardUrl: 'https://jobs.lever.co/' + token, jobs, exists: true };
}

async function fetchAshby(token) {
    const res = await httpGet('https://api.ashbyhq.com/posting-api/job-board/' + encodeURIComponent(token) + '?includeCompensation=true');
    if (res.status === 404) return null;
    const data = parseJson(res.text);
    if (!res.ok || res.challenged || !data || !Array.isArray(data.jobs)) throw new Error('Ashby HTTP ' + res.status);
    const jobs = data.jobs.filter((j) => j.isListed !== false).map((j) => {
        const desc = j.descriptionPlain || htmlToText(j.descriptionHtml);
        let salary = null;
        const comp = j.compensation || {};
        const sal = (comp.summaryComponents || []).find((c) => c.compensationType === 'Salary' && (c.minValue || c.maxValue));
        if (sal) {
            salary = { min: sal.minValue ?? null, max: sal.maxValue ?? null, currency: sal.currencyCode || null, period: (sal.interval || '').includes('YEAR') ? 'year' : (sal.interval || '').includes('HOUR') ? 'hour' : (sal.interval || '').includes('MONTH') ? 'month' : null, text: comp.scrapeableCompensationSalarySummary || comp.compensationTierSummary || null, source: 'ats' };
        } else salary = extractSalaryFromText(desc);
        const addr = j.address?.postalAddress || {};
        return {
            jobId: String(j.id),
            title: (j.title || '').trim(),
            department: j.department || null,
            team: j.team || null,
            location: j.location || null,
            allLocations: [j.location, ...(j.secondaryLocations || []).map((s) => s.location)].filter(Boolean),
            country: addr.addressCountry || null,
            workplaceType: normalizeWorkplace(j.workplaceType, j.location, j.isRemote),
            employmentType: normalizeEmploymentType(j.employmentType),
            seniority: null,
            postedAt: toIso(j.publishedAt),
            updatedAt: null,
            jobUrl: j.jobUrl,
            applyUrl: j.applyUrl || j.jobUrl,
            descriptionText: desc,
            salary,
        };
    });
    return { companyName: null, boardUrl: 'https://jobs.ashbyhq.com/' + token, jobs, exists: true };
}

async function fetchWorkable(token) {
    const res = await httpGet('https://apply.workable.com/api/v1/widget/accounts/' + encodeURIComponent(token) + '?details=true');
    if (res.status === 404) return null;
    const data = parseJson(res.text);
    if (!res.ok || res.challenged || !data || !Array.isArray(data.jobs)) throw new Error('Workable HTTP ' + res.status);
    const jobs = data.jobs.map((j) => {
        const desc = [htmlToText(j.description), htmlToText(j.requirements), htmlToText(j.benefits)].filter(Boolean).join('\n\n');
        const loc = [j.city, j.state, j.country].filter(Boolean).join(', ') || null;
        return {
            jobId: String(j.shortcode || j.code || j.url),
            title: (j.title || '').trim(),
            department: j.department || j.function || null,
            team: null,
            location: loc,
            country: j.country || null,
            workplaceType: normalizeWorkplace(j.workplace || j.workplace_type, loc, j.telecommuting),
            employmentType: normalizeEmploymentType(j.employment_type),
            seniority: j.experience ? String(j.experience).toLowerCase() : null,
            postedAt: toIso(j.published_on || j.created_at),
            updatedAt: null,
            jobUrl: j.url || j.shortlink,
            applyUrl: j.application_url || null,
            descriptionText: desc,
            salary: extractSalaryFromText(desc),
        };
    });
    return { companyName: data.name || null, boardUrl: 'https://apply.workable.com/' + token + '/', jobs, exists: true };
}

async function fetchSmartRecruiters(token, includeDescription) {
    const list = [];
    const seen = new Set();
    let offset = 0;
    let total = null;
    const maxJobs = 5000;
    while (true) {
        let res;
        try {
            res = await httpGet('https://api.smartrecruiters.com/v1/companies/' + encodeURIComponent(token) + '/postings?limit=100&offset=' + offset);
        } catch (err) {
            throw incomplete('SmartRecruiters', offset, err.message);
        }
        const page = readJsonPage('SmartRecruiters', res, offset, 'content', 'totalFound');
        if (offset === 0) total = page.total;
        else if (page.total !== total) throw incomplete('SmartRecruiters', offset, 'total job count changed during pagination');
        if (total !== null && total > maxJobs) throw incomplete('SmartRecruiters', offset, 'reported ' + total + ' jobs, exceeding the limit of ' + maxJobs);
        const items = page.items;
        if (!items.length) {
            if (total !== null && offset < total) throw incomplete('SmartRecruiters', offset, 'empty page before reaching ' + total + ' jobs');
            break;
        }
        for (const item of items) {
            if (item.id === undefined || item.id === null || item.id === '') throw incomplete('SmartRecruiters', offset, 'job entry has no id');
            const id = String(item.id);
            if (seen.has(id)) throw incomplete('SmartRecruiters', offset, 'repeated job ' + id);
            seen.add(id);
        }
        list.push(...items);
        offset += items.length;
        if (offset > maxJobs) throw incomplete('SmartRecruiters', offset, 'pagination limit of ' + maxJobs + ' jobs exceeded');
        if (total !== null) {
            if (offset > total) throw incomplete('SmartRecruiters', offset, 'received more jobs than reported total ' + total);
            if (offset === total) break;
        } else if (items.length < 100) break;
        if (offset >= maxJobs) throw incomplete('SmartRecruiters', offset, 'pagination limit reached before the end');
    }
    if (total === 0 && list.length === 0) return { companyName: null, boardUrl: 'https://jobs.smartrecruiters.com/' + token, jobs: [], exists: false };
    let details = new Map();
    if (includeDescription && list.length) {
        const queue = [...list];
        const workers = Array.from({ length: 5 }, async () => {
            while (queue.length) {
                const item = queue.shift();
                try {
                    const r = await httpGet('https://api.smartrecruiters.com/v1/companies/' + encodeURIComponent(token) + '/postings/' + item.id);
                    const d = parseJson(r.text);
                    if (r.ok && d) details.set(item.id, d);
                } catch { /* keep list data */ }
            }
        });
        await Promise.all(workers);
    }
    const jobs = list.map((j) => {
        const d = details.get(j.id) || {};
        const sections = d.jobAd?.sections || {};
        const desc = ['companyDescription', 'jobDescription', 'qualifications', 'additionalInformation'].map((k) => htmlToText(sections[k]?.text)).filter(Boolean).join('\n\n');
        const loc = j.location || {};
        const location = loc.fullLocation || [loc.city, loc.region, loc.country].filter(Boolean).join(', ') || null;
        return {
            jobId: String(j.id),
            title: (j.name || '').trim(),
            department: j.department?.label || j.function?.label || null,
            team: null,
            location,
            country: loc.country ? String(loc.country).toUpperCase() : null,
            workplaceType: loc.remote ? 'remote' : loc.hybrid ? 'hybrid' : null,
            employmentType: normalizeEmploymentType(j.typeOfEmployment?.label),
            seniority: j.experienceLevel?.label ? String(j.experienceLevel.label).toLowerCase() : null,
            postedAt: toIso(j.releasedDate),
            updatedAt: null,
            jobUrl: d.postingUrl || 'https://jobs.smartrecruiters.com/' + token + '/' + j.id,
            applyUrl: d.applyUrl || null,
            descriptionText: desc,
            salary: extractSalaryFromText(desc),
            companyName: j.company?.name || null,
        };
    });
    return { companyName: jobs.find((j) => j.companyName)?.companyName || null, boardUrl: 'https://jobs.smartrecruiters.com/' + token, jobs, exists: true };
}

async function fetchRecruitee(token) {
    const res = await httpGet('https://' + encodeURIComponent(token) + '.recruitee.com/api/offers/');
    if (res.status === 404) return null;
    const data = parseJson(res.text);
    if (!res.ok || res.challenged || !data || !Array.isArray(data.offers)) throw new Error('Recruitee HTTP ' + res.status);
    const jobs = data.offers.filter((o) => !o.status || o.status === 'published').map((o) => {
        const desc = [htmlToText(o.description), htmlToText(o.requirements)].filter(Boolean).join('\n\n');
        let salary = null;
        if (o.salary && (o.salary.min || o.salary.max)) {
            salary = { min: o.salary.min ? Number(o.salary.min) : null, max: o.salary.max ? Number(o.salary.max) : null, currency: o.salary.currency || null, period: o.salary.period || null, text: null, source: 'ats' };
        } else salary = extractSalaryFromText(desc);
        return {
            jobId: String(o.id),
            title: (o.title || '').trim(),
            department: o.department || null,
            team: null,
            location: o.location || [o.city, o.country].filter(Boolean).join(', ') || null,
            country: o.country || null,
            workplaceType: o.remote ? 'remote' : o.hybrid ? 'hybrid' : o.on_site ? 'on-site' : null,
            employmentType: normalizeEmploymentType(o.employment_type_code),
            seniority: o.experience_code ? String(o.experience_code).replace(/_/g, ' ') : null,
            postedAt: toIso(o.published_at || o.created_at),
            updatedAt: toIso(o.updated_at),
            jobUrl: o.careers_url,
            applyUrl: o.careers_apply_url || null,
            descriptionText: desc,
            salary,
            companyName: o.company_name || null,
        };
    });
    return { companyName: jobs.find((j) => j.companyName)?.companyName || null, boardUrl: 'https://' + token + '.recruitee.com/', jobs, exists: true };
}

async function fetchPersonio(token, tld, includeDescription = true) {
    let feedError = null;
    const tlds = tld ? [tld, tld === 'de' ? 'com' : 'de'] : ['de', 'com'];
    for (const t of tlds) {
        const base = 'https://' + encodeURIComponent(token) + '.jobs.personio.' + t;
        const res = await httpGet(base + '/xml', { accept: 'application/xml, text/xml, */*' });
        if (res.status === 404 || !res.ok || !res.text.includes('<workzag-jobs')) continue;
        if (res.challenged || !/(<\/workzag-jobs\s*>|<workzag-jobs\b[^>]*\/\s*>)\s*$/i.test(res.text)) {
            feedError = incomplete('Personio', 0, 'truncated or invalid XML feed');
            continue;
        }
        const $ = cheerio.load(res.text, { xmlMode: true });
        const jobs = [];
        $('position').each((_, el) => {
            const p = $(el);
            const txt = (sel) => p.children(sel).first().text().trim() || null;
            const descParts = [];
            p.find('jobDescription').each((__, jd) => {
                const name = $(jd).children('name').text().trim();
                const value = htmlToText($(jd).children('value').text());
                if (value) descParts.push((name ? name + '\n' : '') + value);
            });
            const desc = descParts.join('\n\n');
            const offices = [txt('office'), ...p.children('additionalOffices').find('office').map((__, o) => $(o).text().trim()).get()].filter(Boolean);
            const id = txt('id');
            jobs.push({
                jobId: String(id),
                title: txt('name') || '',
                department: txt('department'),
                team: txt('recruitingCategory'),
                location: offices.join(', ') || null,
                allLocations: offices,
                country: null,
                workplaceType: normalizeWorkplace(null, offices.join(' ')),
                employmentType: normalizeEmploymentType(txt('schedule') || txt('employmentType')),
                seniority: txt('seniority'),
                postedAt: toIso(txt('createdAt')),
                updatedAt: null,
                jobUrl: base + '/job/' + id,
                applyUrl: base + '/job/' + id + '?apply',
                descriptionText: desc,
                salary: extractSalaryFromText(desc),
                companyName: txt('subcompany'),
            });
        });
        if (includeDescription && jobs.some((j) => !j.descriptionText)) {
            const queue = jobs.filter((j) => !j.descriptionText);
            const workers = Array.from({ length: 4 }, async () => {
                while (queue.length) {
                    const j = queue.shift();
                    try {
                        const r = await httpGet(j.jobUrl, { accept: 'text/html,*/*', retries: 2 });
                        if (!r.ok) continue;
                        const $$ = cheerio.load(r.text);
                        const parts = [];
                        $$('.jb-description-item').each((_, el) => {
                            const h = $$(el).find('h2, h3').first().text().trim();
                            const body = htmlToText($$(el).find('.detail-block-description').first().html() || '');
                            if (body) parts.push((h ? h + '\n' : '') + body);
                        });
                        j.descriptionText = parts.join('\n\n');
                        j.salary = extractSalaryFromText(j.descriptionText);
                    } catch { /* keep listing data */ }
                }
            });
            await Promise.all(workers);
        }
        return { companyName: null, boardUrl: base, jobs, exists: true };
    }
    if (feedError) throw feedError;
    return null;
}

async function fetchTeamtailor(token) {
    const base = 'https://' + encodeURIComponent(token) + '.teamtailor.com';
    const jobs = [];
    const seen = new Set();
    let companyName = null;
    const pageSize = 100;
    const maxPages = 100;
    for (let page = 0; page < maxPages; page++) {
        const offset = jobs.length;
        const url = base + '/jobs.rss' + (page ? '?offset=' + offset : '');
        let res;
        try {
            res = await httpGet(url, { accept: 'application/rss+xml, application/xml, text/xml, */*' });
        } catch (err) {
            throw incomplete('Teamtailor', offset, err.message);
        }
        if (page === 0 && res.status === 404) return null;
        if (!res.ok || res.challenged) throw incomplete('Teamtailor', offset, 'HTTP ' + res.status);
        if (!/<rss\b/i.test(res.text) || !/<\/rss\s*>\s*$/i.test(res.text)) throw incomplete('Teamtailor', offset, 'invalid or truncated RSS feed');
        const $ = cheerio.load(res.text, { xmlMode: true });
        if (!$('rss > channel').length) throw incomplete('Teamtailor', offset, 'missing RSS channel');
        if (page === 0) companyName = $('channel > title').first().text().trim() || null;
        const items = $('rss > channel > item');
        items.each((_, el) => {
        const it = $(el);
        const child = (name) => it.children(name).first().text().trim() || null;
        const desc = htmlToText(it.children('description').first().text());
        const locs = [];
        it.find('*').each((__, n) => { if ((n.tagName || '').toLowerCase().endsWith('city') || (n.name || '').toLowerCase() === 'tt:city') { const c = $(n).text().trim(); if (c) locs.push(c); } });
        const link = child('link');
        const idMatch = /\/jobs\/(\d+)/.exec(link || '');
        jobs.push({
            jobId: idMatch ? idMatch[1] : (child('guid') || link),
            title: child('title') || '',
            department: child('tt\\:department') || it.find('department').first().text().trim() || null,
            team: child('tt\\:role') || null,
            location: [...new Set(locs)].join(', ') || null,
            country: null,
            workplaceType: normalizeWorkplace(child('remoteStatus'), locs.join(' ')),
            employmentType: null,
            seniority: null,
            postedAt: toIso(child('pubDate')),
            updatedAt: null,
            jobUrl: link,
            applyUrl: link,
            descriptionText: desc,
            salary: extractSalaryFromText(desc),
        });
    });
        for (const job of jobs.slice(offset)) {
            if (!job.jobId || seen.has(job.jobId)) throw incomplete('Teamtailor', offset, 'missing or repeated job id');
            seen.add(job.jobId);
        }
        if (items.length < pageSize) return { companyName, boardUrl: base + '/jobs', jobs, exists: true };
    }
    throw incomplete('Teamtailor', jobs.length, 'pagination limit of ' + maxPages + ' pages reached before the end');
}

function parseWorkdayRelativeDate(text, now) {
    if (!text) return null;
    const t = text.toLowerCase();
    if (/today/.test(t)) return new Date(now).toISOString();
    if (/yesterday/.test(t)) return new Date(now - 86400000).toISOString();
    const m = /(\d+)\+?\s*days?\s*ago/.exec(t);
    if (m) return new Date(now - Number(m[1]) * 86400000).toISOString();
    return null;
}

async function fetchWorkday(board, includeDescription, now) {
    const { host, token, site } = board;
    const tenant = token;
    const endpoint = 'https://' + host + '/wday/cxs/' + tenant + '/' + site + '/jobs';
    const maxJobs = 10000;
    const workdayCap = 2000;
    let requests = 0;
    const identity = (p) => p.externalPath ? String(p.externalPath) : (p.bulletFields?.[0] ? String(p.bulletFields[0]) : null);

    async function requestPage(offset, appliedFacets = {}) {
        if (++requests > 1500) throw incomplete('Workday', offset, 'pagination request limit exceeded');
        let res;
        try {
            res = await httpPostJson(endpoint, { appliedFacets, limit: 20, offset, searchText: '' }, { headers: BROWSER_HEADERS });
        } catch (err) {
            throw incomplete('Workday', offset, err.message);
        }
        if (offset === 0 && !Object.keys(appliedFacets).length && res.status === 404 && !res.challenged) return null;
        return readJsonPage('Workday', res, offset, 'jobPostings', 'total');
    }

    function facetCandidates(facets, appliedFacets, minimum) {
        const candidates = [];
        const visit = (items) => {
            if (!Array.isArray(items)) return;
            for (const f of items) {
                if (!f || !Array.isArray(f.values)) continue;
                const nested = f.values.filter((v) => v && Array.isArray(v.values));
                if (nested.length) visit(nested);
                const values = f.values.filter((v) => v && v.id !== undefined && v.id !== null && Number(v.count) > 0);
                if (!f.facetParameter || appliedFacets[f.facetParameter] || !values.length) continue;
                const sum = values.reduce((n, v) => n + Number(v.count || 0), 0);
                if (sum < minimum) continue;
                // A single value covering the same capped query cannot split it.
                if (values.length === 1 && Number(values[0].count) >= workdayCap) continue;
                candidates.push({
                    name: f.facetParameter,
                    values,
                    capped: values.filter((v) => Number(v.count) >= workdayCap).length,
                    sum,
                });
            }
        };
        visit(facets);
        return candidates.sort((a, b) => a.capped - b.capped || a.values.length - b.values.length);
    }

    class UnsplittableWorkdayError extends IncompletePaginationError {}

    async function collect(appliedFacets, depth = 0) {
        const first = await requestPage(0, appliedFacets);
        if (!first) return null;
        const total = first.total;
        if (total !== null && total >= workdayCap) {
            if (depth === 0 && total > maxJobs) throw incomplete('Workday', 0, 'reported job count exceeds limit of ' + maxJobs);
            const candidates = depth < 6 ? facetCandidates(first.data.facets, appliedFacets, total) : [];
            let lastError = null;
            for (const facet of candidates) {
                const merged = new Map();
                try {
                    for (const value of facet.values) {
                        const subset = await collect({ ...appliedFacets, [facet.name]: [String(value.id)] }, depth + 1);
                        for (const job of subset) {
                            const id = identity(job);
                            if (!id) throw incomplete('Workday', 0, 'cannot merge a job without an identifier');
                            if (!merged.has(id)) merged.set(id, job);
                        }
                        if (merged.size > maxJobs) throw incomplete('Workday', 0, 'pagination limit of ' + maxJobs + ' jobs exceeded');
                    }
                    if (merged.size < total || first.items.some((p) => !identity(p) || !merged.has(identity(p)))) {
                        throw new UnsplittableWorkdayError('Workday incomplete scrape: facet partitions did not cover the full board');
                    }
                    return [...merged.values()];
                } catch (err) {
                    if (!(err instanceof UnsplittableWorkdayError)) throw err;
                    lastError = err;
                }
            }
            throw lastError || new UnsplittableWorkdayError('Workday incomplete scrape: the board reached the 2000-result cap and could not be fully partitioned');
        }

        const result = [];
        const seen = new Set();
        let offset = 0;
        let page = first;
        while (true) {
            const items = page.items;
            // Workday normally reports the total only on the first page and returns 0 afterwards.
            if (offset > 0 && page.total !== null && page.total !== 0 && total !== null && page.total !== total) {
                throw incomplete('Workday', offset, 'total job count changed during pagination');
            }
            if (!items.length) {
                if (total !== null && offset < total) throw incomplete('Workday', offset, 'empty page before reaching ' + total + ' jobs');
                break;
            }
            for (const item of items) {
                const id = identity(item);
                if (id !== null) {
                    if (seen.has(id)) throw incomplete('Workday', offset, 'repeated job ' + id);
                    seen.add(id);
                }
            }
            result.push(...items);
            offset += items.length;
            if (offset > maxJobs) throw incomplete('Workday', offset, 'pagination limit of ' + maxJobs + ' jobs exceeded');
            if (total !== null) {
                if (offset > total) throw incomplete('Workday', offset, 'received more jobs than reported total ' + total);
                if (offset === total) break;
            } else if (items.length < 20) break;
            if (offset >= maxJobs) throw incomplete('Workday', offset, 'pagination limit reached before the end');
            page = await requestPage(offset, appliedFacets);
        }
        return result;
    }

    const list = await collect({});
    if (list === null) return null;
    const details = new Map();
    if (includeDescription && list.length) {
        const queue = list.filter((p) => p.externalPath);
        const workers = Array.from({ length: 3 }, async () => {
            while (queue.length) {
                const p = queue.shift();
                try {
                    const r = await httpGet('https://' + host + '/wday/cxs/' + tenant + '/' + site + p.externalPath, { headers: BROWSER_HEADERS, retries: 2 });
                    await sleep(120);
                    const d = parseJson(r.text);
                    if (r.ok && d?.jobPostingInfo) details.set(p.externalPath, d.jobPostingInfo);
                } catch { /* keep list data */ }
            }
        });
        await Promise.all(workers);
    }
    const jobs = list.map((p) => {
        const info = details.get(p.externalPath) || {};
        const desc = htmlToText(info.jobDescription);
        const id = (p.bulletFields && p.bulletFields[0]) || p.externalPath;
        return {
            jobId: String(id),
            title: (p.title || '').trim(),
            department: null,
            team: null,
            location: info.location || p.locationsText || null,
            country: info.country?.descriptor || null,
            workplaceType: normalizeWorkplace(info.remoteType, p.locationsText),
            employmentType: normalizeEmploymentType(info.timeType),
            seniority: null,
            postedAt: toIso(info.startDate) || parseWorkdayRelativeDate(p.postedOn, now),
            updatedAt: null,
            jobUrl: info.externalUrl || ('https://' + host + '/' + site + (p.externalPath || '')),
            applyUrl: null,
            descriptionText: desc,
            salary: extractSalaryFromText(desc),
        };
    });
    return { companyName: null, boardUrl: 'https://' + host + '/' + site, jobs, exists: true };
}

const FETCHERS = {
    greenhouse: (b, o, now) => fetchGreenhouse(b.token),
    lever: (b) => fetchLever(b.token),
    ashby: (b) => fetchAshby(b.token),
    workable: (b) => fetchWorkable(b.token),
    smartrecruiters: (b, o) => fetchSmartRecruiters(b.token, o.includeDescription),
    recruitee: (b) => fetchRecruitee(b.token),
    personio: (b, o) => fetchPersonio(b.token, b.tld, o.includeDescription),
    teamtailor: (b) => fetchTeamtailor(b.token),
    workday: (b, o, now) => fetchWorkday(b, o.includeDescription, now),
};

// ---------------------------------------------------------------- board resolution
async function probeSlug(slug, opts, now) {
    const incompleteErrors = [];
    const order = ['greenhouse', 'ashby', 'lever', 'workable', 'smartrecruiters', 'recruitee', 'personio', 'teamtailor'];
    const results = await Promise.all(order.map(async (ats) => {
        try {
            const r = await FETCHERS[ats]({ ats, token: slug }, { ...opts, includeDescription: false }, now);
            if (r && r.exists !== false && r.jobs.length > 0) return { board: { ats, token: slug }, result: r };
        } catch (err) {
            if (err instanceof IncompletePaginationError) incompleteErrors.push({ ats, err });
            /* ignore other probe errors */
        }
        return null;
    }));
    const hits = results.filter(Boolean);
    // Do not switch a previously monitored board to another ATS after an incomplete read.
    for (const failure of incompleteErrors) {
        const key = failure.ats + ':' + slug.toLowerCase();
        const previous = snapshotStore ? await snapshotStore.getValue('SNAPSHOT-' + sha1(key).slice(0, 24)) : null;
        if (previous || !hits.length) throw failure.err;
    }
    if (!hits.length) return null;
    hits.sort((a, b) => b.result.jobs.length - a.result.jobs.length);
    return { ...hits[0], alternatives: hits.slice(1).map((h) => h.board.ats + ':' + h.board.token + ' (' + h.result.jobs.length + ' jobs)') };
}

async function discoverFromWebsite(input, opts, now) {
    let host = input.replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[/?#]/)[0];
    const hasPath = /^https?:\/\//.test(input) && input.replace(/^https?:\/\/[^/]+\/?/, '').length > 0;
    const urls = [];
    if (/^https?:\/\//.test(input)) urls.push(input);
    if (!hasPath) {
        urls.push('https://' + host + '/careers', 'https://' + host + '/jobs', 'https://www.' + host + '/careers', 'https://careers.' + host, 'https://jobs.' + host, 'https://' + host + '/about/careers', 'https://' + host + '/company/careers', 'https://' + host);
    }
    const tried = new Set();
    for (const u of urls) {
        if (tried.has(u)) continue;
        tried.add(u);
        let res;
        try { res = await httpGet(u, { accept: 'text/html,application/xhtml+xml,*/*', retries: 1, timeoutMs: 20000 }); } catch { continue; }
        if (!res.ok || !res.text) continue;
        const direct = detectFromText(res.url || '', u);
        const inPage = detectFromText(res.text.replace(/\\\//g, '/').replace(/&amp;/g, '&'), res.url || u);
        const candidates = [...direct, ...inPage];
        if (candidates.length) return { board: candidates[0], discoveredFrom: res.url || u };
        // follow a careers/jobs link one level deep if the page is the homepage
        const $ = cheerio.load(res.text);
        const links = [];
        $('a[href], iframe[src]').each((_, el) => {
            const href = $(el).attr('href') || $(el).attr('src');
            if (href && /(career|jobs|join-us|work-with-us|vacancies|open-positions)/i.test(href)) links.push(href);
        });
        for (const href of [...new Set(links)].slice(0, 3)) {
            let abs;
            try { abs = new URL(href, res.url || u).toString(); } catch { continue; }
            if (tried.has(abs)) continue;
            tried.add(abs);
            const d0 = detectFromText(abs, abs);
            if (d0.length) return { board: d0[0], discoveredFrom: abs };
            try {
                const r2 = await httpGet(abs, { accept: 'text/html,*/*', retries: 1, timeoutMs: 20000 });
                const d = detectFromText((r2.url || '') + '\n' + r2.text.replace(/\\\//g, '/').replace(/&amp;/g, '&'), abs);
                if (d.length) return { board: d[0], discoveredFrom: r2.url || abs };
            } catch { /* next */ }
        }
    }
    return null;
}

async function resolveCompany(input, opts, now) {
    // 1) explicit "ats:token"
    const explicit = /^(greenhouse|lever|ashby|workable|smartrecruiters|recruitee|personio|teamtailor):([a-z0-9_.-]+)$/i.exec(input);
    if (explicit) return { board: { ats: explicit[1].toLowerCase(), token: explicit[2] }, method: 'explicit' };
    // 2) recognizable ATS URL
    const direct = detectFromText(input, input);
    if (direct.length) return { board: direct[0], method: 'ats-url' };
    // 3) website / domain: look for ATS links on careers pages
    const looksLikeDomain = /\./.test(input.replace(/^https?:\/\//, '').split('/')[0]);
    if (looksLikeDomain || /^https?:\/\//.test(input)) {
        const disc = await discoverFromWebsite(input, opts, now);
        if (disc) {
            let discoveredCount = null;
            try {
                const r = await FETCHERS[disc.board.ats](disc.board, { ...opts, includeDescription: false }, now);
                discoveredCount = r ? r.jobs.length : 0;
            } catch (err) {
                if (err instanceof IncompletePaginationError) throw err;
                discoveredCount = null;
            }
            for (const slug of slugCandidates(input)) {
                const hit = await probeSlug(slug, opts, now);
                if (!hit) continue;
                const same = hit.board.ats === disc.board.ats && hit.board.token.toLowerCase() === disc.board.token.toLowerCase();
                if (same) break;
                const probeCount = hit.result.jobs.length;
                const related = hit.board.token.toLowerCase().startsWith(slug.toLowerCase()) || slug.toLowerCase().startsWith(hit.board.token.toLowerCase());
                if (related && discoveredCount !== null && probeCount >= Math.max(5, discoveredCount * 2)) {
                    return { board: hit.board, method: 'slug-probe', discoveredFrom: disc.discoveredFrom, alternatives: ['website linked ' + disc.board.ats + ':' + disc.board.token + ' (' + discoveredCount + ' jobs)'] };
                }
                break;
            }
            return { board: disc.board, method: 'website-discovery', discoveredFrom: disc.discoveredFrom };
        }
    }
    // 4) guess slug on public board APIs
    for (const slug of slugCandidates(input)) {
        const hit = await probeSlug(slug, opts, now);
        if (hit) return { board: hit.board, method: 'slug-probe', alternatives: hit.alternatives };
    }
    return null;
}

// ---------------------------------------------------------------- signals
function topCounts(values, n = 5) {
    const m = new Map();
    for (const v of values) { if (!v) continue; m.set(v, (m.get(v) || 0) + 1); }
    return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n).map(([name, count]) => ({ name, count }));
}

function median(nums) {
    if (!nums.length) return null;
    const s = [...nums].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

// ---------------------------------------------------------------- main
await Actor.init();
const startedAt = Date.now();
const now = Date.now();
const input = (await Actor.getInput()) ?? {};

const companiesInput = (Array.isArray(input.companies) ? input.companies : input.companies ? [input.companies] : []).map(normalizeInputEntry).filter(Boolean);
const opts = {
    includeDescription: input.includeDescription !== false,
    descriptionMaxChars: Number.isFinite(input.descriptionMaxChars) ? input.descriptionMaxChars : 6000,
    trackChanges: input.trackChanges !== false,
    includeClosedJobs: input.includeClosedJobs !== false,
    outputCompanySummaries: input.outputCompanySummaries !== false,
    postedWithinDays: Number(input.postedWithinDays) > 0 ? Number(input.postedWithinDays) : null,
    titleKeywords: (input.titleKeywords || []).map((k) => String(k).toLowerCase()).filter(Boolean),
    departmentGroups: (input.departmentGroups || []).map((k) => String(k).toLowerCase()).filter(Boolean),
    remoteOnly: input.remoteOnly === true,
    maxJobsPerCompany: Number(input.maxJobsPerCompany) > 0 ? Number(input.maxJobsPerCompany) : Infinity,
    maxConcurrency: Math.min(Math.max(Number(input.maxConcurrency) || 4, 1), 10),
    snapshotStoreName: (input.snapshotStoreName || 'company-hiring-signals-snapshots').replace(/[^a-zA-Z0-9-_]/g, '-'),
};

if (!companiesInput.length) {
    await Actor.fail('Input "companies" is empty. Add company domains, careers URLs or ATS board URLs.');
}

log.info('Resolving ' + companiesInput.length + ' companies across public ATS job boards...');

const snapshotStore = opts.trackChanges ? await Actor.openKeyValueStore(opts.snapshotStoreName) : null;
const summaryDataset = opts.outputCompanySummaries ? await Actor.openDataset('company-summaries') : null;

const stats = { companiesRequested: companiesInput.length, companiesResolved: 0, companiesFailed: 0, jobsOutput: 0, newJobs: 0, changedJobs: 0, closedJobs: 0, summaries: 0 };
const companyReports = [];
const allSummaries = [];
let limitReached = false;

function passesFilters(job) {
    if (opts.titleKeywords.length && !opts.titleKeywords.some((k) => (job.title || '').toLowerCase().includes(k))) return false;
    if (opts.departmentGroups.length && !opts.departmentGroups.includes((job.departmentGroup || '').toLowerCase())) return false;
    if (opts.remoteOnly && job.workplaceType !== 'remote') return false;
    if (opts.postedWithinDays && (job.daysSincePosted === null || job.daysSincePosted > opts.postedWithinDays)) return false;
    return true;
}

async function processCompany(rawInput) {
    const report = { input: rawInput, status: 'ok' };
    let resolved;
    try {
        resolved = await resolveCompany(rawInput, opts, now);
    } catch (err) {
        resolved = null;
        report.error = err.message;
    }
    if (!resolved) {
        report.status = 'not-found';
        report.error = report.error || 'Could not find a supported public ATS job board for this input.';
        stats.companiesFailed++;
        companyReports.push(report);
        log.warning('[' + rawInput + '] ' + report.error);
        return;
    }
    const { board } = resolved;
    let fetched;
    try {
        fetched = await FETCHERS[board.ats](board, opts, now);
    } catch (err) {
        fetched = null;
        report.error = err.message;
    }
    if (!fetched || !Array.isArray(fetched.jobs)) {
        report.status = 'fetch-failed';
        report.ats = board.ats;
        report.boardToken = board.token;
        report.error = report.error || ('Could not fetch a complete job list from ' + board.ats + ':' + board.token);
        report.snapshotPreserved = Boolean(snapshotStore);
        stats.companiesFailed++;
        companyReports.push(report);
        log.warning('[' + rawInput + '] failed to fetch ' + board.ats + ':' + board.token + ' ' + (report.error || ''));
        return;
    }
    stats.companiesResolved++;
    const companyKey = board.ats + ':' + (board.site ? board.token + '/' + board.site : board.token).toLowerCase();
    const companyName = fetched.companyName || prettifyToken(board.token);

    // normalize jobs
    const seenIds = new Set();
    const jobs = [];
    for (const j of fetched.jobs) {
        if (!j.title) continue;
        const jobId = String(j.jobId || sha1(j.jobUrl || j.title));
        if (seenIds.has(jobId)) continue;
        seenIds.add(jobId);
        const desc = j.descriptionText || '';
        const departmentGroup = inferDepartmentGroup(j.department || j.team, j.title);
        jobs.push({
            companyInput: rawInput,
            companyName,
            companyKey,
            ats: board.ats,
            boardUrl: fetched.boardUrl,
            jobId,
            title: j.title,
            department: j.department || null,
            team: j.team || null,
            departmentGroup,
            seniority: inferSeniority(j.title, j.seniority),
            location: cleanText(j.location),
            allLocations: (j.allLocations || (j.location ? [j.location] : [])).map(cleanText).filter(Boolean),
            country: j.country || null,
            workplaceType: j.workplaceType || null,
            employmentType: j.employmentType || null,
            postedAt: j.postedAt || null,
            updatedAt: j.updatedAt || null,
            daysSincePosted: daysBetween(j.postedAt, now),
            salaryMin: j.salary?.min ?? null,
            salaryMax: j.salary?.max ?? null,
            salaryCurrency: j.salary?.currency ?? null,
            salaryPeriod: j.salary?.period ?? null,
            salaryText: j.salary?.text ?? null,
            salarySource: j.salary ? j.salary.source : null,
            skills: extractSkills(j.title + '\n' + desc),
            jobUrl: j.jobUrl || null,
            applyUrl: j.applyUrl || null,
            descriptionText: opts.includeDescription ? (opts.descriptionMaxChars > 0 ? desc.slice(0, opts.descriptionMaxChars) : desc) : undefined,
        });
    }

    // change tracking against the previous snapshot of this board
    const stateKey = 'SNAPSHOT-' + sha1(companyKey).slice(0, 24);
    let previous = null;
    if (snapshotStore) previous = await snapshotStore.getValue(stateKey);
    const prevJobs = previous?.jobs || null;
    const currentIds = new Set(jobs.map((j) => j.jobId));
    const newJobs = [];
    const changedJobs = [];
    for (const j of jobs) {
        const contentHash = sha1([j.title, j.department || ''].join('|'));
        j._contentHash = contentHash;
        if (!snapshotStore) { j.changeType = 'snapshot'; j.firstSeenAt = null; continue; }
        if (!prevJobs) { j.changeType = 'baseline'; j.firstSeenAt = new Date(now).toISOString(); continue; }
        const prev = prevJobs[j.jobId];
        if (!prev) { j.changeType = 'new'; j.firstSeenAt = new Date(now).toISOString(); newJobs.push(j); }
        else {
            j.firstSeenAt = prev.firstSeenAt || previous.savedAt || null;
            if (prev.hash !== contentHash) { j.changeType = 'changed'; changedJobs.push(j); }
            else j.changeType = 'unchanged';
        }
    }
    const closedJobs = [];
    if (prevJobs) {
        for (const [id, prev] of Object.entries(prevJobs)) {
            if (!currentIds.has(id)) closedJobs.push({ jobId: id, ...prev });
        }
    }

    // output job rows
    let emitted = 0;
    for (const j of jobs) {
        if (emitted >= opts.maxJobsPerCompany) break;
        if (!passesFilters(j)) continue;
        const { _contentHash, ...row } = j;
        if (row.descriptionText === undefined) delete row.descriptionText;
        row.scrapedAt = new Date(now).toISOString();
        const charge = await Actor.pushData(row, 'job-result');
        stats.jobsOutput++;
        emitted++;
        if (charge?.eventChargeLimitReached) { limitReached = true; break; }
    }
    if (opts.includeClosedJobs && snapshotStore) {
        for (const c of closedJobs) {
            const row = {
                companyInput: rawInput, companyName, companyKey, ats: board.ats, boardUrl: fetched.boardUrl,
                jobId: c.jobId, title: c.title || null, department: c.department || null, location: c.location || null,
                postedAt: c.postedAt || null, jobUrl: c.jobUrl || null, changeType: 'closed',
                firstSeenAt: c.firstSeenAt || null, closedDetectedAt: new Date(now).toISOString(),
                scrapedAt: new Date(now).toISOString(),
            };
            await Actor.pushData(row);
            stats.jobsOutput++;
        }
    }

    // company summary (hiring signals)
    const postedDays = jobs.map((j) => j.daysSincePosted).filter((d) => d !== null);
    const salaries = jobs.filter((j) => j.salaryMin || j.salaryMax);
    const usdAnnual = salaries.filter((j) => (j.salaryCurrency === 'USD' || !j.salaryCurrency) && (j.salaryPeriod === 'year' || !j.salaryPeriod)).map((j) => j.salaryMax || j.salaryMin).filter(Boolean);
    const remoteCount = jobs.filter((j) => j.workplaceType === 'remote').length;
    const prevCount = prevJobs ? Object.keys(prevJobs).length : null;
    const summary = {
        companyInput: rawInput,
        companyName,
        companyKey,
        ats: board.ats,
        boardToken: board.token,
        boardUrl: fetched.boardUrl,
        detectionMethod: resolved.method,
        discoveredFrom: resolved.discoveredFrom || null,
        alternativeBoards: resolved.alternatives?.length ? resolved.alternatives : null,
        openJobs: jobs.length,
        previousOpenJobs: prevCount,
        openJobsChange: prevCount === null ? null : jobs.length - prevCount,
        openJobsChangePct: prevCount ? Math.round(((jobs.length - prevCount) / prevCount) * 1000) / 10 : null,
        newJobsSinceLastRun: prevJobs ? newJobs.length : null,
        changedJobsSinceLastRun: prevJobs ? changedJobs.length : null,
        closedJobsSinceLastRun: prevJobs ? closedJobs.length : null,
        baselineRun: snapshotStore ? !prevJobs : null,
        postedLast7Days: postedDays.filter((d) => d <= 7).length,
        postedLast30Days: postedDays.filter((d) => d <= 30).length,
        medianJobAgeDays: median(postedDays),
        remoteJobs: remoteCount,
        remoteSharePct: jobs.length ? Math.round((remoteCount / jobs.length) * 1000) / 10 : 0,
        topDepartmentGroups: topCounts(jobs.map((j) => j.departmentGroup)),
        topDepartments: topCounts(jobs.map((j) => j.department)),
        topLocations: topCounts(jobs.map((j) => j.location)),
        seniorityMix: topCounts(jobs.map((j) => j.seniority), 8),
        topSkills: topCounts(jobs.flatMap((j) => j.skills), 10),
        jobsWithSalary: salaries.length,
        salaryCoveragePct: jobs.length ? Math.round((salaries.length / jobs.length) * 1000) / 10 : 0,
        medianSalaryMaxUsdAnnual: median(usdAnnual),
        previousRunAt: previous?.savedAt || null,
        scrapedAt: new Date(now).toISOString(),
    };
    allSummaries.push(summary);
    if (summaryDataset) {
        await summaryDataset.pushData(summary);
        stats.summaries++;
    }

    // save snapshot
    if (snapshotStore) {
        const snapshotJobs = {};
        for (const j of jobs) snapshotJobs[j.jobId] = { hash: j._contentHash, title: j.title, department: j.department, location: j.location, postedAt: j.postedAt, jobUrl: j.jobUrl, firstSeenAt: j.firstSeenAt };
        await snapshotStore.setValue(stateKey, { version: STATE_VERSION, companyKey, savedAt: new Date(now).toISOString(), jobs: snapshotJobs });
    }

    stats.newJobs += newJobs.length;
    stats.changedJobs += changedJobs.length;
    stats.closedJobs += closedJobs.length;
    Object.assign(report, { status: 'ok', companyName, ats: board.ats, boardToken: board.token, detectionMethod: resolved.method, openJobs: jobs.length, newJobs: summary.newJobsSinceLastRun, closedJobs: summary.closedJobsSinceLastRun });
    companyReports.push(report);
    log.info('[' + rawInput + '] ' + board.ats + ':' + board.token + ' -> ' + jobs.length + ' open jobs' + (prevJobs ? ' (' + newJobs.length + ' new, ' + closedJobs.length + ' closed)' : ''));
}

// concurrency pool
const queue = [...new Set(companiesInput)];
const workers = Array.from({ length: Math.min(opts.maxConcurrency, queue.length) }, async () => {
    while (queue.length && !limitReached) {
        const item = queue.shift();
        try {
            await processCompany(item);
        } catch (err) {
            stats.companiesFailed++;
            companyReports.push({ input: item, status: 'error', error: err.message });
            log.exception(err, 'Failed processing ' + item);
        }
    }
});
await Promise.all(workers);

const runSummary = {
    ...stats,
    errors: companyReports.filter((r) => r.status !== 'ok').map((r) => ({ input: r.input, status: r.status, error: r.error || 'Unknown error' })),
    limitReached,
    runtimeSeconds: Math.round((Date.now() - startedAt) / 100) / 10,
    finishedAt: new Date().toISOString(),
    companies: companyReports,
};
await Actor.setValue('RUN_SUMMARY', runSummary);
await Actor.setValue('COMPANY_SUMMARIES', allSummaries);
await Actor.setStatusMessage('Done: ' + stats.jobsOutput + ' job rows from ' + stats.companiesResolved + '/' + stats.companiesRequested + ' companies in ' + runSummary.runtimeSeconds + 's');
log.info('Finished', runSummary);
await Actor.exit();
