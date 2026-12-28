/**
 * Copyright (c) HashiCorp, Inc.
 * SPDX-License-Identifier: MPL-2.0
 */

import { spawnSync } from "child_process";
import * as os from "os";
import * as path from "path";
import * as fs from "fs-extra";
import { parse as parseYaml } from "yaml";
import { GoModuleGrouping, GoModuleSplitOptions } from "../src";
import { synthSnapshot } from "./util/synth";
import { getProject } from "./util/test-project";

const GROUPS_SCRIPT = "scripts/go-module-groups.js";
const SPLIT_SCRIPT = "scripts/split-go-modules.js";
const PUBLISH_SCRIPT = "scripts/publish-go-modules.js";
const MAPPING = "go-module-groups.json";
const REPO = "github.com/cdktn-io/cdktn-provider-awscc-go";
const SEGMENT: GoModuleSplitOptions = {
  grouping: GoModuleGrouping.NAME_SEGMENT,
};

// The publish tests drive a real git remote with a shell hook.
const describeOnPosix = process.platform === "win32" ? describe.skip : describe;

let repo: string;

/** A provider repo holding the generated scripts. */
const makeRepo = (split: GoModuleSplitOptions = SEGMENT) => {
  const files = synthSnapshot(
    getProject({
      terraformProvider: "hashicorp/awscc@~>1.0",
      goModuleSplit: split,
    })
  );
  repo = fs.mkdtempSync(path.join(os.tmpdir(), "go-modules-"));
  for (const f of [GROUPS_SCRIPT, SPLIT_SCRIPT, PUBLISH_SCRIPT]) {
    fs.outputFileSync(path.join(repo, f), files[f]);
  }
};

const run = (
  script: string,
  args: string[] = [],
  env: Record<string, string> = {}
) =>
  spawnSync(process.execPath, [path.join(repo, script), ...args], {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });

const mapping = () => fs.readJsonSync(path.join(repo, MAPPING));
const writeMapping = (m: Record<string, string>) =>
  fs.writeJsonSync(path.join(repo, MAPPING), m);

afterEach(() => repo && fs.removeSync(repo));

