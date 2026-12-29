/**
 * Copyright (c) HashiCorp, Inc.
 * SPDX-License-Identifier: MPL-2.0
 */

import { inc, satisfies } from "semver";
import { parse as parseYaml } from "yaml";
import { StructDedupMode } from "../src";
import { synthSnapshot } from "./util/synth";
import { getProject } from "./util/test-project";

test("synths with minimal options", () => {
  const snapshot = synthSnapshot(getProject());

  expect(snapshot).toMatchSnapshot();
});

test("build runs without telemetry", () => {
  const snapshot = synthSnapshot(getProject());

  expect(JSON.parse(snapshot[".projen/tasks.json"])).toHaveProperty(
    "env.CHECKPOINT_DISABLE",
    "1"
  );
});

test("build runs without crash reporting", () => {
  const snapshot = synthSnapshot(getProject());

  expect(JSON.parse(snapshot["cdktf.json"])).toHaveProperty(
    "sendCrashReports",
    false
  );
});

test("package metadata includes both legacy and new provider keys", () => {
  const snapshot = synthSnapshot(getProject());
  const packageJson = JSON.parse(snapshot["package.json"]);

  expect(packageJson).toHaveProperty("cdktf.provider");
  expect(packageJson).toHaveProperty("cdktn.provider");
  expect(packageJson.cdktf.provider).toEqual(packageJson.cdktn.provider);
});

test("synths with custom Github runners", () => {
  const snapshot = synthSnapshot(getProject({ useCustomGithubRunner: true }));

  expect(snapshot).toMatchSnapshot();
});

test("synths with an advanced version range syntax", () => {
  const snapshot = synthSnapshot(
    getProject({ cdktnVersion: ">=0.12.2 <0.14.0" })
  );

  expect(snapshot).toMatchSnapshot();
});

test("sets minMajorVersion to 1 by default so that breaking changes increast the major version", () => {
  const snapshot = synthSnapshot(getProject());

  expect(JSON.parse(snapshot[".projen/tasks.json"])).toHaveProperty(
    "tasks.release.env.MIN_MAJOR",
    "1"
  );
});

test("sets resolution for yargs", () => {
  const snapshot = synthSnapshot(getProject());

  const packageJson = JSON.parse(snapshot["package.json"]);
  // pnpm routes addPackageResolutions to pnpm.overrides rather than resolutions
  expect(packageJson).toHaveProperty("pnpm.overrides");
  expect(packageJson.pnpm.overrides).toHaveProperty("@types/yargs");
  expect(packageJson.pnpm.overrides["@types/yargs"]).toEqual("17.0.13");
});

test("README contains provided Namespace", () => {
  const snapshotWithVersion = synthSnapshot(
    getProject({ terraformProvider: "random@~> 3.1" })
  );

  const snapshotWithoutVersion = synthSnapshot(
    getProject({ terraformProvider: "random" })
  );

  expect(snapshotWithVersion["README.md"]).toEqual(
    expect.stringContaining(
      "- [Terraform random provider](https://registry.terraform.io/providers/hashicorp/random/3.1.0)"
    )
  );

  expect(snapshotWithoutVersion["README.md"]).toEqual(
    expect.stringContaining(
      "- [Terraform random provider](https://registry.terraform.io/providers/hashicorp/random/)"
    )
  );
});

test("golang release workflow has copyright headers", () => {
  const snapshot = synthSnapshot(getProject());
  const release = snapshot[".github/workflows/release.yml"];
  const releaseLines = release.split("\n");
  const releaseGoLineIndex = releaseLines.findIndex((line: string) =>
    line.includes("release_go")
  );

  expect(releaseGoLineIndex).toBeGreaterThan(0);

  expect(releaseLines.slice(releaseGoLineIndex + 1).join("\n")).toEqual(
    expect.stringContaining("hashicorp/setup-copywrite")
  );
});

test("has a custom workflow and README if the project is deprecated", () => {
  const snapshot = synthSnapshot(
    getProject({ isDeprecated: true, deprecationDate: "December 11, 2023" })
  );

  expect(snapshot).toMatchSnapshot();

  expect(JSON.parse(snapshot["package.json"])).toHaveProperty(
    "cdktn.isDeprecated",
    true
  );
  expect(JSON.parse(snapshot["package.json"])).toHaveProperty(
    "cdktf.isDeprecated",
    true
  );

  expect(snapshot["README.md"]).toEqual(
    expect.stringContaining(
      "The CDK Terrain Team made the decision to stop publishing new versions of"
    )
  );

  const release = snapshot[".github/workflows/release.yml"];
  // Registry deprecation is a manual runbook now (see README) -- provider repos
  // hold no NPM_TOKEN, so release.yml must not carry a job that needs one.
  expect(Object.keys(parseYaml(release).jobs)).not.toContain("deprecate");

  const releaseLines = release.split("\n");
  const releaseGoLineIndex = releaseLines.findIndex((line: string) =>
    line.includes("release_go")
  );
  expect(releaseLines.slice(releaseGoLineIndex + 1).join("\n")).toEqual(
    expect.stringContaining(
      "// Deprecated: The CDK Terrain Team is no longer publishing new versions of the prebuilt provider for random."
    )
  );
});

