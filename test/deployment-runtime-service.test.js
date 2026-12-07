const assert = require("node:assert/strict");
const Module = require("node:module");

const clientPath = require.resolve("../srv/lib/integration-suite-client");
const fakeClientModule = new Module(clientPath);
fakeClientModule.filename = clientPath;
fakeClientModule.loaded = true;

const fixture = {
  DEV: {
    packages: [{ Id: "PKG", Name: "Runtime Package" }],
    runtimeArtifacts: [
      { Id: "FLOW", Name: "Flow", Type: "INTEGRATION_FLOW", Version: "1.0.0", Status: "STARTED", PackageId: "PKG" }
    ],
    artifacts: {
      PKG: [
        { packageId: "PKG", artifactId: "FLOW", artifactName: "Flow", artifactType: "Integration Flow" },
        { packageId: "PKG", artifactId: "VM", artifactName: "Mapping", artifactType: "Value Mapping" },
        { packageId: "PKG", artifactId: "SOURCE_ONLY", artifactName: "Source only", artifactType: "Message Mapping" },
        { packageId: "PKG", artifactId: "NOT_DEPLOYED", artifactName: "Undeployed", artifactType: "Script Collection" }
      ]
    },
    runtime: {
      FLOW: { Version: "1.0.0", Status: "STARTED" },
      VM: { Version: "2.0.0", Status: "STARTED" },
      SOURCE_ONLY: { Version: "1.0.0", Status: "STARTED" }
    }
  },
  QAS: {
    packages: [{ Id: "PKG", Name: "Runtime Package" }],
    runtimeArtifacts: [
      { Id: "FLOW", Name: "Flow", Type: "INTEGRATION_FLOW", Version: "1.1.0", Status: "STARTED", PackageId: "PKG" }
    ],
    artifacts: {
      PKG: [
        { packageId: "PKG", artifactId: "FLOW", artifactName: "Flow", artifactType: "Integration Flow" },
        { packageId: "PKG", artifactId: "VM", artifactName: "Mapping", artifactType: "Value Mapping" },
        { packageId: "PKG", artifactId: "TARGET_ONLY", artifactName: "Target only", artifactType: "Message Mapping" },
        { packageId: "PKG", artifactId: "NOT_DEPLOYED", artifactName: "Undeployed", artifactType: "Script Collection" }
      ]
    },
    runtime: {
      FLOW: { Version: "1.1.0", Status: "STARTED" },
      VM: { Version: "2.0.0", Status: "STARTED" },
      TARGET_ONLY: { Version: "1.0.0", Status: "STARTED" }
    }
  }
};

class FakeIntegrationSuiteClient {
  constructor(environment) {
    this.environment = environment;
  }

  async getIntegrationPackages() {
    return fixture[this.environment].packages;
  }

  async getRuntimeArtifacts() {
    return fixture[this.environment].runtimeArtifacts;
  }

  async getDeploymentDesignTimeArtifactsForPackage(packageId) {
    return fixture[this.environment].artifacts[packageId] || [];
  }

  async getRuntimeArtifactStatus(artifactId) {
    const runtime = fixture[this.environment].runtime[artifactId];
    if (!runtime) {
      const error = new Error("not deployed");
      error.statusCode = 404;
      throw error;
    }
    return runtime;
  }
}

fakeClientModule.exports = { IntegrationSuiteClient: FakeIntegrationSuiteClient };
require.cache[clientPath] = fakeClientModule;

const {
  getDeploymentRuntimePackages,
  getDeploymentRuntimeArtifacts,
  getDeploymentRuntimeArtifactCatalog,
  compareDeploymentRuntime
} = require("../srv/lib/deployment-runtime-service");

async function run() {
  const catalog = await getDeploymentRuntimePackages("DEV");
  assert.equal(catalog.packages.length, 1);
  assert.equal(catalog.packages[0].packageId, "PKG");

  const runtimeCatalog = await getDeploymentRuntimeArtifactCatalog("DEV");
  assert.equal(runtimeCatalog.artifacts.length, 1);
  assert.equal(runtimeCatalog.artifacts[0].artifactType, "Integration Flow");
  assert.equal(runtimeCatalog.artifacts[0].runtimeVersion, "1.0.0");

  const artifacts = await getDeploymentRuntimeArtifacts("DEV", "PKG");
  assert.equal(artifacts.artifacts.length, 4);
  assert.equal(artifacts.artifacts.find((item) => item.artifactId === "NOT_DEPLOYED").deployed, false);

  const packageResult = await compareDeploymentRuntime("DEV", "QAS", {
    mode: "PACKAGE",
    packageIds: ["PKG"],
    packages: { PKG: { packageName: "Runtime Package" } }
  });
  assert.deepEqual(packageResult.summary, {
    packagesCompared: 1,
    totalArtifacts: 5,
    same: 1,
    different: 1,
    missingInSource: 1,
    missingInTarget: 1,
    notDeployed: 1,
    errors: 0
  });
  assert.equal(packageResult.packageResults[0].artifacts.find((item) => item.artifactId === "FLOW").status, "DIFFERENT");
  assert.equal(packageResult.packageResults[0].artifacts.find((item) => item.artifactId === "VM").status, "SAME");

  const pairResult = await compareDeploymentRuntime("DEV", "QAS", {
    mode: "ARTIFACT",
    artifactPair: {
      source: { packageId: "PKG", artifactId: "FLOW", artifactName: "Flow", artifactType: "Integration Flow" },
      target: { packageId: "PKG", artifactId: "FLOW", artifactName: "Flow", artifactType: "Integration Flow" }
    }
  });
  assert.equal(pairResult.mode, "ARTIFACT");
  assert.equal(pairResult.packageResults[0].artifacts[0].status, "DIFFERENT");

  console.log("deployment-runtime-service.test.js passed");
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
