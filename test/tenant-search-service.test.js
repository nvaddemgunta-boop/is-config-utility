const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const calls = [];
let failures;
let flows;
let mappings;
let parameters;
let active = 0;
let maximumActive = 0;
const schema = { SrcAgency: "SAP", SrcId: "Code", TgtAgency: "EXT", TgtId: "Code" };

beforeEach(() => {
  calls.length = 0;
  failures = new Set();
  active = 0;
  maximumActive = 0;
  flows = {
    P1: [{ Id: "A", Name: "Flow A", Version: "1.2" }, { Id: "EMPTY", Name: "Empty flow", Version: "1" }],
    P2: [{ Id: "B", Name: "Flow B", Version: "2.5" }]
  };
  mappings = [
    { Id: "VM1", Name: "Mapping One", PackageId: "P1", Version: "3.0" },
    { Id: "VM2", Name: "Mapping Two", PackageId: "P2", Version: "4.0" }
  ];
  parameters = {
    A: [
      { ParameterKey: "Credential_IDOC", ParameterValue: "MT1_Auth" },
      { ParameterKey: "needle_key", ParameterValue: "Needle both" },
      { Key: "retry", Value: 0 }
    ],
    B: [
      { ParameterKey: "Credential_IDOC", ParameterValue: "QAS_Auth" },
      { ParameterKey: "Label", ParameterValue: "needle value" },
      { ParameterKey: "Flag", ParameterValue: false }
    ],
    EMPTY: []
  };
});

async function read(method, args, value) {
  calls.push({ method, args });
  ++active;
  maximumActive = Math.max(maximumActive, active);
  try {
    await new Promise((resolve) => setTimeout(resolve, 2));
    if (failures.has(method + ":" + args[0])) {
      throw Object.assign(new Error("Remote request failed"), { code: "REMOTE_FAILURE" });
    }
    return value;
  } finally {
    --active;
  }
}

const clientPath = require.resolve("../srv/lib/integration-suite-client");
const fake = new Module(clientPath);
fake.loaded = true;
fake.exports = {
  IntegrationSuiteClient: class {
    async getIntegrationPackages() {
      return read("packages", [], [{ Id: "P1", Name: "Package One" }, { Id: "P2", Name: "Package Two" }]);
    }
    async getDesignTimeArtifactsForPackage(id) { return read("flows", [id], flows[id]); }
    async getExternalizedParameters(id, version) { return read("parameters", [id, version], parameters[id]); }
    async getValueMappingArtifacts() { return read("mappings", [], mappings); }
    async getValueMappingSchemas(id, version) { return read("schemas", [id, version], [schema]); }
    async getValueMappingEntries(id, version, selectedSchema) {
      assert.deepEqual(selectedSchema, schema);
      return read("entries", [id, version], id === "VM1" ? [
        { SrcValue: "needle source", TgtValue: "target" },
        { SourceValue: "zero", TargetValue: 0 },
        { srcValue: "Needle", tgtValue: "NEEDLE" }
      ] : [{ SrcValue: "external", TgtValue: "needle target" }]);
    }
  }
};
require.cache[clientPath] = fake;
const { searchTenantConfiguration } = require("../srv/lib/tenant-search-service");
const request = {
  environment: "DEV", scope: "TENANT", searchIn: "BOTH", matchIn: "BOTH", keyword: "NeEdLe"
};

test("whole-tenant search matches parameter keys and values and mapping source/target values", async () => {
  const result = await searchTenantConfiguration(request);
  assert.equal(result.complete, true);
  assert.equal(result.summary.parameterMatches, 2);
  assert.equal(result.summary.valueMappingMatches, 3);
  assert.equal(result.summary.iflowsScanned, 3);
  assert.equal(result.summary.valueMappingsScanned, 2);
  assert.equal(result.results.find((row) => row.artifactId === "A").matchedIn, "BOTH");
  assert.equal(result.results.find((row) => row.artifactId === "B").matchedIn, "VALUE");
  assert.ok(result.results.some((row) => row.kind === "VALUE_MAPPING" && row.matchedIn === "KEY"));
  assert.equal(result.results.find((row) => row.artifactId === "VM2").schema, "SAP/Code -> EXT/Code");
  assert.ok(calls.some((call) => call.method === "parameters" && call.args.join(",") === "A,1.2"));
  assert.ok(calls.some((call) => call.method === "entries" && call.args.join(",") === "VM2,4.0"));
  assert.equal(calls.filter((call) => call.method === "mappings").length, 1);
});

