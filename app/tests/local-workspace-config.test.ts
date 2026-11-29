import { expect, it } from "vite-plus/test";

import { assertLocalWorkspaceDatabase } from "../local-workspace.config";

const database = "postgres://merit:merit@127.0.0.1:55432/merit";

it("only uses a loopback PostgreSQL database", () => {
  expect(() => assertLocalWorkspaceDatabase(database)).not.toThrow();
  expect(() => assertLocalWorkspaceDatabase(database + "?host=remote.example")).toThrow(
    "loopback PostgreSQL",
  );

  for (const host of ["example.com", "localhost.example.com", "192.168.1.1"]) {
    expect(() => assertLocalWorkspaceDatabase(`postgres://user:pass@${host}/merit`)).toThrow(
      "loopback PostgreSQL",
    );
  }
});