describe(GROUPS_SCRIPT, () => {
  const srcTypes = (...types: string[]) => {
    for (const t of types) {
      fs.outputFileSync(
        path.join(repo, "src", t, "index.ts"),
        `export class X { public static readonly tfResourceType = "${t}"; }\n`
      );
    }
    fs.outputFileSync(
      path.join(repo, "src", "provider", "index.ts"),
      'export class P { public static readonly tfResourceType = "awscc"; }\n'
    );
  };

  /** Provider source checkout standing in for the sparse clone. */
  const source = (files: Record<string, string>) => {
    const dir = path.join(repo, "provider-source");
    fs.mkdirpSync(dir);
    for (const [f, c] of Object.entries(files)) {
      fs.outputFileSync(path.join(dir, f), c);
    }
    return { GO_MODULE_GROUPS_SOURCE: dir };
  };

  test("name segment: writes a sorted mapping of every type", () => {
    makeRepo();
    srcTypes("awscc_s3_bucket", "awscc_ec2_instance", "awscc_ec2_vpc");
    const res = run(GROUPS_SCRIPT);
    expect(res.status).toEqual(0);
    expect(fs.readFileSync(path.join(repo, MAPPING), "utf8")).toEqual(
      JSON.stringify(
        {
          awscc_ec2_instance: "ec2",
          awscc_ec2_vpc: "ec2",
          awscc_s3_bucket: "s3",
        },
        null,
        2
      ) + "\n"
    );
  });

  test("existing entries never move; vanished types are dropped", () => {
    makeRepo();
    srcTypes("awscc_s3_bucket", "awscc_ec2_instance");
    writeMapping({ awscc_ec2_instance: "compute", awscc_gone_thing: "gone" });
    const res = run(GROUPS_SCRIPT);
    expect(res.status).toEqual(0);
    expect(mapping()).toEqual({
      awscc_ec2_instance: "compute",
      awscc_s3_bucket: "s3",
    });
    expect(res.stdout).toContain("+ awscc_s3_bucket -> s3");
    expect(res.stdout).toContain("- awscc_gone_thing");
  });

  test("aws names_data: longest prefix, split_package, then the service directory", () => {
    makeRepo({ grouping: GoModuleGrouping.AWS_NAMES_DATA });
    srcTypes(
      "aws_instance",
      "aws_ebs_volume",
      "aws_ec2_fleet",
      "aws_lb_hosted_zone_id",
      "aws_child_thing",
      "aws_parent_thing"
    );
    const env = source({
      "names/data/names_data.hcl": [
        'service "ec2" {',
        "  resource_prefix {",
        '    actual  = "aws_(ec2_fleet|instance)"',
        '    correct = "aws_ec2_"',
        "  }",
        '  sub_service "ec2ebs" {',
        "    resource_prefix {",
        '      actual  = "aws_(ebs_|volume_attach)"',
        '      correct = "aws_ec2ebs_"',
        "    }",
        '    split_package = "ec2"',
        "  }",
        "}",
        'service "ebs" {',
        "  resource_prefix {",
        '    correct = "aws_ebs_"',
        "  }",
        "}",
        // Attributes after a sub_service belong to its parent again.
        'service "parent" {',
        '  sub_service "child" {',
        "    resource_prefix {",
        '      correct = "aws_child_"',
        "    }",
        "  }",
        "  resource_prefix {",
        '    correct = "aws_parent_"',
        "  }",
        '  split_package = "parentpkg"',
        "}",
        'service "elbv2" {',
        "  resource_prefix {",
        '    actual = "aws_(a?lb\\\\b|lb_listener)"',
        "  }",
        "}",
      ].join("\n"),
      "internal/service/elbv2/service_package_gen.go":
        'TypeName: "aws_lb_hosted_zone_id",\n',
    });
    const res = run(GROUPS_SCRIPT, [], env);
    expect(res.stderr).toEqual("");
    expect(mapping()).toEqual({
      aws_child_thing: "child",
      aws_ebs_volume: "ec2",
      aws_ec2_fleet: "ec2",
      aws_instance: "ec2",
      aws_lb_hosted_zone_id: "elbv2",
      aws_parent_thing: "parentpkg",
    });
  });

  test("services directory: the package that registers the type", () => {
    makeRepo({
      grouping: GoModuleGrouping.SERVICES_DIRECTORY,
      servicesPath: "google-beta/services",
    });
    srcTypes("google_compute_instance", "google_compute_instance_iam_member");
    const env = source({
      "google-beta/services/compute/resource_compute_instance.go":
        'registry.Schema{\n\tName: "google_compute_instance",\n}.Register()\n',
      "google-beta/services/compute/iam_compute_instance.go":
        'registry.Schema{\n\tName:        "google_compute_instance_iam_member",\n}.Register()\n',
      "google-beta/services/aaa/thing_test.go":
        'Name: "google_compute_instance",\n',
    });
    const res = run(GROUPS_SCRIPT, [], env);
    expect(res.stderr).toEqual("");
    expect(mapping()).toEqual({
      google_compute_instance: "compute",
      google_compute_instance_iam_member: "compute",
    });
  });

  test("fails on a type no convention places, keeping the mapping", () => {
    makeRepo({ grouping: GoModuleGrouping.SERVICES_DIRECTORY });
    srcTypes("awscc_mystery_thing");
    writeMapping({});
    const res = run(GROUPS_SCRIPT, [], source({}));
    expect(res.status).not.toEqual(0);
    expect(res.stderr).toContain("awscc_mystery_thing");
    expect(res.stderr).toContain("by hand");
    expect(mapping()).toEqual({});
  });
});