test("progress reports catalog discovery and completed artifacts without exposing search content", async () => {
  const events = [];
  const result = await searchTenantConfiguration(request, { onProgress: (progress) => events.push(progress) });
  assert.equal(events[0].phase, "catalog");
  const packageEvents = events.filter((event) => event.phase === "packages");
  assert.deepEqual(packageEvents.map((event) => event.packagesListed), [0, 1, 2]);
  const artifactEvents = events.filter((event) => event.phase === "artifacts");
  assert.deepEqual(artifactEvents.map((event) => event.artifactsProcessed), [0, 1, 2, 3, 4, 5]);
  assert.ok(artifactEvents.every((event) => event.artifactsTotal === 5 && event.packagesTotal === 2));
  assert.equal(artifactEvents.at(-1).matchesFound, result.summary.totalMatches);
  assert.ok(!JSON.stringify(events).toLowerCase().includes("needle"));
  assert.ok(!JSON.stringify(events).includes("MT1_Auth"));
});

test("aborted progress scan stops scheduling further tenant reads", async () => {
  const abort = new AbortController();
  await assert.rejects(searchTenantConfiguration(request, {
    signal: abort.signal,
    onProgress: (progress) => { if (progress.phase === "artifacts") abort.abort(); }
  }), { name: "AbortError" });
  assert.ok(!calls.some((call) => call.method === "parameters" || call.method === "schemas"));
});

test("progress counts failed artifact reads as processed and reports errors", async (t) => {
  t.mock.method(console, "error", () => {});
  failures.add("parameters:A");
  const events = [];
  const result = await searchTenantConfiguration(request, { onProgress: (progress) => events.push(progress) });
  const last = events.at(-1);
  assert.equal(result.complete, false);
  assert.equal(last.artifactsProcessed, 5);
  assert.equal(last.errorCount, 1);
  assert.equal(last.matchesFound, result.summary.totalMatches);
});

test("package-scoped key/value scans never read another package's iFlows or mapping entries", async () => {
  const keys = await searchTenantConfiguration({
    ...request, scope: "PACKAGE", packageId: "P1", keyword: "credential_idoc", matchIn: "KEY"
  });
  assert.deepEqual(keys.results.map((row) => row.artifactId), ["A"]);
  const values = await searchTenantConfiguration({
    ...request, scope: "PACKAGE", packageId: "P1", keyword: "mt1_auth", matchIn: "VALUE", searchIn: "PARAMETERS"
  });
  assert.deepEqual(values.results.map((row) => row.artifactId), ["A"]);
  assert.ok(!calls.some((call) => call.method === "flows" && call.args[0] === "P2"));
  assert.ok(!calls.some((call) => call.method === "entries" && call.args[0] === "VM2"));
});

test("content and field selectors isolate reads and preserve false/zero values", async () => {
  const values = await searchTenantConfiguration({ ...request, keyword: "0", matchIn: "VALUE" });
  assert.deepEqual(values.results.map((row) => row.value), ["0", "0"]);
  calls.length = 0;
  const flags = await searchTenantConfiguration({ ...request, searchIn: "PARAMETERS", matchIn: "VALUE", keyword: "false" });
  assert.equal(flags.results[0].value, "false");
  assert.ok(!calls.some((call) => call.method === "mappings"));
  calls.length = 0;
  const keys = await searchTenantConfiguration({ ...request, searchIn: "VALUE_MAPPINGS", matchIn: "KEY" });
  assert.equal(keys.results.length, 2);
  assert.ok(!calls.some((call) => call.method === "flows" || call.method === "parameters"));
});

test("keywords are trimmed and regex metacharacters match literally", async () => {
  parameters.A.push({ ParameterKey: "literal.*key", ParameterValue: "<tag>&" });
  const result = await searchTenantConfiguration({ ...request, keyword: "  .*  " });
  assert.equal(result.keyword, ".*");
  assert.equal(result.summary.totalMatches, 1);
  assert.equal(result.results[0].key, "literal.*key");
  assert.equal(result.results[0].value, "<tag>&");
});

test("scan failures return explicit partial results and never log keywords or configuration values", async (t) => {
  const logs = [];
  t.mock.method(console, "error", (...args) => logs.push(args));
  failures.add("flows:P2");
  failures.add("parameters:A");
  failures.add("entries:VM2");
  const result = await searchTenantConfiguration(request);
  assert.equal(result.complete, false);
  assert.equal(result.errors.length, 3);
  assert.equal(result.summary.errorCount, 3);
  assert.equal(result.summary.valueMappingsScanned, 1);
  assert.ok(result.results.some((row) => row.artifactId === "VM1"));
  const logged = JSON.stringify(logs);
  assert.ok(!logged.includes("MT1_Auth") && !logged.toLowerCase().includes("needle"));
});