test("override licensee", () => {
  const snapshot = synthSnapshot(
    getProject({ creationYear: 2021, licensee: "Acme Corp" })
  );

  expect(snapshot.LICENSE).toEqual(
    expect.stringContaining("Copyright (c) 2021 Acme Corp")
  );
});

// TODO: Re-enable when Maven requested
test.skip("override maven org", () => {
  const snapshot = synthSnapshot(getProject({ mavenOrg: "gofer" }));

  expect(JSON.parse(snapshot["package.json"])).toHaveProperty(
    "jsii.targets.java.maven.groupId",
    "io.gofer"
  );
  expect(JSON.parse(snapshot["package.json"])).toHaveProperty(
    "jsii.targets.java.package",
    "io.gofer.providers.random_provider"
  );
});

// TODO: Re-enable when Maven requested
test.skip("override maven group id", () => {
  const snapshot = synthSnapshot(getProject({ mavenGroupId: "dev.gofer" }));

  expect(JSON.parse(snapshot["package.json"])).toHaveProperty(
    "jsii.targets.java.maven.groupId",
    "dev.gofer"
  );
  expect(JSON.parse(snapshot["package.json"])).toHaveProperty(
    "jsii.targets.java.package",
    "dev.gofer.providers.random_provider"
  );
});

test("synths with npm trusted publishing enabled", () => {
  const snapshot = synthSnapshot(getProject({ npmTrustedPublishing: true }));

  expect(snapshot).toMatchSnapshot();

  const release = snapshot[".github/workflows/release.yml"];
  // Trusted publishing should set id-token: write permission
  expect(release).toEqual(expect.stringContaining("id-token: write"));
  // Should not reference NPM_TOKEN in the release_npm job
  const releaseLines = release.split("\n");
  const npmJobStart = releaseLines.findIndex((line: string) =>
    line.includes("release_npm:")
  );
  const npmJobEnd = releaseLines.findIndex(
    (line: string, idx: number) => idx > npmJobStart && /^\s{2}\w/.test(line)
  );
  const npmJobSection = releaseLines
    .slice(npmJobStart, npmJobEnd > 0 ? npmJobEnd : undefined)
    .join("\n");
  expect(npmJobSection).not.toEqual(expect.stringContaining("NPM_TOKEN"));
  // Should use Node 24.x for trusted publishing
  expect(npmJobSection).toEqual(expect.stringContaining("24.x"));
});

test("npm trusted publishing is disabled by default", () => {
  const snapshot = synthSnapshot(getProject());

  const release = snapshot[".github/workflows/release.yml"];
  // Default should use NPM_TOKEN
  expect(release).toEqual(expect.stringContaining("NPM_TOKEN"));
});

const releaseJobSection = (release: string, jobName: string): string => {
  const lines = release.split("\n");
  const start = lines.findIndex((line: string) => line.includes(`${jobName}:`));
  const end = lines.findIndex(
    (line: string, idx: number) => idx > start && /^\s{2}\w/.test(line)
  );
  return lines.slice(start, end > 0 ? end : undefined).join("\n");
};

/** Split the release workflow into its individual job bodies, keyed by job id. */
const releaseJobs = (release: string): Record<string, string> => {
  const lines = release.split("\n");
  const jobsAt = lines.findIndex((line) => /^jobs:/.test(line));
  const starts: Array<[string, number]> = [];
  lines.forEach((line, idx) => {
    const match = /^ {2}([A-Za-z_][\w-]*):\s*$/.exec(line);
    if (idx > jobsAt && match) starts.push([match[1], idx]);
  });
  return Object.fromEntries(
    starts.map(([name, start], idx) => [
      name,
      lines
        .slice(start, idx + 1 < starts.length ? starts[idx + 1][1] : undefined)
        .join("\n"),
    ])
  );
};