describe(SPLIT_SCRIPT, () => {
  let distGo: string;

  const resourceFile = (
    pkg: string,
    kind: string,
    tfType: string,
    suffix: string
  ) => `
package ${pkg}

import (
	_init_ "${REPO}/awscc${suffix}/jsii"
	"${REPO}/awscc${suffix}/${pkg}/internal"
)

// Represents a {@link https://registry.terraform.io/providers/hashicorp/awscc/1.111.0/docs/${kind}/x ${tfType}}.
type X interface{}
`;

  const setup = (version = "2.1.0") => {
    makeRepo();
    distGo = path.join(repo, "dist", "go");
    const major = Number(version.split(".")[0]);
    const suffix = major > 1 ? `/v${major}` : "";
    const base = path.join(distGo, "awscc");
    fs.outputFileSync(
      path.join(base, "go.mod"),
      `module ${REPO}/awscc${suffix}\n\ngo 1.26\n\nrequire (\n\tgithub.com/aws/jsii-runtime-go v1.142.0\n\tgithub.com/open-constructs/cdk-terrain-go/cdktn v0.25.0\n)\n`
    );
    fs.outputFileSync(path.join(base, "version"), version);
    fs.outputFileSync(path.join(base, "LICENSE"), "MPL");
    fs.outputFileSync(path.join(base, "README.md"), "readme");
    fs.outputFileSync(path.join(base, "jsii", "jsii.go"), "package jsii\n");
    fs.outputFileSync(
      path.join(base, "provider", "Provider.go"),
      "package provider\n// Represents a provider.\n"
    );
    const resources: [string, string, string][] = [
      ["ec2instance", "resources", "awscc_ec2_instance"],
      ["dataawsccec2instance", "data-sources", "awscc_ec2_instance"],
      ["s3bucket", "resources", "awscc_s3_bucket"],
    ];
    for (const [pkg, kind, tfType] of resources) {
      fs.outputFileSync(
        path.join(base, pkg, "Main.go"),
        resourceFile(pkg, kind, tfType, suffix)
      );
      fs.outputFileSync(
        path.join(base, pkg, "AAA__checks.go"),
        `package ${pkg}\n// Represents a {@link https://registry.terraform.io/providers/a/b/c/docs/resources/zz awscc_zz_top}\n`
      );
      fs.outputFileSync(
        path.join(base, pkg, "internal", "types.go"),
        "package internal\n"
      );
    }
  };

  const split = (env: Record<string, string> = {}) =>
    run(SPLIT_SCRIPT, [distGo], env);
  const read = (...p: string[]) =>
    fs.readFileSync(path.join(distGo, ...p), "utf8");

  test("recognises jsii's piped doc links", () => {
    setup();
    for (const pkg of ["ec2instance", "dataawsccec2instance", "s3bucket"]) {
      const file = path.join(distGo, "awscc", pkg, "Main.go");
      const text = fs.readFileSync(file, "utf8");
      const piped = text.replace(/(\{@link \S+) (\w+\})/, "$1 | $2");
      expect(piped).not.toEqual(text);
      fs.writeFileSync(file, piped);
    }
    const res = split();
    expect(res.stderr).toEqual("");
    expect(fs.readdirSync(distGo).sort()).toEqual(["awscc", "ec2", "s3"]);
  });

  test("moves resource packages into one module per group", () => {
    setup();
    const res = split();
    expect(res.stderr).toEqual("");
    expect(res.status).toEqual(0);

    expect(fs.readdirSync(distGo).sort()).toEqual(["awscc", "ec2", "s3"]);
    expect(fs.readdirSync(path.join(distGo, "awscc")).sort()).toEqual([
      "LICENSE",
      "README.md",
      "go.mod",
      "jsii",
      "provider",
      "version",
    ]);
    expect(fs.readdirSync(path.join(distGo, "ec2")).sort()).toEqual([
      "LICENSE",
      "dataawsccec2instance",
      "ec2instance",
      "go.mod",
      "version",
    ]);
    expect(read("ec2", "go.mod")).toEqual(
      [
        `module ${REPO}/ec2/v2`,
        "",
        "go 1.26",
        "",
        "require (",
        `\t${REPO}/awscc/v2 v2.1.0`,
        "\tgithub.com/aws/jsii-runtime-go v1.142.0",
        "\tgithub.com/open-constructs/cdk-terrain-go/cdktn v0.25.0",
        ")",
        "",
      ].join("\n")
    );
    expect(read("ec2", "version")).toEqual("2.1.0");
  });

  test("rewrites a moved package's own imports and leaves the base's", () => {
    setup();
    expect(split().status).toEqual(0);
    const main = read("ec2", "ec2instance", "Main.go");
    expect(main).toContain(`"${REPO}/ec2/v2/ec2instance/internal"`);
    expect(main).toContain(`_init_ "${REPO}/awscc/v2/jsii"`);
  });

  test("omits the major suffix below v2", () => {
    setup("1.4.0");
    expect(split().status).toEqual(0);
    expect(read("s3", "go.mod")).toMatch(
      new RegExp(`^module ${REPO}/s3\n[\\s\\S]*\t${REPO}/awscc v1\\.4\\.0\n`)
    );
    expect(read("s3", "s3bucket", "Main.go")).toContain(
      `"${REPO}/s3/s3bucket/internal"`
    );
  });

  test("the mapping file wins over the convention", () => {
    setup();
    writeMapping({ awscc_ec2_instance: "compute", awscc_s3_bucket: "s3" });
    const res = split();
    expect(res.status).toEqual(0);
    expect(fs.readdirSync(distGo).sort()).toEqual(["awscc", "compute", "s3"]);
  });

  test("fails on a type missing from the mapping file", () => {
    setup();
    writeMapping({ awscc_ec2_instance: "compute" });
    const res = split();
    expect(res.status).not.toEqual(0);
    expect(res.stderr).toContain(
      "1 types not in go-module-groups.json; run fetch to record them: awscc_s3_bucket"
    );
  });

  test("without a mapping file, the convention places every type", () => {
    setup();
    const res = split();
    expect(res.status).toEqual(0);
    expect(fs.readdirSync(distGo).sort()).toEqual(["awscc", "ec2", "s3"]);
    expect(res.stdout).toContain("no go-module-groups.json yet, 2 types");
  });

  test("refuses a group that is not a valid path element", () => {
    setup();
    writeMapping({ awscc_ec2_instance: "EC2", awscc_s3_bucket: "s3" });
    const res = split();
    expect(res.status).not.toEqual(0);
    expect(res.stderr).toContain('awscc_ec2_instance (invalid group "EC2")');
  });

  test("refuses imports between groups", () => {
    setup();
    fs.appendFileSync(
      path.join(distGo, "awscc", "s3bucket", "Main.go"),
      `import _ "${REPO}/awscc/v2/ec2instance"\n`
    );
    const res = split();
    expect(res.status).not.toEqual(0);
    expect(res.stderr).toContain("imports ec2instance from group ec2");
  });

  test("refuses imports from the base module into a group", () => {
    setup();
    fs.appendFileSync(
      path.join(distGo, "awscc", "provider", "Provider.go"),
      `import _ "${REPO}/awscc/v2/s3bucket"\n`
    );
    const res = split();
    expect(res.status).not.toEqual(0);
    expect(res.stderr).toContain("imports s3bucket from group s3");
  });

  test("fails when a module is still over the proxy limit", () => {
    setup();
    const res = split({ SPLIT_GO_MODULES_MAX_BYTES: "100" });
    expect(res.status).not.toEqual(0);
    expect(res.stderr).toContain("over the 100 byte proxy limit");
  });

  test("fails when no resource package is recognised", () => {
    setup();
    for (const pkg of ["ec2instance", "dataawsccec2instance", "s3bucket"]) {
      fs.writeFileSync(
        path.join(distGo, "awscc", pkg, "Main.go"),
        `package ${pkg}\n`
      );
    }
    const res = split();
    expect(res.status).not.toEqual(0);
    expect(res.stderr).toContain("no resource packages recognised");
  });
});

