const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const yaml = require("js-yaml");

const calls = [];
let fail = false;
let malformed = false;
const clientPath = require.resolve("../srv/lib/integration-suite-client");
const fake = new Module(clientPath);
fake.loaded = true;
fake.exports = {
  IntegrationSuiteClient: class {
    async getDesignTimeArtifactsForPackage(packageId) {
      assert.equal(packageId, "PKG");
      return [
        { Id: "A", Name: "Flow A", Version: "1.2" },
        { Id: "B", Name: "Flow B" },
        { Id: "MAPPING", Type: "MessageMapping" }
      ];
    }
    async getExternalizedParameters(id, version) {
      calls.push([id, version]);
      if (fail) {
        throw new Error("Tenant unavailable");
      }
      if (malformed) {
        return [{}];
      }
      return id === "B" ? [] : [
        { ParameterKey: "text", ParameterValue: '  a,"b"\nnext  ', DataType: "xsd:string" },
        { ParameterKey: "zero", ParameterValue: 0 },
        { ParameterKey: "flag", ParameterValue: false },
        { ParameterKey: "empty", ParameterValue: "" },
        { ParameterKey: "formula", ParameterValue: "=1+1" }
      ];
    }
  }
};
require.cache[clientPath] = fake;
const { exportConfiguration } = require("../srv/lib/configuration-export-service");
const request = { environment: "DEV", packageId: "PKG", artifactIds: ["A", "B"], format: "JSON" };

test("exports exactly the selected iFlows with exact values and catalog versions", async () => {
  const result = await exportConfiguration(request);
  const data = JSON.parse(result.content);
  assert.equal(result.artifactCount, 2);
  assert.equal(result.parameterCount, 5);
  assert.deepEqual(calls, [["A", "1.2"], ["B", "active"]]);
  assert.deepEqual(data.artifacts[0].parameters.map((parameter) => parameter.value),
    ['  a,"b"\nnext  ', "0", "false", "", "=1+1"]);
  assert.deepEqual(data.artifacts[1].parameters, []);
  const yamlResult = await exportConfiguration({ ...request, format: "YAML" });
  assert.deepEqual(yaml.load(yamlResult.content).artifacts, data.artifacts);
});

test("CSV escapes multiline and quoted values, guards formulas, and retains empty iFlows", async () => {
  const result = await exportConfiguration({ ...request, format: "CSV" });
  assert.match(result.content, /"  a,""b""\nnext  "/);
  assert.match(result.content, /"'=1\+1"/);
  assert.match(result.content, /"B","Flow B","active","","",""/);
  assert.equal(result.contentType, "text/csv");
});

test("rejects cross-package, non-iFlow, duplicate, empty, and unsupported selections before configuration reads", async () => {
  for (const patch of [
    { artifactIds: ["A", "OTHER_PACKAGE_FLOW"] }, { artifactIds: ["MAPPING"] },
    { artifactIds: ["A", "A"] }, { artifactIds: [] }, { artifactIds: [null] },
    { packageId: ["PKG", "OTHER"] }, { format: "XML" }, { environment: "UNKNOWN" }
  ]) {
    const before = calls.length;
    await assert.rejects(exportConfiguration({ ...request, ...patch }), (error) => error.statusCode === 400);
    assert.equal(calls.length, before);
  }
});

test("does not produce a partial export on tenant or malformed configuration errors", async () => {
  fail = true;
  await assert.rejects(exportConfiguration(request), /Tenant unavailable/);
  fail = false;
  malformed = true;
  await assert.rejects(exportConfiguration(request), (error) => error.code === "INVALID_CONFIGURATION_RESPONSE");
  malformed = false;
});