// package:js only repacks the tarball the build job already produced; every
// other package:* target is a real jsii-pacmak transpile that actually allocates.
test("every workflow that runs pnpm also installs pnpm", () => {
  // The pnpm migration switched the hand-built workflows (provider-upgrade,
  // the since-removed deprecate job) to `pnpm install` but did not add the "Setup pnpm"
  // step projen injects into the workflows it generates itself. Result: exit
  // 127 "pnpm: command not found" on every provider, every day, and it only
  // surfaced once the first scheduled run fired after rollout -- snapshot
  // tests never execute a workflow, so nothing caught it.
  // Both variants are required: provider-upgrade.yml is only generated when the
  // project is NOT deprecated, and a deprecated project's release.yml differs
  // (its Go job still runs the hand-built `pnpm install` pre-publish steps).
  // Checking one snapshot silently skips the other workflow.
  const variants = {
    active: synthSnapshot(getProject()),
    deprecated: synthSnapshot(
      getProject({ isDeprecated: true, deprecationDate: "December 11, 2023" })
    ),
  };

  const offenders: string[] = [];
  const seen: string[] = [];

  for (const [variant, snapshot] of Object.entries(variants)) {
    for (const file of Object.keys(snapshot).filter((f) =>
      f.startsWith(".github/workflows/")
    )) {
      const workflow = parseYaml(snapshot[file]) as {
        jobs?: Record<string, { steps?: { uses?: string; run?: string }[] }>;
      };

      for (const [jobId, job] of Object.entries(workflow.jobs ?? {})) {
        const steps = job.steps ?? [];
        const firstPnpmRun = steps.findIndex((s) =>
          /\bpnpm\b/.test(s.run ?? "")
        );
        if (firstPnpmRun === -1) continue;

        seen.push(`${variant}:${file}:${jobId}`);

        // Scope the check to THIS job, and require the setup to come first.
        // A file-level check is not enough: release.yml already carries
        // projen's own pnpm/action-setup in the regular release job, which
        // once masked a hand-built job (the since-removed deprecate job)
        // missing it entirely -- the exact bug this test exists to catch.
        const setupBefore = steps
          .slice(0, firstPnpmRun)
          .some((s) => (s.uses ?? "").startsWith("pnpm/action-setup"));
        if (!setupBefore) offenders.push(`${variant}:${file}:${jobId}`);
      }
    }
  }

  // Guard the guard: if these jobs stop being generated the test would pass
  // vacuously, which is how the original bug slipped through twice.
  expect(seen).toEqual(
    expect.arrayContaining([
      "active:.github/workflows/provider-upgrade.yml:upgrade",
      "deprecated:.github/workflows/release.yml:release_golang",
    ])
  );
  expect(offenders).toEqual([]);
});

test("provider-upgrade runs on workflowNodeVersion, not the engines floor", () => {
  // provider-upgrade.yml is hand-built and used to read minNodeVersion, so it
  // ran `cdktn get` on the consumer floor (22.11.0) while every projen-built
  // workflow ran workflowNodeVersion. cdktn-cli 0.25.0 declares
  // engines.node >=22.23.4. The specific API that broke on 22.11 is
  // zlib.createZstdDecompress (added in 22.15), which `cdktn get` binds at
  // load, so it crashed with "Cannot read properties of undefined (reading
  // 'bind')" on the first provider that actually had an upgrade to fetch.
  const nodeVersionOf = (snapshot: Record<string, any>) => {
    const workflow = parseYaml(
      snapshot[".github/workflows/provider-upgrade.yml"]
    ) as { jobs: { upgrade: { steps: { uses?: string; with?: any }[] } } };
    return workflow.jobs.upgrade.steps.find((s) =>
      (s.uses ?? "").startsWith("actions/setup-node")
    )?.with?.["node-version"];
  };

  expect(
    nodeVersionOf(
      synthSnapshot(
        getProject({
          minNodeVersion: "22.11.0",
          workflowNodeVersion: "24.18.0",
        })
      )
    )
  ).toBe("24.18.0");
  // Without an explicit workflowNodeVersion, match projen's own fallback.
  expect(
    nodeVersionOf(synthSnapshot(getProject({ minNodeVersion: "22.11.0" })))
  ).toBe("22.11.0");
});

const HEAVY_PACKAGE_TASKS = [
  "package:python",
  "package:java",
  "package:dotnet",
  "package:go",
];

test("heap ceiling leaves headroom and is overridable per provider", () => {
  const heapOf = (snapshot: Record<string, any>) =>
    JSON.parse(snapshot[".projen/tasks.json"]).env.NODE_OPTIONS;

  // Hosted runners are 7GB. Custom runners advertise 32GB but only ~24GB is
  // usable -- Depot reserves 8GB for the RAM-disk-backed disk accelerator. Both
  // defaults must stay strictly under the memory a job can actually get: a
  // ceiling above that is what let jsii-pacmak get OOM-killed instead of
  // collecting, and it is why lowering 31744 -> 28672 (still >24GB) fixed
  // nothing (see #34).
  expect(
    heapOf(synthSnapshot(getProject({ useCustomGithubRunner: true })))
  ).toEqual("--max-old-space-size=20480");
  expect(
    heapOf(synthSnapshot(getProject({ useCustomGithubRunner: false })))
  ).toEqual("--max-old-space-size=6656");

  // A provider that still OOMs on the default can dial it down without
  // forcing every other provider off the shared default. 16384 is the value
  // datadog's package:go was verified passing at.
  expect(
    heapOf(
      synthSnapshot(
        getProject({ useCustomGithubRunner: true, nodeHeapSizeMb: 16384 })
      )
    )
  ).toEqual("--max-old-space-size=16384");

  // The override must apply on hosted runners too, not just custom ones.
  expect(
    heapOf(
      synthSnapshot(
        getProject({ useCustomGithubRunner: false, nodeHeapSizeMb: 4096 })
      )
    )
  ).toEqual("--max-old-space-size=4096");
});

