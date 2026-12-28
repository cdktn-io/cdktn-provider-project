/**
 * Copyright (c) HashiCorp, Inc.
 * SPDX-License-Identifier: MPL-2.0
 */

import { spawnSync } from "child_process";
import * as os from "os";
import * as path from "path";
import * as fs from "fs-extra";
import { parse as parseYaml } from "yaml";
import { synthSnapshot } from "./util/synth";
import { getProject } from "./util/test-project";

const STEP_NAME = "Audit dependencies if this PR changes them";

type Step = { name?: string; run?: string; env?: Record<string, string> };

const buildSteps = (snapshot: Record<string, any>): Step[] =>
  parseYaml(snapshot[".github/workflows/build.yml"]).jobs.build.steps;

describe("audit gate", () => {
  test("is not part of build, so releases don't audit", () => {
    const tasks = JSON.parse(
      synthSnapshot(getProject())[".projen/tasks.json"]
    ).tasks;

    expect(tasks.audit.steps).toEqual([
      { execArgs: ["pnpm", "audit", "--audit-level", "high"] },
    ]);
    expect(tasks["pre-compile"].steps).not.toContainEqual({ spawn: "audit" });
    expect(JSON.stringify(tasks.build)).not.toContain("audit");
  });

  test("runs in the PR build after install and before build", () => {
    const steps = buildSteps(synthSnapshot(getProject()));
    const names = steps.map((s) => s.name);
    const gate = names.indexOf(STEP_NAME);

    expect(gate).toBeGreaterThan(names.indexOf("Install dependencies"));
    expect(gate).toBeLessThan(names.indexOf("build"));
    expect(steps[gate].env).toEqual({
      BASE_SHA: "${{ github.event.pull_request.base.sha }}",
    });
  });

  test("deprecated projects get neither the task nor the step", () => {
    const snapshot = synthSnapshot(getProject({ isDeprecated: true }));

    expect(
      JSON.parse(snapshot[".projen/tasks.json"]).tasks.audit
    ).toBeUndefined();
    expect(buildSteps(snapshot).map((s) => s.name)).not.toContain(STEP_NAME);
  });
});

// The step is shell over git, so exercise it where that runs. CI is linux.
const describeOnPosix = process.platform === "win32" ? describe.skip : describe;

describeOnPosix("audit gate step", () => {
  let script: string;
  let repo: string;
  let bin: string;
  let marker: string;

  const git = (...args: string[]) => {
    const r = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const commit = (file: string, content: string) => {
    fs.writeFileSync(path.join(repo, file), content);
    git("add", file);
    git("commit", "-qm", file);
    return git("rev-parse", "HEAD");
  };
  // True when the step ran the audit.
  const audits = (baseSha: string) => {
    fs.removeSync(marker);
    const r = spawnSync("bash", ["-e", "-c", script], {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        BASE_SHA: baseSha,
      },
    });
    expect(r.status).toBe(0);
    return fs.existsSync(marker);
  };

  beforeAll(() => {
    const step = buildSteps(synthSnapshot(getProject())).find(
      (s) => s.name === STEP_NAME
    );
    script = step!.run!;
  });

  beforeEach(() => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "audit-gate-"));
    repo = path.join(workdir, "repo");
    bin = path.join(workdir, "bin");
    marker = path.join(workdir, "audited");
    fs.mkdirpSync(repo);
    fs.mkdirpSync(bin);
    // Stands in for `pnpm exec projen audit`.
    fs.writeFileSync(path.join(bin, "pnpm"), `#!/bin/sh\ntouch "${marker}"\n`, {
      mode: 0o755,
    });
    git("init", "-q", "-b", "main");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "test");
    commit("package.json", "{}");
    commit("pnpm-lock.yaml", "a");
  });

  test("skips a PR that leaves dependencies alone", () => {
    const base = git("rev-parse", "HEAD");
    git("checkout", "-qb", "pr");
    commit("src.ts", "bindings");

    expect(audits(base)).toBe(false);
  });

  test("skips a package.json change that leaves the lockfile alone", () => {
    // Provider upgrades rewrite cdktn.provider.version and nothing else.
    const base = git("rev-parse", "HEAD");
    git("checkout", "-qb", "pr");
    commit("package.json", '{"cdktn":{"provider":{"version":"2"}}}');

    expect(audits(base)).toBe(false);
  });

  test.each(["pnpm-lock.yaml", "pnpm-workspace.yaml"])(
    "audits a PR that changes %s",
    (file) => {
      const base = git("rev-parse", "HEAD");
      git("checkout", "-qb", "pr");
      commit(file, "changed");

      expect(audits(base)).toBe(true);
    }
  );

  test("ignores dependency changes that landed on the base branch later", () => {
    git("checkout", "-qb", "pr");
    commit("src.ts", "bindings");
    git("checkout", "-q", "main");
    const base = commit("pnpm-lock.yaml", "b");
    git("checkout", "-q", "pr");

    expect(audits(base)).toBe(false);
  });

  test("audits when there is no PR base", () => {
    expect(audits("")).toBe(true);
  });

  test("audits when the base commit isn't available", () => {
    expect(audits("0123456789abcdef0123456789abcdef01234567")).toBe(true);
  });
});