// Trimmed jsii-pacmak output of @cdktn/provider-awscc 2.1.0, minus its tarball.
const FIXTURE = path.join(__dirname, "fixtures", "go-awscc");
const goVersion = spawnSync("go", ["env", "GOVERSION"], { encoding: "utf8" });
const describeWithGo =
  goVersion.status === 0 && !goVersion.error ? describe : describe.skip;

describeWithGo("split of real jsii-pacmak output", () => {
  /**
   * Lists every package of each module offline: the base module and every
   * external requirement are replaced by local directories, the latter with
   * stub packages.
   */
  const listModules = (distGo: string, modules: string[]) => {
    const goLine = `go ${/^go(\d+\.\d+)/.exec(goVersion.stdout.trim())![1]}`;
    const baseMod = fs.readFileSync(
      path.join(distGo, "awscc", "go.mod"),
      "utf8"
    );
    const external = [...baseMod.matchAll(/^\t(\S+) v\S+$/gm)].map((m) => m[1]);
    const imports = new Set<string>();
    for (const m of modules) {
      for (const f of fs.readdirSync(path.join(distGo, m), {
        recursive: true,
      })) {
        if (!String(f).endsWith(".go")) continue;
        const src = fs.readFileSync(path.join(distGo, m, String(f)), "utf8");
        for (const i of src.matchAll(/^\s*(?:[\w.]+\s+)?"([^"\s]+)"\s*$/gm)) {
          imports.add(i[1]);
        }
      }
    }
    const replaces = [
      `replace ${REPO}/awscc/v2 => ${path.join(distGo, "awscc")}`,
    ];
    external.forEach((mod, n) => {
      const dir = path.join(repo, "stubs", String(n));
      fs.outputFileSync(path.join(dir, "go.mod"), `module ${mod}\n\ngo 1.21\n`);
      for (const i of imports) {
        if (i === mod || i.startsWith(`${mod}/`)) {
          fs.outputFileSync(
            path.join(dir, i.slice(mod.length), "stub.go"),
            "package stub\n"
          );
        }
      }
      replaces.push(`replace ${mod} => ${dir}`);
    });

    // The fixture's go directive may be newer than the local toolchain.
    for (const m of modules) {
      const goMod = path.join(distGo, m, "go.mod");
      fs.writeFileSync(
        goMod,
        fs.readFileSync(goMod, "utf8").replace(/^go \S+$/m, goLine)
      );
    }
    const listed: Record<string, string[]> = {};
    for (const m of modules) {
      const modFile = path.join(repo, "modfiles", `${m}.mod`);
      fs.outputFileSync(
        modFile,
        [
          fs.readFileSync(path.join(distGo, m, "go.mod"), "utf8"),
          ...replaces,
          "",
        ].join("\n")
      );
      fs.outputFileSync(modFile.replace(/\.mod$/, ".sum"), "");
      const list = spawnSync("go", ["list", "-deps", "./..."], {
        cwd: path.join(distGo, m),
        encoding: "utf8",
        env: {
          ...process.env,
          GOFLAGS: `-modfile=${modFile}`,
          GOWORK: "off",
          GOPROXY: "off",
          GOTOOLCHAIN: "local",
        },
      });
      expect(list.stderr).toEqual("");
      expect(list.status).toEqual(0);
      listed[m] = list.stdout
        .split("\n")
        .filter((p) => p.startsWith(`${REPO}/`))
        .sort();
    }
    return listed;
  };

  test("every split module loads with the Go toolchain", () => {
    makeRepo();
    const distGo = path.join(repo, "dist", "go");
    fs.copySync(FIXTURE, distGo);
    fs.outputFileSync(
      path.join(distGo, "awscc", "jsii", "cdktn-provider-awscc-2.1.0.tgz"),
      ""
    );
    const res = run(SPLIT_SCRIPT, [distGo]);
    expect(res.stderr).toEqual("");
    expect(res.status).toEqual(0);

    const modules = fs
      .readdirSync(distGo)
      .filter((d) => fs.existsSync(path.join(distGo, d, "go.mod")))
      .sort();
    expect(modules).toEqual(["awscc", "s3", "sqs"]);

    const fmt = spawnSync("gofmt", ["-e", "-l", distGo], { encoding: "utf8" });
    expect(fmt.stderr).toEqual("");
    expect(fmt.status).toEqual(0);

    const listed = listModules(distGo, modules);
    expect(listed).toEqual({
      awscc: [
        `${REPO}/awscc/v2/jsii`,
        `${REPO}/awscc/v2/provider`,
        `${REPO}/awscc/v2/provider/internal`,
      ],
      s3: [
        `${REPO}/awscc/v2/jsii`,
        `${REPO}/s3/v2/dataawsccs3buckets`,
        `${REPO}/s3/v2/dataawsccs3buckets/internal`,
        `${REPO}/s3/v2/s3bucketpolicy`,
        `${REPO}/s3/v2/s3bucketpolicy/internal`,
      ],
      sqs: [
        `${REPO}/awscc/v2/jsii`,
        `${REPO}/sqs/v2/sqsqueue`,
        `${REPO}/sqs/v2/sqsqueue/internal`,
      ],
    });
  });
});

