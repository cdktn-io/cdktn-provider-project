/**
 * Copyright (c) HashiCorp, Inc.
 * SPDX-License-Identifier: MPL-2.0
 */

import { spawnSync } from "child_process";
import * as os from "os";
import * as path from "path";
import * as fs from "fs-extra";
import { GoModuleGrouping } from "../src";
import { synthSnapshot } from "./util/synth";
import { getProject } from "./util/test-project";

const SCRIPT = "scripts/rewrite-go-docs.js";
const GROUPS_SCRIPT = "scripts/go-module-groups.js";
const MOD = "github.com/cdktn-io/cdktn-provider-awscc-go";
const SPLIT = { grouping: GoModuleGrouping.NAME_SEGMENT };

const page = (submodule: string, pkg: string, kind: string, tf: string) =>
  [
    `# \`${submodule}\` Submodule`,
    `Represents a {@link https://registry.terraform.io/providers/hashicorp/awscc/1.111.0/docs/${kind}/x ${tf}}.`,
    "```go",
    `import "${MOD}/awscc/v2/${pkg}"`,
    "",
    `&${pkg}.Config {`,
    `\tEbs: ${MOD}/awscc/v2.${submodule}.Ebs,`,
    `\tProvider: ${MOD}/awscc/v2/provider.AwsccProvider,`,
    "}",
    "```",
    "",
  ].join("\n");

describe(SCRIPT, () => {
  let repo: string;
  let docs: string;

  beforeEach(() => {
    const files = synthSnapshot(
      getProject({
        terraformProvider: "hashicorp/awscc@~>1.0",
        goModuleSplit: SPLIT,
      })
    );
    repo = fs.mkdtempSync(path.join(os.tmpdir(), "go-docs-"));
    for (const f of [SCRIPT, GROUPS_SCRIPT]) {
      fs.outputFileSync(path.join(repo, f), files[f]);
    }
    docs = path.join(repo, "docs");
    fs.outputFileSync(
      path.join(docs, "ec2Instance.go.md"),
      page("ec2Instance", "ec2instance", "resources", "awscc_ec2_instance")
    );
    fs.outputFileSync(
      path.join(docs, "dataAwsccEc2Instance.go.md"),
      page(
        "dataAwsccEc2Instance",
        "dataawsccec2instance",
        "data-sources",
        "awscc_ec2_instance"
      )
    );
    fs.outputFileSync(
      path.join(docs, "s3Bucket.go.md"),
      page("s3Bucket", "s3bucket", "resources", "awscc_s3_bucket")
    );
    fs.outputFileSync(
      path.join(docs, "provider.go.md"),
      `Represents a {@link https://registry.terraform.io/providers/hashicorp/awscc/1.111.0/docs awscc}.\nimport "${MOD}/awscc/v2/provider"\n`
    );
    fs.outputFileSync(
      path.join(docs, "API.go.md"),
      "- [ec2Instance](./ec2Instance.go.md)\n"
    );
    fs.outputFileSync(
      path.join(docs, "ec2Instance.python.md"),
      `${MOD}/awscc/v2/ec2instance\n`
    );
  });

  afterEach(() => fs.removeSync(repo));

  const run = () =>
    spawnSync(process.execPath, [path.join(repo, SCRIPT)], {
      cwd: repo,
      encoding: "utf8",
    });
  const read = (f: string) => fs.readFileSync(path.join(docs, f), "utf8");

  test("points every resource page at its group module", () => {
    const res = run();
    expect(res.stderr).toEqual("");
    expect(res.status).toEqual(0);
    expect(res.stdout).toContain("in 3 of 5 Go docs pages");

    const ec2 = read("ec2Instance.go.md");
    expect(ec2).toContain(`import "${MOD}/ec2/v2/ec2instance"`);
    expect(ec2).toContain(`Ebs: ${MOD}/ec2/v2.ec2Instance.Ebs,`);
    expect(ec2).toContain(`Provider: ${MOD}/awscc/v2/provider.AwsccProvider,`);
    expect(read("dataAwsccEc2Instance.go.md")).toContain(
      `import "${MOD}/ec2/v2/dataawsccec2instance"`
    );
    expect(read("s3Bucket.go.md")).toContain(`import "${MOD}/s3/v2/s3bucket"`);
  });

  test("recognises jsii's piped doc links", () => {
    for (const f of fs.readdirSync(docs)) {
      const file = path.join(docs, f);
      fs.writeFileSync(
        file,
        fs
          .readFileSync(file, "utf8")
          .replace(/(\{@link \S+) (\w+\})/g, "$1 | $2")
      );
    }
    expect(read("s3Bucket.go.md")).toContain("/x | awscc_s3_bucket}");
    const res = run();
    expect(res.stderr).toEqual("");
    expect(res.stdout).toContain("in 3 of 5 Go docs pages");
    expect(read("s3Bucket.go.md")).toContain(`import "${MOD}/s3/v2/s3bucket"`);
  });

  test("leaves the base module and other languages alone", () => {
    expect(run().status).toEqual(0);
    expect(read("provider.go.md")).toContain(
      `import "${MOD}/awscc/v2/provider"`
    );
    expect(read("ec2Instance.python.md")).toEqual(
      `${MOD}/awscc/v2/ec2instance\n`
    );
  });

  test("follows the mapping file", () => {
    fs.writeJsonSync(path.join(repo, "go-module-groups.json"), {
      awscc_ec2_instance: "compute",
      awscc_s3_bucket: "s3",
    });
    expect(run().status).toEqual(0);
    expect(read("ec2Instance.go.md")).toContain(
      `import "${MOD}/compute/v2/ec2instance"`
    );
    expect(read("s3Bucket.go.md")).toContain(`import "${MOD}/s3/v2/s3bucket"`);
  });

  test("fails on a type missing from the mapping file", () => {
    fs.writeJsonSync(path.join(repo, "go-module-groups.json"), {
      awscc_ec2_instance: "compute",
    });
    const res = run();
    expect(res.status).not.toEqual(0);
    expect(res.stderr).toContain(
      "1 types not in go-module-groups.json; run fetch to record them: awscc_s3_bucket"
    );
    expect(read("ec2Instance.go.md")).toContain(
      `import "${MOD}/awscc/v2/ec2instance"`
    );
  });

  // docgen regenerates docs/ from scratch, so a page set with nothing to map
  // means docgen's format changed.
  test("fails when no resource page is recognised", () => {
    expect(run().status).toEqual(0);
    const res = run();
    expect(res.status).not.toEqual(0);
    expect(res.stderr).toContain("no resource pages recognised");
  });
});

test("docgen rewrites Go docs only for split providers", () => {
  const docgen = (split?: typeof SPLIT) =>
    JSON.parse(
      synthSnapshot(getProject({ goModuleSplit: split }))[".projen/tasks.json"]
    ).tasks.docgen.steps;
  expect(docgen(SPLIT)).toContainEqual({ exec: `node ${SCRIPT}` });
  expect(JSON.stringify(docgen())).not.toContain(SCRIPT);
});
