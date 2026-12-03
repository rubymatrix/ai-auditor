import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Driver } from "./driver.ts";

/** A repo with a second worktree on `feature`. Returns [main checkout, worktree]. */
function makeWorktrees(): [string, string, string] {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "ai-auditor-wt-")));
  const main = join(base, "repo");
  const wt = join(base, "repo-feature");
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env, stdio: "ignore" });
  execFileSync("mkdir", [main]);
  git(main, "init", "-q", "-b", "main");
  writeFileSync(join(main, "a.ts"), "export const a = 1;\n");
  git(main, "add", "-A");
  git(main, "commit", "-qm", "base");
  git(main, "worktree", "add", "-q", "-b", "feature", wt);
  writeFileSync(join(wt, "b.ts"), "export const b = 2;\n");
  git(wt, "add", "-A");
  git(wt, "commit", "-qm", "Add b");
  return [base, main, wt];
}

describe("opening from a worktree with context", () => {
  let dirs: [string, string, string];
  let app: Driver;

  before(async () => {
    dirs = makeWorktrees();
    const body = join(dirs[0], "body.md");
    writeFileSync(body, "## Summary\nAdds b.\n");
    app = await Driver.launch([
      dirs[2],
      "--pr=main",
      "--title=Add b",
      `--body-file=${body}`,
      "--note=Check the export name",
      "--note=Second note",
    ]);
    await app.waitFor(`return document.querySelector(".pr-title")?.value === "Add b"`, 20_000);
  });

  after(async () => {
    await app?.close();
    if (dirs) rmSync(dirs[0], { recursive: true, force: true });
  });

  test("opens the worktree in PR mode with the staged title and description", async () => {
    assert.match(await app.eval<string>(`return document.querySelector(".repo-name").innerText`), /repo-feature ⎇ feature/);
    assert.equal(await app.eval(`return document.querySelector(".pr-body").value`), "## Summary\nAdds b.\n");
    assert.deepEqual(await app.text(".file-item .base"), ["b.ts"]);
  });

  test("adds each note as its own review comment", async () => {
    await app.click(".toolbar button", "💬");
    await app.waitForText("Check the export name");
    const bodies = await app.text(".rp-item:not(.flag) .rp-body");
    assert.deepEqual(bodies, ["Check the export name", "Second note"]);
  });

  test("lists both worktrees and can switch between them", async () => {
    const options = await app.eval<string[]>(`return [...document.querySelectorAll(".worktree-select option")].map((o) => o.textContent)`);
    assert.deepEqual(options, ["main · repo", "feature · repo-feature"]);
    await app.fill(".worktree-select", dirs[1]);
    await app.waitFor(`return document.querySelector(".repo-name").innerText.includes("⎇ main")`);
  });
});