describeOnPosix(PUBLISH_SCRIPT, () => {
  let remote: string;
  let distGo: string;

  const git = (args: string[], cwd: string) => {
    const res = spawnSync("git", args, { cwd, encoding: "utf8" });
    if (res.status !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
    }
    return res.stdout.trim();
  };
  const remoteRefs = () =>
    git(["for-each-ref", "--format=%(refname)"], remote)
      .split("\n")
      .filter(Boolean)
      .sort();
  const remoteFiles = () =>
    git(["ls-tree", "-r", "--name-only", "main"], remote).split("\n").sort();

  const module = (dir: string, version = "2.1.0") => {
    const d = path.join(distGo, dir);
    fs.outputFileSync(
      path.join(d, "go.mod"),
      `module ${REPO}/${dir}/v${version.split(".")[0]}\n\ngo 1.26\n`
    );
    fs.outputFileSync(path.join(d, "version"), version);
    fs.outputFileSync(path.join(d, "pkg", "x.go"), `package pkg // ${dir}\n`);
  };

  /** Rejects the next `n` pushes. */
  const rejectPushes = (n: number) => {
    const counter = path.join(remote, "rejects-left");
    fs.writeFileSync(counter, String(n));
    const hook = path.join(remote, "hooks", "pre-receive");
    fs.outputFileSync(
      hook,
      `#!/bin/sh\nleft=$(cat "${counter}")\nif [ "$left" -gt 0 ]; then echo $((left - 1)) > "${counter}"; echo "simulated outage" >&2; exit 1; fi\n`
    );
    fs.chmodSync(hook, 0o755);
  };

  const publish = (env: Record<string, string> = {}) =>
    run(PUBLISH_SCRIPT, [distGo], {
      GO_PUBLISH_REMOTE_URL: `file://${remote}`,
      GIT_USER_NAME: "test",
      GIT_USER_EMAIL: "test@example.com",
      GO_PUBLISH_BACKOFF_MS: "1",
      GITHUB_TOKEN: "",
      ...env,
    });

  beforeEach(() => {
    makeRepo();
    distGo = path.join(repo, "dist", "go");
    remote = path.join(repo, "remote.git");
    git(["init", "--quiet", "--bare", "--initial-branch=main", remote], repo);
    const seed = path.join(repo, "seed");
    git(["init", "--quiet", "--initial-branch=main", seed], repo);
    fs.outputFileSync(path.join(seed, "LICENSE"), "MPL");
    fs.outputFileSync(
      path.join(seed, "awscc", "go.mod"),
      `module ${REPO}/awscc/v2\n`
    );
    fs.outputFileSync(
      path.join(seed, "awscc", "ec2instance", "old.go"),
      "package old\n"
    );
    git(["add", "-A"], seed);
    git(
      [
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "commit",
        "--quiet",
        "-m",
        "seed",
      ],
      seed
    );
    git(["push", "--quiet", remote, "main"], seed);
    module("awscc");
    module("ec2");
    module("s3");
  });

  test("pushes the branch and every module tag", () => {
    const res = publish();
    expect(res.stderr).toEqual("");
    expect(res.status).toEqual(0);
    expect(remoteRefs()).toEqual([
      "refs/heads/main",
      "refs/tags/awscc/v2.1.0",
      "refs/tags/ec2/v2.1.0",
      "refs/tags/s3/v2.1.0",
    ]);
    // Old module content replaced, unrelated root files kept.
    expect(remoteFiles()).toEqual([
      "LICENSE",
      "awscc/go.mod",
      "awscc/pkg/x.go",
      "awscc/version",
      "ec2/go.mod",
      "ec2/pkg/x.go",
      "ec2/version",
      "s3/go.mod",
      "s3/pkg/x.go",
      "s3/version",
    ]);
    expect(git(["log", "-1", "--format=%s", "main"], remote)).toEqual(
      "chore(release): v2.1.0"
    );
  });

  test("a re-run of a published version does nothing", () => {
    expect(publish().status).toEqual(0);
    const tip = git(["rev-parse", "main"], remote);
    const res = publish();
    expect(res.status).toEqual(0);
    expect(res.stdout).toContain("already exist");
    expect(git(["rev-parse", "main"], remote)).toEqual(tip);
  });

  test("one rejected ref fails the whole push", () => {
    const tip = git(["rev-parse", "main"], remote);
    const hook = path.join(remote, "hooks", "update");
    fs.outputFileSync(
      hook,
      [
        "#!/bin/sh",
        '[ "$1" = "refs/tags/s3/v2.1.0" ] && { echo "no s3" >&2; exit 1; }',
        "exit 0",
        "",
      ].join("\n")
    );
    fs.chmodSync(hook, 0o755);
    const res = publish({ GO_PUBLISH_ATTEMPTS: "2" });
    expect(res.status).not.toEqual(0);
    expect(remoteRefs()).toEqual(["refs/heads/main"]);
    expect(git(["rev-parse", "main"], remote)).toEqual(tip);
  });

  test("retries a failed push", () => {
    rejectPushes(2);
    const res = publish({ GO_PUBLISH_ATTEMPTS: "3" });
    expect(res.status).toEqual(0);
    expect(res.stderr).toContain("attempt 2/3");
    expect(remoteRefs()).toHaveLength(4);
  });

  const commitOf = (ref: string) =>
    git(["rev-parse", `${ref}^{commit}`], remote);

  /** Replaces dist/go with the given modules at `version`. */
  const release = (version: string, dirs = ["awscc", "ec2", "s3"]) => {
    fs.removeSync(distGo);
    for (const d of dirs) module(d, version);
  };

  test("publishes only the tags still missing, on the release commit", () => {
    expect(publish().status).toEqual(0);
    const tip = git(["rev-parse", "main"], remote);
    git(["tag", "-d", "s3/v2.1.0"], remote);
    const res = publish();
    expect(res.status).toEqual(0);
    expect(res.stdout).toContain("1 of 3 module tags");
    expect(commitOf("s3/v2.1.0")).toEqual(tip);
    expect(git(["rev-parse", "main"], remote)).toEqual(tip);
  });

  test("re-running an older partial release leaves the branch at the newer one", () => {
    expect(publish().status).toEqual(0);
    const v2 = git(["rev-parse", "main"], remote);
    release("3.0.0");
    expect(publish().status).toEqual(0);
    const v3 = git(["rev-parse", "main"], remote);
    git(["tag", "-d", "ec2/v2.1.0"], remote);

    release("2.1.0");
    const res = publish();
    expect(res.status).toEqual(0);
    expect(git(["rev-parse", "main"], remote)).toEqual(v3);
    expect(commitOf("ec2/v2.1.0")).toEqual(v2);
    expect(git(["show", "main:ec2/version"], remote)).toEqual("3.0.0");
  });

  test("refuses a version older than the latest release", () => {
    release("3.0.0");
    expect(publish().status).toEqual(0);
    const v3 = git(["rev-parse", "main"], remote);
    release("2.1.0");
    const res = publish();
    expect(res.status).not.toEqual(0);
    expect(res.stderr).toContain("awscc/v3.0.0 is already published");
    expect(git(["rev-parse", "main"], remote)).toEqual(v3);
    expect(remoteRefs()).not.toContain("refs/tags/awscc/v2.1.0");
  });

  test("refuses to tag a release commit that lacks the module", () => {
    release("2.1.0", ["awscc", "ec2"]);
    expect(publish().status).toEqual(0);
    release("2.1.0");
    const res = publish();
    expect(res.status).not.toEqual(0);
    expect(res.stderr).toContain("has no s3 module");
    expect(remoteRefs()).not.toContain("refs/tags/s3/v2.1.0");
  });

  test("a dry run pushes nothing", () => {
    const res = publish({ PUBLIB_DRYRUN: "true" });
    expect(res.status).toEqual(0);
    expect(res.stdout).toContain("refs/tags/ec2/v2.1.0");
    expect(remoteRefs()).toEqual(["refs/heads/main"]);
  });

  test("refuses modules that disagree on version", () => {
    module("s3", "2.2.0");
    const res = publish();
    expect(res.status).not.toEqual(0);
    expect(res.stderr).toContain("disagree on version");
  });
});