test("rejects a heap override Node could not parse", () => {
  // Node validates --max-old-space-size before running any script, so a bad
  // value here would not fail at synth -- it would break every task in the
  // generated repo with an error pointing nowhere near this option. jsii
  // exposes `number` to Python/Go/Java/.NET, so non-integers are reachable
  // from those runtimes too, not just from a TypeScript typo.
  for (const bad of [1.5, 0, -1, NaN, Infinity]) {
    expect(() =>
      synthSnapshot(getProject({ nodeHeapSizeMb: bad }))
    ).toThrowError(/nodeHeapSizeMb must be a positive safe integer/);
  }

  // Boundary: the smallest legal value must still be accepted.
  expect(() =>
    synthSnapshot(getProject({ nodeHeapSizeMb: 1 }))
  ).not.toThrowError();
});

test("jobs forced onto hosted runners never run a heavy jsii-pacmak task", () => {
  const snapshot = synthSnapshot(
    getProject({
      useCustomGithubRunner: true,
      npmTrustedPublishing: true,
      pypiTrustedPublishing: true,
    })
  );

  // This ceiling is global to .projen/tasks.json, and projen's task runner
  // merges it as `{...process.env, ...taskEnv}` -- so it overrides any ambient,
  // job-level or step-level NODE_OPTIONS. A job we force onto a smaller
  // GitHub-hosted runner therefore inherits a heap ceiling well above that
  // runner's physical RAM, and V8 grows until the kernel OOM-kills it rather
  // than collecting. That is only tolerable for tasks that barely allocate.
  const tasks = JSON.parse(snapshot[".projen/tasks.json"]);
  expect(tasks.env.NODE_OPTIONS).toEqual("--max-old-space-size=20480");

  const jobs = releaseJobs(snapshot[".github/workflows/release.yml"]);
  const hosted = Object.entries(jobs).filter(([, body]) =>
    body.includes("runs-on: ubuntu-latest")
  );
  // npm OIDC is only supported on GitHub-hosted runners, so at least one job is
  // always pinned there. If this is ever empty the test has stopped testing.
  expect(hosted.map(([name]) => name)).toContain("release_npm");

  const offenders = hosted.flatMap(([name, body]) =>
    HEAVY_PACKAGE_TASKS.filter((task) => body.includes(task)).map(
      (task) => `${name} -> ${task}`
    )
  );
  expect(offenders).toEqual([]);
});

test("synths with pypi trusted publishing enabled", () => {
  const snapshot = synthSnapshot(
    getProject({ useCustomGithubRunner: true, pypiTrustedPublishing: true })
  );

  expect(snapshot).toMatchSnapshot();

  const release = snapshot[".github/workflows/release.yml"];
  const pypiJobSection = releaseJobSection(release, "release_pypi");
  // Trusted publishing should set id-token: write permission
  expect(pypiJobSection).toEqual(expect.stringContaining("id-token: write"));
  // Should not reference TWINE credentials in the release_pypi job
  expect(pypiJobSection).not.toEqual(expect.stringContaining("TWINE"));
  // PyPI does not restrict trusted publishing to GitHub-hosted runners, so the
  // job must stay on the custom runner. Moving it would strand package:python
  // (a real jsii-pacmak transpile) with the 28GB heap ceiling that
  // useCustomGithubRunner writes into .projen/tasks.json, on a smaller box.
  expect(pypiJobSection).toEqual(
    expect.stringContaining("runs-on: depot-ubuntu-24.04-8")
  );
  expect(pypiJobSection).not.toEqual(
    expect.stringContaining("runs-on: ubuntu-latest")
  );
});

test("pypi trusted publishing is disabled by default", () => {
  const snapshot = synthSnapshot(getProject());

  const release = snapshot[".github/workflows/release.yml"];
  // Default should use TWINE credentials
  const pypiJobSection = releaseJobSection(release, "release_pypi");
  expect(pypiJobSection).toEqual(expect.stringContaining("TWINE"));
});

test("pypi release stays on the custom runner when trusted publishing is off", () => {
  const snapshot = synthSnapshot(getProject({ useCustomGithubRunner: true }));

  const release = snapshot[".github/workflows/release.yml"];
  const pypiJobSection = releaseJobSection(release, "release_pypi");
  expect(pypiJobSection).toEqual(
    expect.stringContaining("depot-ubuntu-24.04-8")
  );
  expect(pypiJobSection).not.toEqual(expect.stringContaining("ubuntu-latest"));
});

