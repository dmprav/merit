import type { FullConfig, Reporter, Suite, TestCase, TestRun } from "@playwright/test/reporter";

const shardGroup = (test: TestCase) =>
  test.tags.includes("@shard-sweep") ? (test.parent.project()?.name ?? "") : "";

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

    // Deal each browser's sweep chunks evenly across shards, along with regular tests.
    // Stable IDs spread journeys from the same file within each group.
    testRun.skipSharding();
    const tests = suite.allTests().sort((a, b) => {
      return shardGroup(a).localeCompare(shardGroup(b)) || a.id.localeCompare(b.id);
    });
    for (const [index, test] of tests.entries()) {
      if (index % shard.total !== shard.current - 1) {
        testRun.exclude(test);
      }
    }
  }
}