test("rejects a negative name segment", () => {
  expect(() =>
    getProject({ goModuleSplit: { ...SEGMENT, nameSegment: -1 } })
  ).toThrow(/nameSegment must be a non-negative integer/);
});

type Step = { name?: string; run?: string; env?: Record<string, string> };
const goSteps = (split?: GoModuleSplitOptions, isDeprecated = false): Step[] =>
  parseYaml(
    synthSnapshot(getProject({ goModuleSplit: split, isDeprecated }))[
      ".github/workflows/release.yml"
    ]
  ).jobs.release_golang.steps;

test("Go publish splits and publishes atomically only when asked to", () => {
  const plain = goSteps();
  expect(plain.some((s) => s.run?.includes("split-go-modules"))).toBe(false);
  expect(plain.some((s) => s.run?.includes("publib-golang"))).toBe(true);

  const steps = goSteps(SEGMENT);
  const split = steps.findIndex((s) =>
    s.run?.includes(`node .repo/${SPLIT_SCRIPT} .repo/dist/go`)
  );
  const readme = steps.findIndex((s) =>
    s.run?.includes(".repo/dist/go/README.md")
  );
  const collect = steps.findIndex((s) => s.name === "Collect go Artifact");
  expect(readme).toBeGreaterThan(0);
  expect(split).toBeGreaterThan(readme);
  expect(split).toBeLessThan(collect);

  expect(steps.some((s) => s.run?.includes("publib-golang"))).toBe(false);
  const publish = steps.find(
    (s) => s.run === `node .repo/${PUBLISH_SCRIPT} dist/go`
  );
  expect(publish?.env?.GITHUB_TOKEN).toEqual(
    "${{ steps.generate_token.outputs.token }}"
  );
  expect(publish?.env?.PUBLIB_DRYRUN).toBeDefined();
});

