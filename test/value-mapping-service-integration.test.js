const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const clientPath = require.resolve("../srv/lib/integration-suite-client");
const fakeClientModule = new Module(clientPath);
fakeClientModule.filename = clientPath;
fakeClientModule.loaded = true;

const calls = [];
const fixture = {
  DEV: {
    artifact: { Id: "VM1", Version: "DEV-2", Name: "Mapping" },
    schemas: [
      { SrcAgency: "A", SrcId: "COMMON", TgtAgency: "B", TgtId: "T" },
      { SrcAgency: "A", SrcId: "SOURCE_ONLY", TgtAgency: "B", TgtId: "T" }
    ],
    entries: {
      COMMON: [{ SrcValue: "common", TgtValue: "dev value" }],
      SOURCE_ONLY: [{ SrcValue: "removed", TgtValue: "source value" }]
    }
  },
  QAS: {
    artifact: { Id: "VM1", Version: "QAS-1", Name: "Mapping" },
    schemas: [
      { SrcAgency: "A", SrcId: "COMMON", TgtAgency: "B", TgtId: "T" },
      { SrcAgency: "A", SrcId: "TARGET_ONLY", TgtAgency: "B", TgtId: "T" }
    ],
    entries: {
      COMMON: [{ SrcValue: "common", TgtValue: "qas value" }],
      TARGET_ONLY: [{ SrcValue: "added", TgtValue: "target value" }]
    }
  }
};

class FakeIntegrationSuiteClient {
  constructor(environment) {
    this.environment = environment;
  }

  async getValueMappingArtifactById(artifactId, preferredVersion) {
    calls.push({ type: "artifact", environment: this.environment, preferredVersion });
    const artifact = fixture[this.environment].artifact;
    return artifact.Id === artifactId &&
      (!preferredVersion || artifact.Version === preferredVersion)
      ? artifact
      : null;
  }

  async getValueMappingSchemas(_artifactId, version) {
    calls.push({ type: "schemas", environment: this.environment, version });
    return fixture[this.environment].schemas;
  }

  async getValueMappingEntries(_artifactId, version, schema) {
    calls.push({ type: "entries", environment: this.environment, version });
    return fixture[this.environment].entries[schema.SrcId] || [];
  }
}

fakeClientModule.exports = {
  IntegrationSuiteClient: FakeIntegrationSuiteClient,
  getValueMappingArtifactVersion: function (artifact, fallback) {
    return artifact?.Version || fallback;
  }
};
require.cache[clientPath] = fakeClientModule;

const { compareValueMappings } = require("../srv/lib/value-mapping-compare-service");

test("uses environment-specific versions for entries in a shared schema", async function () {
  calls.length = 0;
  const response = await compareValueMappings("DEV", "QAS", [
    {
      packageId: "P1",
      artifactId: "VM1",
      artifactName: "Mapping",
      version: "DEV-2",
      targetVersion: "QAS-1"
    }
  ]);

  const result = response.results[0];
  assert.equal(result.sourceVersion, "DEV-2");
  assert.equal(result.targetVersion, "QAS-1");
  assert.equal(result.status, "DIFFERENT");
  assert.deepEqual(result.mappingSummary, {
    changed: 1,
    addedInTarget: 1,
    removedFromTarget: 1,
    same: 0
  });
  assert.equal(result.schemas.length, 3);
  assert.deepEqual(
    calls.filter(function (call) { return call.type === "entries"; })
      .map(function (call) { return [call.environment, call.version]; }),
    [
      ["DEV", "DEV-2"],
      ["QAS", "QAS-1"]
    ]
  );
});