test.each([
  ["active", {}],
  ["deprecated", { isDeprecated: true, deprecationDate: "December 11, 2023" }],
])(
  "%s project with npm trusted publishing has no deprecate job and no NPM_TOKEN",
  (_variant, extra) => {
    const snapshot = synthSnapshot(
      getProject({ ...extra, npmTrustedPublishing: true })
    );

    const release = snapshot[".github/workflows/release.yml"];
    // The automated npm-deprecate job was the last NPM_TOKEN consumer once npm
    // publishing moved to OIDC; deprecation is a manual runbook now (README).
    expect(Object.keys(parseYaml(release).jobs)).not.toContain("deprecate");
    expect(release).not.toEqual(expect.stringContaining("NPM_TOKEN"));
  }
);

// cdktn-repository-manager puts the fleet's publishing jobs behind a GitHub
// deployment environment by passing projen's own `releaseEnvironment` through
// .projenrc.js; nothing in this class may swallow it on the way to super().
test("projen's releaseEnvironment reaches every publishing job", () => {
  const jobs = parseYaml(
    synthSnapshot(getProject({ releaseEnvironment: "release" }))[
      ".github/workflows/release.yml"
    ]
  ).jobs as Record<string, { environment?: unknown }>;

  const publishJobs = [
    "release_npm",
    "release_pypi",
    "release_maven",
    "release_nuget",
    "release_golang",
    "release_github",
  ];
  // Guard the guard: a job that stopped being generated would pass vacuously.
  expect(Object.keys(jobs)).toEqual(expect.arrayContaining(publishJobs));
  for (const name of publishJobs) {
    expect([name, jobs[name].environment]).toEqual([name, "release"]);
  }
  // The build job only uploads an artifact; it stays outside the environment
  // so a run that cannot enter it still builds.
  expect(jobs.release.environment).toBeUndefined();
});

// publib >= 0.3.9 adds the `x-access-token:` username itself, and the job runs
// `publib@latest`; a second prefix here makes every Go push fail auth.
test("Go publish passes publib the bare App token", () => {
  const jobs = parseYaml(
    synthSnapshot(getProject())[".github/workflows/release.yml"]
  ).jobs as Record<
    string,
    { steps: { run?: string; env?: Record<string, string> }[] }
  >;

  const publish = jobs.release_golang.steps.find((s) =>
    s.run?.includes("publib-golang")
  );
  expect(publish?.env?.GITHUB_TOKEN).toEqual(
    "${{ steps.generate_token.outputs.token }}"
  );
});

// NuGet.org expired the long-lived API keys on 2026-11-01, so the job mints a
// short-lived one per run. publib's own trusted-publisher mode is not used: it
// installs its OIDC helper with `pip install --user`, which PEP 668 refuses.
test("NuGet publish mints a short-lived key instead of reading a secret", () => {
  const release = synthSnapshot(getProject())[
    ".github/workflows/release.yml"
  ] as string;
  const nuget = parseYaml(release).jobs.release_nuget as {
    permissions: Record<string, string>;
    steps: {
      id?: string;
      uses?: string;
      with?: Record<string, string>;
      run?: string;
      env?: Record<string, string>;
    }[];
  };

  // Without this the runner has no token endpoint to mint from.
  expect(nuget.permissions["id-token"]).toEqual("write");

  const login = nuget.steps.find((s) => s.uses?.startsWith("NuGet/login"));
  // The nuget.org username of whoever created the trust policy, which only a
  // secret can carry -- it is not the owning org, nor `nugetOrg`.
  expect(login?.with?.user).toEqual("${{ secrets.NUGET_USERNAME }}");
  // Pinned by SHA, like every other action this project emits.
  expect(login?.uses).toMatch(/^NuGet\/login@[0-9a-f]{40}$/);

  const publish = nuget.steps.find((s) => s.run?.includes("publib-nuget"));
  // Asserted against the login step's own id, not a literal: a renamed or
  // dropped id would otherwise leave the reference pointing at no step while
  // this test still passed.
  expect(login?.id).toBeDefined();
  expect(publish?.env?.NUGET_API_KEY).toEqual(
    `\${{ steps.${login!.id}.outputs.NUGET_API_KEY }}`
  );
  // The key has to be minted before the publish that spends it.
  expect(nuget.steps.indexOf(login!)).toBeLessThan(
    nuget.steps.indexOf(publish!)
  );
  // No job may still reach for the expired key.
  expect(release).not.toContain("secrets.NUGET_API_KEY");
});

// The publish jobs check out into `.repo` and move the artifact to `dist.old`,
// so as projen generates it the failed-release issue never opens.
test("every publish job can open its failed-release issue", () => {
  const jobs = parseYaml(
    synthSnapshot(getProject())[".github/workflows/release.yml"]
  ).jobs as Record<
    string,
    {
      steps: {
        id?: string;
        name?: string;
        run?: string;
        env?: Record<string, string>;
      }[];
    }
  >;

  const publishJobs = [
    "release_npm",
    "release_pypi",
    "release_maven",
    "release_nuget",
    "release_golang",
    "release_github",
  ];
  for (const name of publishJobs) {
    const steps = jobs[name].steps;
    const extractVersion = steps.find((s) => s.id === "extract-version");
    const createIssue = steps.find((s) => s.name === "Create Issue");

    expect([name, extractVersion?.run]).toEqual([
      name,
      'echo "VERSION=$(cat dist.old/version.txt 2>/dev/null || cat dist/version.txt)" >> $GITHUB_OUTPUT',
    ]);
    expect([name, createIssue?.env?.GH_REPO]).toEqual([
      name,
      "${{ github.repository }}",
    ]);
    // The label has to exist before `gh issue create` will accept it. How the
    // step behaves when either call fails is in publish-failure-issue.test.ts.
    expect([name, createIssue?.run]).toEqual([
      name,
      expect.stringMatching(/^gh label create "failed-release" .*--force \\\n/),
    ]);
    expect([name, createIssue?.run]).toEqual([
      name,
      expect.stringContaining('gh issue create --title "Publishing v$VERSION'),
    ]);
  }
});

