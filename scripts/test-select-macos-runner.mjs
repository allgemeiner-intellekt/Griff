import test from 'node:test';
import assert from 'node:assert/strict';
import { jobBilledSeconds, selectMacosRunner } from './select-macos-runner.mjs';

function makeMockFetch(routes) {
  return async (url) => {
    const key = Object.keys(routes).find((pattern) => url.includes(pattern));
    if (!key) {
      return { ok: false, status: 404, async json() { return {}; } };
    }
    const payload = routes[key];
    if (payload instanceof Error) throw payload;
    return { ok: true, status: 200, async json() { return payload; } };
  };
}

test('workflow_dispatch override takes precedence over repo mode and quota', async () => {
  const avrea = await selectMacosRunner({
    RUNNER_OVERRIDE: 'avrea',
    RUNNER_MODE: 'github',
  });
  assert.equal(avrea.provider, 'avrea');
  assert.equal(avrea.runner, 'avrea-macos-26-8-vcpu');

  const github = await selectMacosRunner({
    RUNNER_OVERRIDE: 'github',
    RUNNER_MODE: 'avrea',
  });
  assert.equal(github.provider, 'github');
  assert.equal(github.runner, 'macos-15');
});

test('repository variable MACOS_RUNNER_MODE forces provider when no dispatch override is set', async () => {
  const res = await selectMacosRunner({
    RUNNER_OVERRIDE: 'auto',
    RUNNER_MODE: 'github',
  });
  assert.equal(res.provider, 'github');
  assert.equal(res.runner, 'macos-15');
});

test('jobBilledSeconds ignores non-Avrea and never-started cancelled jobs, and weights 16-vcpu 2x', () => {
  assert.equal(
    jobBilledSeconds({
      labels: ['macos-15'],
      status: 'completed',
      started_at: '2026-12-01T00:00:00Z',
      completed_at: '2026-12-01T00:05:00Z',
      steps: [{ name: 'Checkout' }],
    }),
    0
  );

  assert.equal(
    jobBilledSeconds({
      labels: ['avrea-macos-26-8-vcpu'],
      status: 'completed',
      started_at: '2026-12-01T00:00:00Z',
      completed_at: '2026-12-01T00:15:00Z',
      steps: [],
    }),
    0
  );

  assert.equal(
    jobBilledSeconds({
      labels: ['avrea-macos-26-8-vcpu'],
      status: 'completed',
      started_at: '2026-12-01T00:00:00Z',
      completed_at: '2026-12-01T00:02:00Z',
      steps: [{ name: 'Test' }],
    }),
    120
  );

  assert.equal(
    jobBilledSeconds({
      labels: ['avrea-macos-26-16-vcpu'],
      status: 'completed',
      started_at: '2026-12-01T00:00:00Z',
      completed_at: '2026-12-01T00:02:00Z',
      steps: [{ name: 'Test' }],
    }),
    240
  );
});

test('auto mode selects Avrea when monthly usage is under budget and falls back to GitHub when reached', async () => {
  const fetchUnder = makeMockFetch({
    '/workflows/personal-build.yml/runs': {
      workflow_runs: [{ id: 101, status: 'completed' }],
    },
    '/runs/101/jobs': {
      jobs: [
        {
          labels: ['avrea-macos-26-8-vcpu'],
          status: 'completed',
          started_at: '2026-12-01T01:00:00Z',
          completed_at: '2026-12-01T01:10:00Z',
          steps: [{ name: 'Test' }],
        },
      ],
    },
  });

  const under = await selectMacosRunner(
    {
      GITHUB_REPOSITORY: 'allgemeiner-intellekt/SuperCmd',
      AVREA_MONTHLY_BUDGET_MINUTES: '135',
    },
    { fetchImpl: fetchUnder, now: new Date('2026-12-02T00:00:00Z') }
  );
  assert.equal(under.provider, 'avrea');
  assert.equal(under.runner, 'avrea-macos-26-8-vcpu');

  const over = await selectMacosRunner(
    {
      GITHUB_REPOSITORY: 'allgemeiner-intellekt/SuperCmd',
      AVREA_MONTHLY_BUDGET_MINUTES: '10',
    },
    { fetchImpl: fetchUnder, now: new Date('2026-12-02T00:00:00Z') }
  );
  assert.equal(over.provider, 'github');
  assert.equal(over.runner, 'macos-15');
});

test('empty workflow variable uses default budget while explicit 0 opts out', async () => {
  const seenUrls = [];
  const fetchSpy = async (url) => {
    seenUrls.push(url);
    if (url.includes('/workflows/personal-build.yml/runs')) {
      return { ok: true, status: 200, async json() { return { workflow_runs: [{ id: 202, status: 'completed' }] }; } };
    }
    if (url.includes('/runs/202/jobs')) {
      return { ok: true, status: 200, async json() { return { jobs: [] }; } };
    }
    return { ok: false, status: 404, async json() { return {}; } };
  };

  const emptyVar = await selectMacosRunner(
    {
      GITHUB_REPOSITORY: 'allgemeiner-intellekt/SuperCmd',
      AVREA_MONTHLY_BUDGET_MINUTES: '',
    },
    { fetchImpl: fetchSpy }
  );
  assert.equal(emptyVar.provider, 'avrea');
  assert.equal(emptyVar.budgetMinutes, 135);
  assert.ok(seenUrls.some((url) => url.includes('/runs/202/jobs?filter=all&per_page=100&page=1')));

  const explicitZero = await selectMacosRunner(
    {
      GITHUB_REPOSITORY: 'allgemeiner-intellekt/SuperCmd',
      AVREA_MONTHLY_BUDGET_MINUTES: '0',
    },
    { fetchImpl: fetchSpy }
  );
  assert.equal(explicitZero.provider, 'github');
  assert.equal(explicitZero.runner, 'macos-15');
});

test('auto mode falls back safely to GitHub when GitHub API lookup fails', async () => {
  const failingFetch = makeMockFetch({
    '/workflows/personal-build.yml/runs': new Error('network down'),
  });

  const res = await selectMacosRunner(
    { GITHUB_REPOSITORY: 'allgemeiner-intellekt/SuperCmd' },
    { fetchImpl: failingFetch }
  );
  assert.equal(res.provider, 'github');
  assert.equal(res.runner, 'macos-15');
});
