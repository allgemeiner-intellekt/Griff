#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DEFAULT_AVREA_RUNNER = 'avrea-macos-26-8-vcpu';
const DEFAULT_GITHUB_RUNNER = 'macos-15';
const DEFAULT_BUDGET_MINUTES = 135; // 15-min safety buffer under Avrea's $12/mo = 150 min (at $0.08/min)
const DEFAULT_WORKFLOW = 'personal-build.yml';
const MAX_RUN_PAGES = 5;
const JOB_FETCH_CONCURRENCY = 5;

function normalizeMode(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (normalized === 'avrea' || normalized === 'github' || normalized === 'auto') {
    return normalized;
  }
  return '';
}

export function jobRateMultiplier(labels) {
  if (!Array.isArray(labels)) return 0;
  const avreaMacLabel = labels.find((label) => /^avrea-macos-/i.test(String(label)));
  if (!avreaMacLabel) return 0;
  if (/-16-vcpu\b/i.test(avreaMacLabel)) return 2;
  return 1;
}

export function jobBilledSeconds(job, nowMs = Date.now()) {
  const multiplier = jobRateMultiplier(job?.labels);
  if (multiplier === 0) return 0;
  if (!job?.started_at) return 0;

  // Never-started jobs cancelled while queued have no steps and should not count.
  const hasSteps = Array.isArray(job.steps) && job.steps.length > 0;
  if (!hasSteps && job.status !== 'in_progress') return 0;

  const startMs = Date.parse(job.started_at);
  const endMs = job.completed_at ? Date.parse(job.completed_at) : nowMs;
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return 0;

  return ((endMs - startMs) / 1000) * multiplier;
}

export function utcMonthStartIso(now = new Date()) {
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}-01`;
}

async function fetchJson(url, token, fetchImpl) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'supercmd-select-macos-runner',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetchImpl(url, { headers });
  if (!response.ok) {
    throw new Error(`GitHub API ${response.status} for ${url}`);
  }
  return response.json();
}

async function mapConcurrent(items, limit, fn) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      results[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}

export async function measureMonthlyAvreaMacosSeconds({
  apiUrl = 'https://api.github.com',
  repository,
  workflow = DEFAULT_WORKFLOW,
  token,
  currentRunId,
  now = new Date(),
  fetchImpl = fetch,
}) {
  if (!repository) throw new Error('GITHUB_REPOSITORY is required for auto quota lookup.');
  const base = apiUrl.replace(/\/+$/, '');
  const monthStart = utcMonthStartIso(now);
  const runs = [];

  for (let page = 1; page <= MAX_RUN_PAGES; page++) {
    const url = `${base}/repos/${repository}/actions/workflows/${encodeURIComponent(workflow)}/runs?created=%3E%3D${monthStart}&per_page=100&page=${page}`;
    const data = await fetchJson(url, token, fetchImpl);
    const batch = Array.isArray(data.workflow_runs) ? data.workflow_runs : [];
    runs.push(...batch);
    if (batch.length < 100) break;
  }

  const relevantRuns = runs.filter(
    (run) => run && run.id !== currentRunId && run.status !== 'queued'
  );

  const nowMs = now.getTime();
  let totalSeconds = 0;

  await mapConcurrent(relevantRuns, JOB_FETCH_CONCURRENCY, async (run) => {
    for (let jobPage = 1; jobPage <= MAX_RUN_PAGES; jobPage++) {
      const url = `${base}/repos/${repository}/actions/runs/${run.id}/jobs?filter=all&per_page=100&page=${jobPage}`;
      const data = await fetchJson(url, token, fetchImpl);
      const jobs = Array.isArray(data.jobs) ? data.jobs : [];
      for (const job of jobs) {
        totalSeconds += jobBilledSeconds(job, nowMs);
      }
      if (jobs.length < 100) break;
    }
  });

  return totalSeconds;
}

export async function selectMacosRunner(env = process.env, { fetchImpl = fetch, now = new Date() } = {}) {
  const avreaRunner = (env.AVREA_RUNNER_LABEL || DEFAULT_AVREA_RUNNER).trim() || DEFAULT_AVREA_RUNNER;
  const githubRunner = (env.GITHUB_RUNNER_LABEL || DEFAULT_GITHUB_RUNNER).trim() || DEFAULT_GITHUB_RUNNER;

  const rawBudget = String(env.AVREA_MONTHLY_BUDGET_MINUTES ?? '').trim();
  const parsedBudget = rawBudget === '' ? NaN : Number(rawBudget);
  const budgetMinutes = Number.isFinite(parsedBudget) && parsedBudget >= 0
    ? parsedBudget
    : DEFAULT_BUDGET_MINUTES;

  const override = normalizeMode(env.RUNNER_OVERRIDE);
  const repoMode = normalizeMode(env.RUNNER_MODE);

  if (override === 'avrea') {
    return { runner: avreaRunner, provider: 'avrea', reason: 'workflow_dispatch input requested avrea' };
  }
  if (override === 'github') {
    return { runner: githubRunner, provider: 'github', reason: 'workflow_dispatch input requested github' };
  }
  if (repoMode === 'avrea') {
    return { runner: avreaRunner, provider: 'avrea', reason: 'repository variable MACOS_RUNNER_MODE=avrea' };
  }
  if (repoMode === 'github') {
    return { runner: githubRunner, provider: 'github', reason: 'repository variable MACOS_RUNNER_MODE=github' };
  }

  if (budgetMinutes <= 0) {
    return { runner: githubRunner, provider: 'github', reason: 'Avrea monthly budget set to 0 minutes' };
  }

  try {
    const currentRunId = env.GITHUB_RUN_ID ? Number(env.GITHUB_RUN_ID) : undefined;
    const usedSeconds = await measureMonthlyAvreaMacosSeconds({
      apiUrl: env.GITHUB_API_URL || 'https://api.github.com',
      repository: env.GITHUB_REPOSITORY,
      workflow: env.WORKFLOW_FILE || DEFAULT_WORKFLOW,
      token: env.GITHUB_TOKEN,
      currentRunId,
      now,
      fetchImpl,
    });
    const usedMinutes = usedSeconds / 60;
    const rounded = usedMinutes.toFixed(1);

    if (usedMinutes < budgetMinutes) {
      return {
        runner: avreaRunner,
        provider: 'avrea',
        usedMinutes,
        budgetMinutes,
        reason: `monthly Avrea macOS usage ${rounded}/${budgetMinutes} min (UTC)`,
      };
    }

    return {
      runner: githubRunner,
      provider: 'github',
      usedMinutes,
      budgetMinutes,
      reason: `monthly Avrea macOS budget reached (${rounded}/${budgetMinutes} min UTC); falling back to GitHub`,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      runner: githubRunner,
      provider: 'github',
      reason: `quota lookup failed (${message}); falling back to GitHub`,
    };
  }
}

async function main() {
  const result = await selectMacosRunner(process.env);
  console.log(`Selected macOS runner: ${result.runner} (${result.provider}) — ${result.reason}`);

  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `macos_runner=${result.runner}\nrunner_provider=${result.provider}\nrunner_reason=${result.reason}\n`
    );
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