test("with minNodeVersion", () => {
  const snapshot = synthSnapshot(
    getProject({
      useCustomGithubRunner: false,
      terraformProvider: "vancluever/acme@~> 2.10",
      cdktnVersion: "^0.20.0",
      constructsVersion: "^10.3.0",
      minNodeVersion: "18.12.0",
      jsiiVersion: "~5.3.0",
      typescriptVersion: "~5.3.0", // NOTE: this should be the same major/minor version as JSII
      devDeps: ["@cdktn/provider-project@^0.5.0"],
      isDeprecated: false,
    })
  );

  expect(snapshot).toMatchSnapshot();
});

test("deprecated cdktfVersion option still works as alias for cdktnVersion", () => {
  const snapshot = synthSnapshot(
    getProject({ cdktfVersion: "0.21.0", cdktnVersion: undefined as any })
  );

  const packageJson = JSON.parse(snapshot["package.json"]);
  // Should use cdktn as peer dep (not cdktf), even when configured via the old option name
  expect(packageJson.peerDependencies).toHaveProperty("cdktn", "0.21.0");
  expect(packageJson.peerDependencies).not.toHaveProperty("cdktf");
  expect(packageJson.devDependencies).toHaveProperty("cdktn", "0.21.0");
  expect(packageJson.devDependencies).toHaveProperty("cdktn-cli", "0.21.0");
  expect(packageJson.devDependencies).not.toHaveProperty("cdktf");
  expect(packageJson.devDependencies).not.toHaveProperty("cdktf-cli");
});

test("first-party packages are exempt from the upgrade cooldown", () => {
  const snapshot = synthSnapshot(getProject());
  const workspace = parseYaml(snapshot["pnpm-workspace.yaml"]);

  // The cooldown reaches the upgrade task as a `pnpm update` flag; pnpm reads the
  // exclusion list from pnpm-workspace.yaml, so both halves have to line up or a
  // release of this template cannot reach provider repos for four days.
  expect(
    JSON.parse(snapshot[".projen/tasks.json"]).tasks.upgrade.steps
  ).toEqual(
    expect.arrayContaining([
      {
        execArgs: expect.arrayContaining([
          "pnpm",
          "update",
          "--config.minimum-release-age=5760",
        ]),
      },
    ])
  );
  // The whole scope, not the individual names: cdktn-cli pins its @cdktn siblings
  // exactly, so exempting the CLI while gating what it pins leaves nothing that
  // satisfies both and resolution fails outright.
  const exclude: string[] = workspace.minimumReleaseAgeExclude;
  expect(exclude).toEqual(["@cdktn/*", "cdktn", "cdktn-cli"]);

  // Holds as the list grows, which the exact match above does not: the waiver
  // never widens past the first-party scope, so third-party transitives of the
  // exempt packages keep waiting out the cooldown.
  expect(exclude).not.toContain("*");
  expect(
    exclude.filter((e) => e.includes("*") && !e.startsWith("@cdktn/"))
  ).toEqual([]);
});

test("transitive packages with advisories get upgraded after a dep upgrade", () => {
  const snapshot = synthSnapshot(getProject());
  const tasks = JSON.parse(snapshot[".projen/tasks.json"]).tasks;

  // `pnpm update` only re-resolves what it is named, and the upgrade task names
  // direct deps only -- so a transitive package stays pinned in the lockfile even
  // with a patch in range, while `auditDeps` fails every build on it. undici
  // GHSA-rfgv-xxqx-mfg5 did that to all 31 provider repos.
  expect(tasks["post-upgrade"].steps).toEqual([
    { exec: "node ./scripts/upgrade-vulnerable-transitives.js" },
  ]);

  const script = snapshot["scripts/upgrade-vulnerable-transitives.js"];
  expect(script).toBeDefined();
  // --depth Infinity is the part that lets a transitive package be named at all;
  // without it the update silently does nothing.
  expect(script).toContain('"--depth"');
  expect(script).toContain("Infinity");
});

