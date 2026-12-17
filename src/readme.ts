/**
 * Copyright (c) HashiCorp, Inc.
 * SPDX-License-Identifier: MPL-2.0
 */

import { FileBase, FileBaseOptions, IResolver, Project } from "projen";
import { PackageInfo } from "./package-info";

export interface ReadmeFileOptions extends FileBaseOptions {
  providerName: string;
  fqproviderName: string;
  providerVersion: string;
  packageInfo: PackageInfo;
  underlyingTerraformVersion: string;
  cdktnVersion: string;
  isDeprecated: boolean;
  deprecationDate?: string;
}

export class ReadmeFile extends FileBase {
  protected readonly options: ReadmeFileOptions;

  constructor(project: Project, filePath: string, options: ReadmeFileOptions) {
    super(project, filePath, options);
    this.options = options;
  }

  protected synthesizeContent(resolver: IResolver) {
    const {
      providerName,
      fqproviderName,
      providerVersion,
      packageInfo,
      underlyingTerraformVersion,
      isDeprecated,
      deprecationDate,
    } = resolver.resolve(this.options) as ReadmeFileOptions;

    const fqpnURL = fqproviderName.includes("/")
      ? fqproviderName
      : `hashicorp/${fqproviderName}`;
    const versionURL = providerVersion
      ? providerVersion.replace(/~>\s*/, "").concat(".0")
      : "";
    const registryUrl = `https://registry.terraform.io/providers/${fqpnURL}/${
      underlyingTerraformVersion !== "<unknown>"
        ? underlyingTerraformVersion
        : versionURL
    }`;
    const cdktnVersion = this.options.cdktnVersion.replace("^", "");

    const date =
      deprecationDate ??
      new Date().toLocaleDateString("en-US", {
        year: "numeric",
        month: "long",
        day: "numeric",
      });
    const deprecationMessage = `
The CDK Terrain Team made the decision to stop publishing new versions of prebuilt [Terraform ${providerName} provider](${registryUrl}) bindings for [CDK Terrain](https://cdktn.io) on ${date}. As such, this repository has been archived and is no longer supported in any way by CDK Terrain. Previously-published versions of this prebuilt provider will still continue to be available on their respective package managers (e.g. npm, PyPi, Maven, NuGet), but these will not be compatible with new releases of \`cdktn\` past \`${cdktnVersion}\` and are no longer eligible for support.

As a reminder, you can continue to use the \`${fqpnURL}\` provider in your CDK Terrain (cdktn) projects, even with newer versions of cdktn, but you will need to generate the bindings locally. The easiest way to do so is to use the [\`provider add\` command](https://cdktn.io/docs/cli-reference/commands#provider-add), optionally with the \`--force-local\` flag enabled:

\`cdktn provider add ${fqpnURL} --force-local\`

For more information and additional examples, check out our documentation on [generating provider bindings manually](https://cdktn.io/docs/concepts/providers#import-providers).
    `.trim();

    const readme = `
# CDKTN prebuilt bindings for ${fqpnURL} provider version ${
      underlyingTerraformVersion !== "<unknown>"
        ? `${underlyingTerraformVersion}`
        : `${providerVersion}`
    }

${
  isDeprecated
    ? deprecationMessage
    : `This repo builds and publishes the [Terraform ${providerName} provider](${registryUrl}/docs) bindings for [CDK Terrain](https://cdktn.io).`
}

## ${isDeprecated ? "Deprecated" : "Available"} Packages

### NPM

The npm package is available at [https://www.npmjs.com/package/${
      packageInfo.npm.name
    }](https://www.npmjs.com/package/${packageInfo.npm.name}).

\`npm install ${packageInfo.npm.name}\`

### PyPI

The PyPI package is available at [https://pypi.org/project/${
      packageInfo.python.distName
    }](https://pypi.org/project/${packageInfo.python.distName}).

\`pipenv install ${packageInfo.python.distName}\`

### Nuget

The Nuget package is available at [https://www.nuget.org/packages/${
      packageInfo.publishToNuget.packageId
    }](https://www.nuget.org/packages/${packageInfo.publishToNuget.packageId}).

\`dotnet add package ${packageInfo.publishToNuget.packageId}\`

### Maven

The Maven package is available at [https://mvnrepository.com/artifact/${
      packageInfo.publishToMaven.mavenGroupId
    }/${
      packageInfo.publishToMaven.mavenArtifactId
    }](https://mvnrepository.com/artifact/${
      packageInfo.publishToMaven.mavenGroupId
    }/${packageInfo.publishToMaven.mavenArtifactId}).

\`\`\`
<dependency>
    <groupId>${packageInfo.publishToMaven.mavenGroupId}</groupId>
    <artifactId>${packageInfo.publishToMaven.mavenArtifactId}</artifactId>
    <version>[REPLACE WITH DESIRED VERSION]</version>
</dependency>
\`\`\`

### Go

The go package is generated into the [\`${
      packageInfo.publishToGo?.moduleName
    }\`](https://${packageInfo.publishToGo?.moduleName}) package.

\`go get ${packageInfo.publishToGo?.moduleName}/${
      packageInfo.publishToGo?.packageName
    }/<version>\`

Where \`<version>\` is the version of the prebuilt provider you would like to use e.g. \`v11\`. The full module name can be found
within the [go.mod](https://${packageInfo.publishToGo?.moduleName}/blob/main/${
      packageInfo.publishToGo?.packageName
    }/go.mod#L1) file.
${
  packageInfo.goModuleSplit
    ? `
That module holds the provider itself. Resources and data sources are published as one module per group, each in its own top-level directory of the [Go repository](https://${packageInfo.publishToGo?.moduleName}):

\`go get ${packageInfo.publishToGo?.moduleName}/<group>/<version>\`

and imported as \`${packageInfo.publishToGo?.moduleName}/<group>/<version>/<resource>\`.

Keep the provider module and every group module you use on the same version. They share the provider's JavaScript assembly, which ships in the provider module, so a group module from another release may not match it at runtime.
`
    : ""
}
## Docs

Find auto-generated docs for this provider here: 

- [Typescript](./docs/API.typescript.md)
- [Python](./docs/API.python.md)
- [Java](./docs/API.java.md)
- [C#](./docs/API.csharp.md)
- [Go](./docs/API.go.md)

You can also visit a hosted version of the documentation on [constructs.dev](https://constructs.dev/packages/@cdktn/provider-${providerName}).
`;

    return isDeprecated
      ? readme
      : readme +
          `
## Versioning

This project is explicitly not tracking the Terraform ${providerName} provider version 1:1. In fact, it always tracks \`latest\` of \`${providerVersion}\` with every release. If there are scenarios where you explicitly have to pin your provider version, you can do so by [generating the provider constructs manually](https://cdktn.io/docs/concepts/providers#import-providers).

These are the upstream dependencies:

- [CDK Terrain](https://cdktn.io) - Last official release
- [Terraform ${providerName} provider](${registryUrl})
- [Terraform Engine](https://terraform.io)

If there are breaking changes (backward incompatible) in any of the above, the major version of this project will be bumped.

## Features / Issues / Bugs

Please report bugs and issues to the [CDK Terrain](https://cdktn.io) project:

- [Create bug report](https://github.com/open-constructs/cdk-terrain/issues)
- [Create feature request](https://github.com/open-constructs/cdk-terrain/issues)

## Contributing

### Projen

This is mostly based on [Projen](https://projen.io), which takes care of generating the entire repository.

### cdktn-provider-project based on Projen

There's a custom [project builder](https://github.com/cdktn-io/cdktn-provider-project) which encapsulate the common settings for all \`cdktn\` prebuilt providers.

### Provider Version

The provider version can be adjusted in [./.projenrc.js](./.projenrc.js).

### Repository Management

The repository is managed by [CDKTN Repository Manager](https://github.com/cdktn-io/cdktn-repository-manager/).
`;
  }
}
