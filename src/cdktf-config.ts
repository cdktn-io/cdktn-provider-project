/**
 * Copyright (c) HashiCorp, Inc.
 * SPDX-License-Identifier: MPL-2.0
 */

import * as path from "path";
import { readFileSync, existsSync } from "fs-extra";
import { JsonFile, cdk } from "projen";
import { PackageInfo } from "./package-info";
import { ReadmeFile } from "./readme";
import {
  CHECK_STRUCT_REGISTRY_SCRIPT,
  CheckStructRegistryScriptFile,
  STRUCT_REGISTRY_FILE,
  STRUCT_REGISTRY_RESET_ENV,
} from "./scripts/check-struct-registry";
import { StructDedupOptions } from "./struct-dedup";

const CDKTF_JSON_FILE = "cdktf.json";

interface CdktfConfigOptions {
  terraformProvider: string;
  providerName: string;
  fqproviderName: string;
  providerVersion: string;
  cdktnVersion: string;
  constructsVersion: string;
  packageInfo: PackageInfo;
  githubNamespace: string;
  /**
   * Whether or not this prebuilt provider is deprecated.
   * If true, no new versions will be published.
   */
  isDeprecated: boolean;
  /**
   * An optional date when the project should be considered deprecated,
   * to be used in the README text. If no date is provided, then the
   * date of the build will be used by default.
   */
  deprecationDate?: string;
  jsiiVersion?: string;
  typescriptVersion?: string;
  structDedup?: StructDedupOptions;
}

export class CdktfConfig {
  constructor(project: cdk.JsiiProject, options: CdktfConfigOptions) {
    const {
      terraformProvider,
      providerName,
      jsiiVersion,
      typescriptVersion,
      isDeprecated,
    } = options;

    const cdktnVersion = options.cdktnVersion;
    const constructsVersion = options.constructsVersion;

    project.addPeerDeps(`cdktn@${cdktnVersion}`);
    project.addPeerDeps(`constructs@${constructsVersion}`);

    project.addDevDeps(`cdktn@${cdktnVersion}`);
    project.addDevDeps(`cdktn-cli@${cdktnVersion}`);
    project.addDevDeps(`constructs@${constructsVersion}`);

    if (jsiiVersion) {
      project.addDevDeps(`jsii@${jsiiVersion}`);
    }
    if (typescriptVersion) {
      project.addDevDeps(`typescript@${typescriptVersion}`);
    }

    const fetchTask = project.addTask("fetch", {
      exec: `rm -rf ./src && cdktn get && cp -R .gen/providers/${providerName} ./src && cp .gen/versions.json ./src/version.json`,
      env: {
        CHECKPOINT_DISABLE: "1",
        ...(options.structDedup && {
          CDKTN_STRUCT_DEDUP_MODE: options.structDedup.mode,
          CDKTN_STRUCT_DEDUP_REGISTRY: STRUCT_REGISTRY_FILE,
        }),
      },
    });
    // execute projen after fetch to ensure that updates to version.json are picked up in package.json
    fetchTask.spawn(project.tasks.tryFind("default")!);

    if (options.structDedup) {
      new CheckStructRegistryScriptFile(project);
      project.preCompileTask.spawn(
        project.addTask("check-struct-registry", {
          description: `Check that ${STRUCT_REGISTRY_FILE} covers src/ and only grows`,
          exec: `node ${CHECK_STRUCT_REGISTRY_SCRIPT}`,
        })
      );
      project.npmignore?.exclude(`/${STRUCT_REGISTRY_FILE}`);
      // A repo variable, so a deliberate reset passes the PR and release builds.
      // Each job is named after its workflow.
      const reset = `\${{ vars.${STRUCT_REGISTRY_RESET_ENV} }}`;
      for (const name of ["build", "release"]) {
        project.github
          ?.tryFindWorkflow(name)
          ?.file?.addOverride(
            `jobs.${name}.env.${STRUCT_REGISTRY_RESET_ENV}`,
            reset
          );
      }
    }

    project.setScript(
      "commit",
      'git add -A && git commit -am "Update provider" || echo "No changes to commit"'
    );
    // eslint-disable-next-line quotes
    project.setScript(
      "should-release",
      `! git diff --exit-code v$(cat version.json | jq -r '.version') ./src ./package.json`
    );
    // Legacy: nothing runs prebump (pnpm skips pre-scripts) or build-provider, and
    // both bypass pre-compile, so neither runs check-struct-registry.
    project.setScript(
      "prebump",
      "pnpm run fetch && pnpm run compile && pnpm run commit && pnpm run should-release"
    );
    project.setScript("compile", "jsii --silence-warnings=reserved-word");

    project.setScript(
      "build-provider",
      "pnpm run fetch && pnpm run compile && pnpm run docgen"
    );
    project.setScript("test", "jest --passWithNoTests");
    project.addFields({ publishConfig: { access: "public" } });
    project.addFields({
      "standard-version": {
        types: [
          {
            type: "feat",
            section: "Features",
          },
          {
            type: "fix",
            section: "Bug Fixes",
          },
          {
            type: "chore",
            section: "Updates",
          },
          {
            type: "docs",
            hidden: true,
          },
          {
            type: "style",
            hidden: true,
          },
          {
            type: "refactor",
            hidden: true,
          },
          {
            type: "perf",
            hidden: true,
          },
          {
            type: "test",
            hidden: true,
          },
        ],
      },
    });

    // set provider name and version from version.json (if it exists yet)
    const versionFile = path.resolve(project.outdir, "src/version.json");

    let fullyQualifiedProviderName = "<unknown>";
    let actualProviderVersion = "<unknown>";
    if (existsSync(versionFile)) {
      const map = JSON.parse(readFileSync(versionFile, "utf8"));
      if (Object.keys(map).length !== 1) {
        throw new Error(
          "version.json must have exactly one entry. specifying multiple providers is not supported"
        );
      }
      const [fqpn, version] = Object.entries(map)[0];
      fullyQualifiedProviderName = fqpn;
      actualProviderVersion = version as string;
    }

    const providerMetadata = {
      isDeprecated,
      provider: {
        name: fullyQualifiedProviderName,
        version: actualProviderVersion,
      },
    };

    project.addFields({
      cdktf: providerMetadata,
      cdktn: providerMetadata,
    });

    if (project.npmignore) {
      project.npmignore.exclude(CDKTF_JSON_FILE);
      project.npmignore.exclude(".gen");
      project.npmignore.exclude(".terraform");
      project.npmignore.exclude("cdktf.json");
      project.npmignore.exclude("API.md");
      project.npmignore.exclude("docs");
      project.npmignore.exclude("scripts");
      project.npmignore.exclude(".projenrc.js");
      project.npmignore.exclude(".copywrite.hcl");
    }
    project.gitignore.exclude(".gen");
    project.gitignore.exclude(".terraform");
    // pnpm uses pnpm-lock.yaml; projen handles its gitignore automatically

    new JsonFile(project, CDKTF_JSON_FILE, {
      obj: {
        language: "typescript",
        app: "echo noop",
        sendCrashReports: false,
        terraformProviders: [terraformProvider],
      },
    });

    new ReadmeFile(project, "README.md", {
      ...options,
      underlyingTerraformVersion: actualProviderVersion,
    });
  }
}