test("the transitive upgrade matches the gate and cooldown it exists to satisfy", () => {
  const snapshot = synthSnapshot(getProject());
  const script = snapshot["scripts/upgrade-vulnerable-transitives.js"];

  // If these drift from auditDepsOptions.level / the `pnpm update` cooldown, the
  // script either misses advisories the gate fails on or installs versions the
  // cooldown forbids.
  expect(script).toContain('const AUDIT_LEVEL = "high"');
  expect(script).toContain('const MINIMUM_RELEASE_AGE = "5760"');
  expect(
    JSON.parse(snapshot[".projen/tasks.json"]).tasks.upgrade.steps
  ).toEqual(
    expect.arrayContaining([
      {
        execArgs: expect.arrayContaining(["--config.minimum-release-age=5760"]),
      },
    ])
  );
});

test("deprecated projects get no transitive upgrade, having no upgrade task", () => {
  const snapshot = synthSnapshot(getProject({ isDeprecated: true }));

  expect(snapshot["scripts/upgrade-vulnerable-transitives.js"]).toBeUndefined();
  expect(
    JSON.parse(snapshot[".projen/tasks.json"]).tasks["post-upgrade"]?.steps
  ).toBeUndefined();
});

test("projen's own range leaves room for the cooldown to resolve", () => {
  const snapshot = synthSnapshot(getProject());
  const range: string = JSON.parse(snapshot["package.json"]).devDependencies
    .projen;

  // Unset, projen pins itself at `^<exact version that synthed the repo>`, which
  // admits one version. Bootstrap within four days of a projen release and
  // `pnpm update` has nothing in range that clears the cooldown -- the whole task
  // dies with ERR_PNPM_NO_MATURE_MATCHING_VERSION, as awscc's did on 2026-08-10.
  expect(range).not.toBe("*");

  // Read from *our* package.json, not `require("projen/package.json")`: the
  // latter is what the implementation used to do, and it resolves in whichever
  // node_modules the synth runs from. Reading the right source here is not proof
  // on its own -- the two are equal in CI, so this test passes either way. See
  // projen-range-source.test.ts, which mocks them apart.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const own = require("../package.json");
  const declared: string = own.peerDependencies.projen;
  const floor = /^>=(\d+\.\d+\.\d+) </.exec(declared)![1];

  // projen pins the dev copy to the peer floor (JSII6), so the floor is also what
  // CI compiled and snapshotted against. Assert that here rather than inferring it.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const installed = require("projen/package.json").version;
  expect(installed).toBe(floor);

  // The invariant, not the format string: the fleet resolves the projen this
  // package was compiled against, and nothing above it. src/index.ts has the
  // two incidents that set the ceiling.
  expect(satisfies(floor, range)).toBe(true);
  expect(satisfies(inc(floor, "patch")!, range)).toBe(false);
  expect(satisfies(inc(floor, "minor")!, range)).toBe(false);

  // Not an exact pin: the matured patches below the floor are what `pnpm update`
  // resolves during the cooldown. A `.0` floor collapses the range to a single
  // version and brings awscc's ERR_PNPM_NO_MATURE_MATCHING_VERSION back, so the
  // peer range in .projenrc.ts must name a patch >= 1.
  const [major, minor, patch] = floor.split(".");
  expect(Number(patch)).toBeGreaterThan(0);
  expect(satisfies(`${major}.${minor}.0`, range)).toBe(true);

  // Setting `projenVersion` takes projen out of the ncu `--target=minor` step,
  // which only rewrites deps recorded as `*`, so nothing automated moves the
  // fleet's projen. That freeze is the point. The synth itself runs under
  // whatever cdktn-repository-manager's `pnpm add -D projen@<version>` installed,
  // which is pinned exactly and moves with the peer range above.
  const ncuStep = JSON.parse(snapshot[".projen/tasks.json"])
    .tasks.upgrade.steps.map(
      (step: { execArgs?: string[] }) => step.execArgs ?? []
    )
    .find((args: string[]) => args.includes("npm-check-updates@20"));
  expect(ncuStep.join(" ")).not.toContain("projen");
});

test("a failed upgrade run opens an issue instead of failing silently", () => {
  const snapshot = synthSnapshot(getProject());
  const workflow = parseYaml(snapshot[".github/workflows/upgrade-main.yml"]);
  const job = workflow.jobs.upgrade_failure_issue;

  // Weekly cadence is only tolerable if a failure is noticed -- otherwise one
  // silent break costs a week of dependency movement, as it did for awscc.
  expect(job).toBeDefined();
  expect(job.needs).toBe("upgrade");
  // always(), or a failed `upgrade` would skip this along with it.
  expect(job.if).toContain("always()");
  expect(job.if).toContain("needs.upgrade.result == 'failure'");

  const step = job.steps[0];
  // No checkout: `gh` has no remote to infer the repo from, and a checkout
  // failure is one of the failures this has to be able to report.
  expect(step.env.GH_REPO).toBe("${{ github.repository }}");
  expect(step.run).toContain("gh issue list --label failed-upgrade");
  expect(step.run).toContain("gh issue create");
});