test("the build's package-go job splits too, only when asked to", () => {
  const buildSteps = (split?: GoModuleSplitOptions): Step[] =>
    parseYaml(
      synthSnapshot(getProject({ goModuleSplit: split }))[
        ".github/workflows/build.yml"
      ]
    ).jobs["package-go"].steps;
  expect(buildSteps().some((s) => s.run?.includes("split-go-modules"))).toBe(
    false
  );

  const steps = buildSteps(SEGMENT);
  const pkg = steps.findIndex((s) => s.run?.includes("projen package:go"));
  expect(pkg).toBeGreaterThan(0);
  expect(steps[pkg + 1].run).toEqual(
    `node .repo/${SPLIT_SCRIPT} .repo/dist/go`
  );
});

test("a deprecated split provider marks every module's go.mod", () => {
  const steps = goSteps(SEGMENT, true);
  const split = steps.findIndex((s) => s.run?.includes("split-go-modules"));
  const deprecate = steps.findIndex(
    (s) => s.name === "Mark the Go module as deprecated"
  );
  expect(split).toBeGreaterThan(0);
  expect(deprecate).toBeGreaterThan(split);
});

test("fetch refreshes the group mapping", () => {
  const tasks = JSON.parse(
    synthSnapshot(getProject({ goModuleSplit: SEGMENT }))[".projen/tasks.json"]
  ).tasks;
  expect(tasks.fetch.steps).toContainEqual({ exec: `node ${GROUPS_SCRIPT}` });
  const plain = JSON.parse(
    synthSnapshot(getProject())[".projen/tasks.json"]
  ).tasks;
  expect(JSON.stringify(plain.fetch)).not.toContain(GROUPS_SCRIPT);
});

test("README explains the split Go modules", () => {
  const readme = synthSnapshot(getProject({ goModuleSplit: SEGMENT }))[
    "README.md"
  ];
  expect(readme).toContain(
    "`go get github.com/cdktn-io/cdktn-provider-random-go/<group>/<version>`"
  );
  expect(readme).toContain(
    "Keep the provider module and every group module you use on the same version."
  );
  expect(synthSnapshot(getProject())["README.md"]).not.toContain("<group>");
});