test("missing mapping ownership, malformed parameters, and ambiguous versions cannot look like complete scans", async (t) => {
  t.mock.method(console, "error", () => {});
  parameters.A = [{}];
  mappings.push({ Id: "VM1", PackageId: "P1", Version: "2.0" }, { Id: "ORPHAN", Version: "1" });
  const result = await searchTenantConfiguration(request);
  assert.equal(result.complete, false);
  assert.ok(result.errors.some((error) => error.code === "INVALID_CONFIGURATION_RESPONSE"));
  assert.ok(result.errors.some((error) => error.code === "AMBIGUOUS_VALUE_MAPPING_VERSION"));
  assert.ok(result.errors.some((error) => error.code === "INVALID_MAPPING_METADATA"));
  assert.ok(!calls.some((call) => call.method === "schemas" && call.args[0] === "VM1"));
});

test("scans are bounded to four remote reads and clean zero-match results are complete", async () => {
  flows.P1 = Array.from({ length: 19 }, (_, index) => {
    const id = "FLOW_" + index;
    parameters[id] = [];
    return { Id: id, Name: id, Version: "1" };
  });
  const result = await searchTenantConfiguration({ ...request, keyword: "not-present" });
  assert.equal(result.complete, true);
  assert.equal(result.summary.totalMatches, 0);
  assert.equal(result.summary.iflowsScanned, 20);
  assert.ok(maximumActive > 1 && maximumActive <= 4, String(maximumActive));
});

test("comma-separated keywords use OR across selected fields without duplicate rows or remote reads", async () => {
  const events = [];
  const result = await searchTenantConfiguration({
    ...request, keyword: " Credential_IDOC , MT1_Auth, needle, NEEDLE, , "
  }, { onProgress: (progress) => events.push(progress) });
  assert.equal(result.summary.parameterMatches, 4);
  assert.equal(result.summary.valueMappingMatches, 3);
  assert.equal(result.summary.totalMatches, 7);
  assert.equal(result.results.find((row) => row.artifactId === "A" && row.key === "Credential_IDOC").matchedIn, "BOTH");
  assert.equal(result.results.find((row) => row.artifactId === "B" && row.key === "Credential_IDOC").matchedIn, "KEY");
  assert.equal(calls.filter((call) => call.method === "parameters").length, 3);
  assert.equal(calls.filter((call) => call.method === "entries").length, 2);
  assert.equal(events.at(-1).matchesFound, 7);
});

test("multiple terms preserve package scope and key/value selectors for parameters and mappings", async () => {
  const keys = await searchTenantConfiguration({
    ...request, scope: "PACKAGE", packageId: "P1", matchIn: "KEY",
    keyword: "Credential, needle, target"
  });
  assert.equal(keys.summary.parameterMatches, 2);
  assert.equal(keys.summary.valueMappingMatches, 2);
  assert.ok(keys.results.every((row) => row.packageId === "P1" && row.matchedIn === "KEY"));
  const values = await searchTenantConfiguration({
    ...request, matchIn: "VALUE", searchIn: "VALUE_MAPPINGS", keyword: "target, missing, NEEDLE"
  });
  assert.equal(values.summary.totalMatches, 3);
  assert.ok(values.results.every((row) => row.kind === "VALUE_MAPPING" && row.matchedIn === "VALUE"));
  parameters.A.push({ ParameterKey: "literal.*", ParameterValue: "a[b]" });
  const literal = await searchTenantConfiguration({ ...request, keyword: " .*, a[b], missing " });
  assert.equal(literal.summary.totalMatches, 1);
  assert.equal(literal.results[0].matchedIn, "BOTH");
});

test("invalid inputs and unknown packages fail before scanning artifact content", async () => {
  for (const patch of [
    { environment: ["DEV", "QAS"] }, { keyword: " " }, { keyword: " , , " }, { scope: "ANY" }, { searchIn: "ANY" },
    { matchIn: "ANY" }, { scope: "PACKAGE" }, { scope: "PACKAGE", packageId: ["P1", "P2"] },
    { scope: "PACKAGE", packageId: "MISSING" }, { packageId: "P1" }
  ]) {
    await assert.rejects(searchTenantConfiguration({ ...request, ...patch }), (error) => error.statusCode === 400);
  }
  assert.ok(!calls.some((call) => call.method !== "packages"));
});
