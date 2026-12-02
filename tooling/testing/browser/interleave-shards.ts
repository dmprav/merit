import type { FullConfig, Reporter, Suite, TestRun } from "@playwright/test/reporter";

export default class InterleaveShards implements Reporter {
  async preprocess({
    config,
    suite,
    testRun,
  }: {
    config: FullConfig;
    suite: Suite;
    testRun: TestRun;
  }) {
    const { shard } = config;
    if (!shard) {
      return;
    }

    // Deal stable test IDs across shards so expensive journeys from one file or browser
    // are spread across runners. Playwright still schedules the selected tests normally.
    testRun.skipSharding();
    const tests = suite.allTests().sort((a, b) => a.id.localeCompare(b.id));
    for (const [index, test] of tests.entries()) {
      if (index % shard.total !== shard.current - 1) {
        testRun.exclude(test);
      }
    }
  }
}