test("an open failure issue tracks the upgrade's current state", () => {
  const snapshot = synthSnapshot(getProject());
  const workflow = parseYaml(snapshot[".github/workflows/upgrade-main.yml"]);
  const job = workflow.jobs.upgrade_failure_issue;
  const run: string = job.steps[0].run;

  // Deduplicating on an open issue is only safe if something closes it. Nothing
  // did until 2026-12-29: acme filed one issue on 2026-11-23, then failed four
  // more Mondays -- the projen 0.105 breakage included -- and filed nothing,
  // because the dedup saw its own five-week-old issue and skipped.
  expect(job.if).toContain("needs.upgrade.result == 'success'");
  expect(step0Env(job).UPGRADE_RESULT).toBe("${{ needs.upgrade.result }}");
  expect(run).toContain("gh issue close");
  // A repeat failure leaves a trace rather than skipping, so a long outage and a
  // stale issue stop looking identical.
  expect(run).toContain("gh issue comment");

  // `cancelled` and `skipped` must not close anything -- neither says the
  // upgrade is healthy.
  expect(job.if).not.toContain("cancelled");
  expect(job.if).not.toContain("needs.upgrade.result != 'failure'");

  // Actions runs this with `bash -e`, so an aborting lookup is the failure mode
  // being fixed. Both reads degrade toward over-reporting instead.
  expect(run).toContain("--force || true");
  expect(run).toMatch(/gh issue list[^\n]*\|\| true\)/);
});

function step0Env(job: { steps: { env: Record<string, string> }[] }) {
  return job.steps[0].env;
}

test("the notification job cannot reach the upgrade job's privileges", () => {
  const snapshot = synthSnapshot(getProject());
  const jobs = parseYaml(snapshot[".github/workflows/upgrade-main.yml"]).jobs;

  // Permissions are job-wide. Granting `issues: write` on `upgrade` would expose
  // that scope to the persisted checkout credential while dependency lifecycle
  // scripts and `projen upgrade` run, so it belongs on a job that checks nothing
  // out and runs no repository code.
  expect(jobs.upgrade.permissions.issues).toBeUndefined();
  expect(jobs.upgrade_failure_issue.permissions).toEqual({ issues: "write" });

  const steps = jobs.upgrade_failure_issue.steps;
  expect(steps).toHaveLength(1);
  expect(JSON.stringify(steps)).not.toContain("actions/checkout");
  expect(JSON.stringify(steps)).not.toContain("pnpm");
});

test("the cooldown is moot for deprecated projects, which have no upgrade task", () => {
  const snapshot = synthSnapshot(getProject({ isDeprecated: true }));

  expect(JSON.parse(snapshot[".projen/tasks.json"]).tasks).not.toHaveProperty(
    "upgrade"
  );
});

test("struct dedup reaches every binding regeneration through the fetch task", () => {
  const tasksOf = (snapshot: Record<string, any>) =>
    JSON.parse(snapshot[".projen/tasks.json"]);

  const off = tasksOf(synthSnapshot(getProject()));
  expect(JSON.stringify(off)).not.toContain("CDKTN_STRUCT_DEDUP_MODE");

  const on = tasksOf(
    synthSnapshot(getProject({ structDedup: { mode: StructDedupMode.COMPAT } }))
  );
  expect(on.tasks.fetch.env).toHaveProperty(
    "CDKTN_STRUCT_DEDUP_MODE",
    "compat"
  );
  expect(on.tasks.fetch.env).toHaveProperty(
    "CDKTN_STRUCT_DEDUP_REGISTRY",
    "struct-registry.txt"
  );
  // Scoped to fetch: nothing else runs the generator.
  expect(on.env).not.toHaveProperty("CDKTN_STRUCT_DEDUP_MODE");
  expect(on.env).not.toHaveProperty("CDKTN_STRUCT_DEDUP_REGISTRY");
});

test("struct dedup checks the registry before every compile", () => {
  const off = synthSnapshot(getProject());
  expect(off).not.toHaveProperty(["scripts/check-struct-registry.js"]);
  expect(JSON.parse(off[".projen/tasks.json"]).tasks).not.toHaveProperty(
    "check-struct-registry"
  );

  const on = synthSnapshot(
    getProject({ structDedup: { mode: StructDedupMode.COMPAT } })
  );
  const tasks = JSON.parse(on[".projen/tasks.json"]).tasks;
  expect(on).toHaveProperty(["scripts/check-struct-registry.js"]);
  expect(tasks["check-struct-registry"].steps).toEqual([
    { exec: "node scripts/check-struct-registry.js" },
  ]);
  expect(tasks["pre-compile"].steps).toContainEqual({
    spawn: "check-struct-registry",
  });
  expect(on[".npmignore"]).toContain("/struct-registry.txt");
});

test("rejects an unknown struct dedup mode", () => {
  expect(() =>
    synthSnapshot(getProject({ structDedup: { mode: "compta" as any } }))
  ).toThrowError(/structDedup.mode must be one of compat/);
});
