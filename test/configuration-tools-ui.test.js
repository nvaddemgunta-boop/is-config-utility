const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { SaxesParser } = require("saxes");

const webapp = path.join(__dirname, "..", "app", "iflow-compare-ui", "webapp");
let payloadService;
vm.runInNewContext(fs.readFileSync(path.join(webapp, "util", "PayloadToolsService.js"), "utf8"), {
  sap: { ui: { define(_dependencies, factory) { payloadService = factory(); } } }
});

function harness(browser = {}) {
  const models = {};
  const messages = [];
  class JSONModel {
    constructor(data) { this.data = data; }
    getData() { return this.data; }
    getProperty(key) { return this.data[key.slice(1)]; }
    setProperty(key, value) { this.data[key.slice(1)] = value; }
    setSizeLimit(size) { this.sizeLimit = size; }
  }
  let definition;
  const context = {
    console, AbortController, TextDecoder,
    ...browser,
    sap: { ui: { define(dependencies, factory) {
      definition = factory(...dependencies.map((dependency) => {
        if (dependency === "sap/ui/core/mvc/Controller") {
          return { extend(_name, value) { return value; } };
        }
        if (dependency === "sap/ui/model/json/JSONModel") {
          return JSONModel;
        }
        if (dependency === "sap/m/MessageToast") {
          return { show(message) { messages.push(message); } };
        }
        if (dependency === "btpis/iflowcompare/util/PayloadToolsService") {
          return payloadService;
        }
        return { show() {} };
      }));
    } } }
  };
  vm.runInNewContext(fs.readFileSync(path.join(webapp, "controller", "App.controller.js"), "utf8"), context);
  const controller = Object.create(definition);
  controller.getView = () => ({
    setModel(model, name) { models[name] = model; },
    getModel(name) { return models[name]; }
  });
  controller._loadEnvironments = () => {};
  controller._setActiveFeatureStep = () => {};
  controller.byId = () => ({
    getItems() {
      return models.configExport.data.visiblePackages.map((pkg) => ({
        getBindingContext() { return { getObject() { return pkg; } }; }
      }));
    },
    expand() {}
  });
  controller.onInit();
  return { controller, models, messages };
}

function selectPackage(controller, packageId) {
  const model = controller.getView().getModel("configExport");
  if (!model.data.packages.some((pkg) => pkg.packageId === packageId)) {
    model.data.packages.push({ packageId, packageName: packageId, isPackage: true, iflows: [] });
  }
  return controller.onExportPackageSelect({
    getParameter() { return true; },
    getSource() { return { getBindingContext() { return { getObject() { return { packageId }; } }; } }; }
  });
}

test("comparison cells highlight individual characters while leaving common text neutral", () => {
  const { controller } = harness();
  const source = controller.formatComparisonSourceValue("timeout 30 seconds", "timeout 60 seconds", "CHANGED");
  const target = controller.formatComparisonTargetValue("timeout 30 seconds", "timeout 60 seconds", "CHANGED");
  assert.match(source, /comparisonDiffValue payloadDiffRemoved/);
  assert.match(source, /timeout <span class="payloadDiffWordRemoved">3<\/span>0 seconds/);
  assert.match(target, /comparisonDiffValue payloadDiffAdded/);
  assert.match(target, /timeout <span class="payloadDiffWordAdded">6<\/span>0 seconds/);
  assert.doesNotMatch(controller.formatComparisonSourceValue("same", "same", "SAME"), /payloadDiff(Removed|Added|Word)/);
  for (const [left, right, suffix] of [["dx1:443", "qx1:443", "x1:443"], ["DK1", "QK1", "K1"]]) {
    assert.match(controller.formatComparisonSourceValue(left, right, "CHANGED"),
      new RegExp('payloadDiffWordRemoved">' + left[0] + '</span>' + suffix));
    assert.match(controller.formatComparisonTargetValue(left, right, "CHANGED"),
      new RegExp('payloadDiffWordAdded">' + right[0] + '</span>' + suffix));
  }
});

test("runtime result buttons filter artifacts across packages without changing results or summary counts", async () => {
  const { controller, models } = harness();
  const model = models.deploymentRuntime;
  const statuses = ["SAME", "DIFFERENT", "MISSING_IN_SOURCE", "MISSING_IN_TARGET", "NOT_DEPLOYED", "ERROR"];
  const rows = statuses.map((status, index) => ({ artifactId: "A" + index, status }));
  const packageResults = [
    { packageId: "P1", packageName: "First", artifacts: rows.slice(0, 3) },
    { packageId: "P2", packageName: "Second", artifacts: rows.slice(3).concat([{ artifactId: "A6", status: "SAME" }]) },
    { packageId: "EMPTY", artifacts: [] }
  ];
  const summary = { totalArtifacts: 7, same: 2, different: 1, missingInSource: 1, missingInTarget: 1, notDeployed: 1, errors: 1 };
  const snapshot = JSON.stringify(packageResults);
  Object.assign(model.data, { sourceEnvironment: "DEV", targetEnvironment: "QAS" });
  controller._deploymentSourcePackages = [{ packageId: "P1", selected: true }];
  let requests = 0;
  controller._requestFeatureJson = async () => {
    requests++;
    return { packageResults, summary };
  };
  await controller.onDeploymentRuntimeCompare();
  assert.equal(model.data.packageResults, packageResults);
  for (const status of statuses) {
    controller.onDeploymentResultFilterPress({ getSource() { return { data() { return status; } }; } });
    const filteredRows = model.data.packageResults.flatMap((pkg) => pkg.artifacts);
    assert.equal(model.data.selectedFilter, status);
    assert.equal(filteredRows.length, status === "SAME" ? 2 : 1);
    assert.ok(filteredRows.every((row) => row.status === status));
    assert.ok(model.data.packageResults.every((pkg) => pkg.artifacts.length > 0));
    assert.equal(model.data.summary, summary);
    assert.equal(JSON.stringify(packageResults), snapshot);
  }
  assert.equal(requests, 1);
  controller.onDeploymentResultFilterPress({ getSource() { return { data() { return "ALL"; } }; } });
  assert.equal(model.data.packageResults, packageResults);
  assert.equal(model.data.packageResults[0].packageName, "First");
  assert.equal(model.data.packageResults.length, 3);
});

test("Started runtime filter requires both sides to be STARTED regardless of version comparison", () => {
  const { controller, models } = harness();
  const model = models.deploymentRuntime;
  const artifacts = [
    { artifactId: "same", status: "SAME", sourceStatus: "STARTED", targetStatus: "STARTED" },
    { artifactId: "different", status: "DIFFERENT", sourceStatus: "STARTED", targetStatus: "STARTED" },
    { artifactId: "source-only", status: "DIFFERENT", sourceStatus: "STARTED", targetStatus: "STOPPED" },
    { artifactId: "target-only", status: "MISSING_IN_SOURCE", sourceStatus: "NOT_DEPLOYED", targetStatus: "STARTED" },
    { artifactId: "neither", status: "NOT_DEPLOYED", sourceStatus: "NOT_DEPLOYED", targetStatus: "NOT_DEPLOYED" },
    { artifactId: "missing-status", status: "ERROR", sourceStatus: "STARTED" }
  ];
  model.data.allPackageResults = [
    { packageId: "P1", artifacts: artifacts.slice(0, 3) },
    { packageId: "P2", artifacts: artifacts.slice(3) }
  ];
  const original = JSON.stringify(model.data.allPackageResults);
  const summary = model.data.summary;
  controller.onDeploymentResultFilterPress({ getSource() { return { data() { return "STARTED"; } }; } });
  assert.equal(model.data.selectedFilter, "STARTED");
  assert.equal(model.data.packageResults.length, 1);
  assert.deepEqual(model.data.packageResults[0].artifacts.map((row) => row.artifactId), ["same", "different"]);
  assert.equal(model.data.summary, summary);
  assert.equal(JSON.stringify(model.data.allPackageResults), original);
  controller.onDeploymentResultFilterPress({ getSource() { return { data() { return "ALL"; } }; } });
  assert.equal(model.data.packageResults, model.data.allPackageResults);
  model.data.allPackageResults = [{ packageId: "P2", artifacts: artifacts.slice(3) }];
  controller.onDeploymentResultFilterPress({ getSource() { return { data() { return "STARTED"; } }; } });
  assert.equal(model.data.packageResults.length, 0);
});

test("runtime filters support no matches and reset when results are cleared or compared again", async () => {
  const { controller, models } = harness();
  const model = models.deploymentRuntime;
  Object.assign(model.data, { sourceEnvironment: "DEV", targetEnvironment: "QAS" });
  controller._deploymentSourcePackages = [{ packageId: "P", selected: true }];
  controller._requestFeatureJson = async () => ({
    summary: { same: 1 },
    packageResults: [{ packageId: "P", artifacts: [{ artifactId: "A", status: "SAME" }] }]
  });
  await controller.onDeploymentRuntimeCompare();
  controller.onDeploymentResultFilterPress({ getSource() { return { data() { return "ERROR"; } }; } });
  assert.equal(model.data.packageResults.length, 0);
  assert.equal(model.data.summary.same, 1);
  await controller.onDeploymentRuntimeCompare();
  assert.equal(model.data.selectedFilter, "ALL");
  assert.equal(model.data.packageResults.length, 1);
  controller.onDeploymentResultFilterPress({ getSource() { return { data() { return "SAME"; } }; } });
  controller._clearDeploymentResults();
  assert.equal(model.data.selectedFilter, "ALL");
  assert.equal(model.data.allPackageResults.length, 0);
  assert.equal(model.data.packageResults.length, 0);
  assert.equal(model.data.summary.totalArtifacts, 0);
});

test("runtime version cells retain character highlights and missing-version placeholders", () => {
  const { controller } = harness();
  assert.match(controller.formatRuntimeSourceValue("1.0.0", "1.0.1"), /1\.0\.<span class="payloadDiffWordRemoved">0<\/span>/);
  assert.match(controller.formatRuntimeTargetValue("1.0.0", "1.0.1"), /1\.0\.<span class="payloadDiffWordAdded">1<\/span>/);
  for (const value of ["1.0.0", ""]) {
    assert.doesNotMatch(controller.formatRuntimeSourceValue(value, value), /payloadDiff(Removed|Added|Word)/);
    assert.doesNotMatch(controller.formatRuntimeTargetValue(value, value), /payloadDiff(Removed|Added|Word)/);
  }
  for (const [left, right] of [["", "1.0"], ["1.0", ""]]) {
    for (const [html, expected] of [
      [controller.formatRuntimeSourceValue(left, right), left || "-"],
      [controller.formatRuntimeTargetValue(left, right), right || "-"]
    ]) {
      let text = "";
      const parser = new SaxesParser();
      parser.on("text", (value) => { text += value; });
      parser.write(html).close();
      assert.equal(text, expected);
      assert.match(html, /payloadDiffWord(Removed|Added)/);
    }
  }
});

test("runtime status differences keep whole-value backgrounds without character highlights", () => {
  const { controller } = harness();
  for (const [source, target] of [
    ["NOT_DEPLOYED", "STARTED"], ["STARTED", "MISSING"], ["ERROR", "MISSING"],
    ['<error> & "source"', "STARTED"]
  ]) {
    for (const [html, expected, background] of [
      [controller.formatRuntimeSourceStatus(source, target), source, "payloadDiffRemoved"],
      [controller.formatRuntimeTargetStatus(source, target), target, "payloadDiffAdded"]
    ]) {
      assert.match(html, new RegExp('class="comparisonDiffValue ' + background + '"'));
      assert.doesNotMatch(html, /payloadDiffWord|<span|<error>/);
      let text = "";
      const parser = new SaxesParser();
      parser.on("text", (value) => { text += value; });
      parser.write(html).close();
      assert.equal(text, expected);
    }
  }
  for (const status of ["STARTED", "NOT_DEPLOYED", "ERROR", "MISSING"]) {
    assert.doesNotMatch(controller.formatRuntimeSourceStatus(status, status), /payloadDiff/);
    assert.doesNotMatch(controller.formatRuntimeTargetStatus(status, status), /payloadDiff/);
  }
});

test("runtime view binds status backgrounds separately from character-highlighted versions", () => {
  const source = fs.readFileSync(path.join(webapp, "view", "App.view.xml"), "utf8");
  const statuses = [];
  const versions = [];
  const parser = new SaxesParser();
  parser.on("opentag", (tag) => {
    if (tag.name === "core:HTML") {
      const content = tag.attributes.content || "";
      if (content.includes("deploymentRuntime>sourceStatus")) {
        assert.match(content, /deploymentRuntime>targetStatus/);
        assert.match(content, /\.formatRuntime(Source|Target)Status/);
        statuses.push(content.includes(".formatRuntimeSourceStatus") ? "source" : "target");
      }
      if (content.includes("deploymentRuntime>sourceVersion")) {
        assert.match(content, /deploymentRuntime>targetVersion/);
        assert.match(content, /\.formatRuntime(Source|Target)Value/);
        versions.push(content.includes(".formatRuntimeSourceValue") ? "source" : "target");
      }
    }
  });
  parser.write(source).close();
  assert.deepEqual(statuses, ["source", "target"]);
  assert.deepEqual(versions, ["source", "target"]);
});

test("comparison highlights distinguish added, removed, and empty values", () => {
  const { controller } = harness();
  const addedSource = controller.formatComparisonSourceValue("", "", "ADDED_IN_TARGET");
  const addedTarget = controller.formatComparisonTargetValue("", "", "ADDED_IN_TARGET");
  assert.match(addedSource, /payloadDiffEmpty.*Not present/);
  assert.match(addedTarget, /payloadDiffAdded.*payloadDiffWordAdded.*\(empty\)/);
  assert.match(controller.formatComparisonSourceValue("old", "", "REMOVED_FROM_TARGET"), /payloadDiffWordRemoved">old/);
  assert.match(controller.formatComparisonTargetValue("old", "", "REMOVED_FROM_TARGET"), /payloadDiffEmpty.*Not present/);
  assert.match(controller.formatComparisonSourceValue("", "new", "CHANGED"), /payloadDiffRemoved.*\(empty\)/);
  assert.match(controller.formatComparisonTargetValue("old", "", "CHANGED"), /payloadDiffAdded.*\(empty\)/);
});

test("comparison HTML escapes values and preserves multiline content and whitespace", () => {
  const { controller } = harness();
  const source = '<script>alert("source")</script>\n  A & B\t';
  const target = '<img src=x onerror="bad">\n  A & C\t';
  for (const [html, original] of [
    [controller.formatComparisonSourceValue(source, target, "CHANGED"), source],
    [controller.formatComparisonTargetValue(source, target, "CHANGED"), target],
    [controller.formatComparisonSourceValue(source, source, "SAME"), source]
  ]) {
    let text = "";
    const parser = new SaxesParser();
    parser.on("text", (value) => { text += value; });
    parser.write(html).close();
    assert.equal(text, original);
    assert.doesNotMatch(html, /<(script|img)\b/);
    assert.match(html, /&lt;/);
    assert.match(html, /&amp;/);
  }
});

test("POST requests fetch a fresh session CSRF token and forward it on every JSON and stream request", async () => {
  const calls = [];
  let tokenNumber = 0;
  const { controller } = harness({
    fetch: async (url, options) => {
      calls.push({ url, options });
      assert.equal(options.credentials, "same-origin");
      if (options.method === "GET") {
        assert.equal(url, "/api/environments");
        assert.equal(options.headers["X-CSRF-Token"], "Fetch");
        assert.equal(options.cache, "no-store");
        return new Response('[]', { headers: { "content-type": "application/json", "x-csrf-token": "token-" + ++tokenNumber } });
      }
      assert.equal(options.headers["X-CSRF-Token"], "token-" + tokenNumber);
      assert.equal(JSON.parse(options.body).example, "value");
      if (url.endsWith("/stream")) {
        return new Response('{"type":"result","result":{"complete":true}}\n', {
          headers: { "content-type": "application/x-ndjson" }
        });
      }
      return new Response('{"complete":true}', { headers: { "content-type": "application/json" } });
    }
  });
  for (const url of ["/api/compare", "/api/value-mappings/compare", "/api/deployment-runtime/compare",
    "/api/configuration-export", "/api/payload-tools/validate", "/api/payload-tools/format-yaml"]) {
    assert.equal((await controller._requestFeatureJson(url, { example: "value" })).complete, true);
  }
  const signal = new AbortController().signal;
  assert.equal((await controller._requestTenantSearch({ example: "value" }, signal, () => {})).complete, true);
  assert.equal(calls.length, 14);
  assert.equal(calls.at(-1).options.signal, signal);
  assert.equal(calls.at(-2).options.signal, signal);
});

test("direct local POSTs work when the successful token GET issues no token", async () => {
  const { controller } = harness({
    fetch: async (_url, options) => {
      if (options.method === "POST") {
        assert.equal(options.headers["X-CSRF-Token"], undefined);
      }
      return new Response('{"valid":true}', { headers: { "content-type": "application/json" } });
    }
  });
  assert.equal((await controller._requestFeatureJson("/api/payload-tools/validate", {})).valid, true);
});

test("iFlow, Value Mapping, and runtime compare handlers all use CSRF-protected requests", async () => {
  const posts = [];
  const { controller, models, messages } = harness({
    fetch: async (url, options) => {
      if (options.method === "GET") {
        return new Response("[]", { headers: { "content-type": "application/json", "x-csrf-token": "session-token" } });
      }
      assert.equal(options.headers["X-CSRF-Token"], "session-token");
      posts.push({ url, body: JSON.parse(options.body) });
      return new Response('{"summary":{},"packageResults":[],"results":[]}', { headers: { "content-type": "application/json" } });
    }
  });
  controller._sourceEnvironment = controller._vmSourceEnvironment = "DEV";
  controller._targetEnvironment = controller._vmTargetEnvironment = "QAS";
  controller._getSelectedSourceArtifacts = controller._getSelectedVmArtifacts = () => [{ packageId: "P", artifactId: "A" }];
  models.result.setData = () => {};
  controller._prepareParameterComparisonResults = controller._prepareVmComparisonResults = () => {};
  await controller.onComparePress();
  await controller.onVmComparePress();
  Object.assign(models.deploymentRuntime.data, { sourceEnvironment: "DEV", targetEnvironment: "QAS", mode: "PACKAGE" });
  controller._deploymentSourcePackages = [{ packageId: "P", selected: true }];
  await controller.onDeploymentRuntimeCompare();
  assert.deepEqual(posts.map((post) => post.url), ["/api/compare", "/api/value-mappings/compare", "/api/deployment-runtime/compare"]);
  assert.ok(posts.every((post) => post.body.sourceEnvironment === "DEV" && post.body.targetEnvironment === "QAS"));
  assert.ok(messages.includes("Comparison completed"));
  assert.ok(messages.includes("Value Mapping comparison completed."));
  assert.ok(messages.includes("Deployment runtime comparison completed."));
});

test("plain-text Forbidden and login HTML produce actionable errors rather than JSON parse failures", async () => {
  let phase = "token-denied";
  let posts = 0;
  const { controller } = harness({
    fetch: async (_url, options) => {
      if (phase === "token-denied") {
        return new Response("Forbidden", { status: 403 });
      }
      if (phase === "login") {
        return new Response("<html>Sign in</html>", { headers: { "content-type": "text/html" } });
      }
      if (options.method === "GET") {
        return new Response("[]", { headers: { "content-type": "application/json", "x-csrf-token": "valid-token" } });
      }
      posts++;
      return phase === "post-denied" ? new Response("Forbidden", { status: 403 }) :
        new Response('{"error":{"message":"Destination unavailable"}}', { status: 502, headers: { "content-type": "application/json" } });
    }
  });
  await assert.rejects(controller._requestFeatureJson("/api/compare", {}), /403.*access denied/);
  assert.equal(posts, 0);
  phase = "login";
  await assert.rejects(controller._requestFeatureJson("/api/compare", {}), /sign in again/);
  assert.equal(posts, 0);
  phase = "post-denied";
  await assert.rejects(controller._requestFeatureJson("/api/compare", {}), /403.*CSRF/);
  assert.equal(posts, 1);
  phase = "backend-error";
  await assert.rejects(controller._requestFeatureJson("/api/compare", {}), /Destination unavailable/);
  assert.equal(posts, 2);
});

test("cancelling during CSRF retrieval prevents the tenant search POST", async () => {
  const abort = new AbortController();
  let calls = 0;
  const { controller } = harness({
    fetch: async (_url, options) => {
      calls++;
      assert.equal(options.signal, abort.signal);
      abort.abort();
      return new Response("[]", { headers: { "content-type": "application/json" } });
    }
  });
  await assert.rejects(controller._requestTenantSearch({}, abort.signal, () => {}), { name: "AbortError" });
  assert.equal(calls, 1);
});

test("package change clears selections and ignores stale artifact responses", async () => {
  const { controller, models } = harness();
  const model = models.configExport;
  model.data.environment = "DEV";
  const requests = [];
  controller._requestFeatureJson = (url) => new Promise((resolve) => requests.push({ url, resolve }));
  const first = selectPackage(controller, "FIRST");
  model.data.iflows = [{ artifactId: "OLD", selected: true }];
  const second = selectPackage(controller, "SECOND");
  assert.equal(model.data.iflows.length, 0);
  assert.equal(model.data.allIflowsSelected, false);
  assert.equal(model.data.someIflowsSelected, false);
  requests[1].resolve({ iflows: [{ artifactId: "B", selected: false }] });
  await second;
  requests[0].resolve({ iflows: [{ artifactId: "A", selected: true }] });
  await first;
  assert.equal(model.data.packageId, "SECOND");
  assert.equal(model.data.iflows[0].artifactId, "B");
  assert.equal(model.data.artifactsLoading, false);
});

test("environment changes discard old packages and pending artifact requests", async () => {
  const { controller, models } = harness();
  const model = models.configExport;
  const requests = [];
  controller._requestFeatureJson = (url) => new Promise((resolve) => requests.push({ url, resolve }));
  model.data.environment = "DEV";
  const dev = controller.onExportEnvironmentChange();
  const artifacts = selectPackage(controller, "OLD");
  model.data.environment = "QAS";
  const qas = controller.onExportEnvironmentChange();
  requests[2].resolve({ packages: Array.from({ length: 151 }, (_, index) => ({ packageId: String(index) })) });
  await qas;
  requests[0].resolve({ packages: [{ packageId: "STALE" }] });
  requests[1].resolve({ iflows: [{ artifactId: "STALE" }] });
  await Promise.all([dev, artifacts]);
  assert.equal(model.data.packageId, "");
  assert.equal(model.data.packages.length, 151);
  assert.equal(model.sizeLimit, 151);
  assert.equal(model.data.iflows.length, 0);
});

test("export displays the selected iFlows' configuration without downloading and clears failed output", async () => {
  const { controller, models } = harness();
  const model = models.configExport;
  Object.assign(model.data, {
    environment: "DEV", packageId: "PKG",
    iflows: [{ artifactId: "A", selected: true }, { artifactId: "B", selected: false }]
  });
  controller._requestFeatureJson = async (url, body) => {
    assert.equal(url, "/api/configuration-export");
    assert.equal(body.packageId, "PKG");
    assert.deepEqual(Array.from(body.artifactIds), ["A"]);
    return { content: '{"packageId":"PKG","artifacts":[{"artifactId":"A"}]}', parameterCount: 2, artifactCount: 1 };
  };
  await controller.onExportConfiguration();
  assert.equal(model.data.output, '{"packageId":"PKG","artifacts":[{"artifactId":"A"}]}');
  assert.equal(model.data.statusState, "Success");
  controller._requestFeatureJson = async () => { throw new Error("Tenant offline"); };
  await controller.onExportConfiguration();
  assert.equal(model.data.output, "");
  assert.equal(model.data.statusState, "Error");
  assert.equal(model.data.exporting, false);
  model.data.iflows = [];
  await controller.onExportConfiguration();
  assert.equal(model.data.statusState, "Warning");
});

test("expanding a different package selects it exclusively and clears prior selections and output", async () => {
  const { controller, models } = harness();
  const model = models.configExport;
  const oldFlow = { artifactId: "OLD", selected: true };
  Object.assign(model.data, {
    environment: "DEV", packageId: "FIRST", output: "Old export",
    packages: [
      { packageId: "FIRST", packageName: "First", isPackage: true, iflows: [oldFlow], iflowsLoaded: true },
      { packageId: "SECOND", packageName: "Second", isPackage: true, iflows: [] }
    ]
  });
  controller._requestFeatureJson = async () => ({ iflows: [{ artifactId: "NEW", artifactName: "New flow" }] });
  await controller.onExportTreeToggle({
    getParameter(name) {
      return name === "expanded" ? true : { getObject() { return model.data.packages[1]; } };
    }
  });
  assert.equal(model.data.packageId, "SECOND");
  assert.equal(oldFlow.selected, false);
  assert.equal(model.data.output, "");
  assert.equal(model.data.packages[1].iflows[0], model.data.iflows[0]);
  assert.equal(model.data.iflows[0].packageId, "SECOND");
  controller.onExportSearch({ getParameter(name) { return name === "newValue" ? "New flow" : undefined; } });
  assert.equal(model.data.visiblePackages.length, 1);
  assert.equal(model.data.visiblePackages[0].packageId, "SECOND");
});

test("selection or format changes discard pending export results", async () => {
  const { controller, models } = harness();
  const model = models.configExport;
  Object.assign(model.data, { environment: "DEV", packageId: "P", iflows: [{ artifactId: "A", selected: true }] });
  let resolve;
  controller._requestFeatureJson = () => new Promise((done) => { resolve = done; });
  const pending = controller.onExportConfiguration();
  controller.onExportSelectionChange();
  resolve({ content: "Stale export", artifactCount: 1, parameterCount: 1 });
  await pending;
  assert.equal(model.data.output, "");
  assert.equal(model.data.statusText, "");
  assert.equal(model.data.exporting, false);
});

test("select all includes filtered-out iFlows, supports clearing, and reflects partial selection", async () => {
  const { controller, models } = harness();
  const model = models.configExport;
  const iflows = [
    { artifactId: "A", artifactName: "Visible flow", selected: false },
    { artifactId: "B", artifactName: "Hidden flow", selected: false }
  ];
  const otherFlow = { artifactId: "OTHER", selected: false };
  Object.assign(model.data, {
    environment: "DEV", packageId: "P", iflows, output: "Old export",
    packages: [{ packageId: "P", iflows }, { packageId: "OTHER_P", iflows: [otherFlow] }],
    visiblePackages: [{ packageId: "P", iflows: [iflows[0]] }]
  });
  controller.onExportSelectAll({ getParameter() { return true; } });
  assert.ok(iflows.every((artifact) => artifact.selected));
  assert.equal(otherFlow.selected, false);
  assert.equal(model.data.output, "");
  assert.equal(model.data.allIflowsSelected, true);
  assert.equal(model.data.someIflowsSelected, false);
  controller._requestFeatureJson = async (_url, body) => {
    assert.deepEqual(Array.from(body.artifactIds), ["A", "B"]);
    return { content: "Both flows", artifactCount: 2, parameterCount: 0 };
  };
  await controller.onExportConfiguration();
  iflows[0].selected = false;
  controller.onExportSelectionChange();
  assert.equal(model.data.allIflowsSelected, false);
  assert.equal(model.data.someIflowsSelected, true);
  assert.equal(model.data.output, "");
  controller.onExportSelectAll({ getParameter() { return false; } });
  assert.ok(iflows.every((artifact) => !artifact.selected));
  assert.equal(model.data.allIflowsSelected, false);
  assert.equal(model.data.someIflowsSelected, false);
  model.data.iflows = [];
  controller.onExportSelectionChange();
  assert.equal(model.data.allIflowsSelected, false);
});

test("copying export and payload output preserves the exact text", async () => {
  const copied = [];
  const { controller, models, messages } = harness({
    navigator: { clipboard: { async writeText(text) { copied.push(text); } } }
  });
  models.configExport.data.output = 'key: "  value  "\nlist:\n  - item\n';
  models.payloadTools.data.output = '{"value":"payload"}';
  await controller.onExportCopyOutput();
  await controller.onPayloadCopyOutput();
  assert.deepEqual(copied, [models.configExport.data.output, models.payloadTools.data.output]);
  assert.deepEqual(messages, ["Output copied to clipboard.", "Output copied to clipboard."]);
  models.configExport.data.output = "";
  await controller.onExportCopyOutput();
  assert.equal(copied.length, 2);
  assert.equal(messages.at(-1), "No output to copy.");
});

test("copy permission errors are reported without claiming success", async () => {
  const errors = [];
  const { controller, models, messages } = harness({
    navigator: { clipboard: { async writeText() { throw new Error("Permission denied"); } } },
    console: { error(error) { errors.push(error); } }
  });
  models.configExport.data.output = "key: value";
  await controller.onExportCopyOutput();
  assert.deepEqual(messages, ["Unable to copy to clipboard in this browser."]);
  assert.equal(errors[0].message, "Permission denied");
});

test("legacy clipboard fallback cleans up and reports unsuccessful copies", async () => {
  for (const success of [true, false]) {
    let removed = false;
    let textarea;
    const { controller, models, messages } = harness({
      navigator: {},
      console: { error() {} },
      document: {
        createElement() { textarea = { style: {}, select() {} }; return textarea; },
        body: { appendChild() {}, removeChild(element) { assert.equal(element, textarea); removed = true; } },
        execCommand(command) { assert.equal(command, "copy"); return success; }
      }
    });
    models.configExport.data.output = "key: value\n";
    await controller.onExportCopyOutput();
    assert.equal(textarea.value, models.configExport.data.output);
    assert.equal(removed, true);
    assert.deepEqual(messages, [success ? "Output copied to clipboard." : "Unable to copy to clipboard in this browser."]);
  }
});

test("YAML navigation activates validation and all validators show results and network errors", async () => {
  const { controller, models } = harness();
  controller.onFeatureButtonPress({ getSource() { return { data() { return "YAML_VALIDATOR"; } }; } });
  assert.equal(models.view.data.activeFeature, "YAML_VALIDATOR");
  assert.equal(models.payloadTools.data.tool, "YAML_VALIDATE");
  for (const format of ["YAML", "XML", "JSON"]) {
    Object.assign(models.payloadTools.data, { tool: format + "_VALIDATE", input: "invalid" });
    controller._requestFeatureJson = async (_url, body) => {
      assert.equal(body.format, format);
      return { valid: false, message: "Invalid syntax", line: 2, column: 3 };
    };
    await controller.onPayloadRun();
    assert.equal(models.payloadTools.data.statusState, "Error");
    assert.match(models.payloadTools.data.output, /line 2, column 3/);
  }
  controller._requestFeatureJson = async () => ({ valid: true, message: "Valid JSON syntax." });
  await controller.onPayloadRun();
  assert.equal(models.payloadTools.data.statusState, "Success");
  controller._requestFeatureJson = async () => { throw new Error("Server unavailable"); };
  await controller.onPayloadRun();
  assert.equal(models.payloadTools.data.statusState, "Error");
  assert.equal(models.payloadTools.data.output, "");
  assert.equal(models.payloadTools.data.validating, false);
  controller._lastPayloadTool = "JSON_FORMAT";
  models.payloadTools.data.tool = "YAML_VALIDATE";
  controller.onFeatureButtonPress({ getSource() { return { data() { return "PAYLOAD_TOOLS"; } }; } });
  assert.equal(models.payloadTools.data.tool, "JSON_FORMAT");
});

test("changing tools discards an outstanding validation result", async () => {
  const { controller, models } = harness();
  Object.assign(models.payloadTools.data, { tool: "YAML_VALIDATE", input: "a: 1" });
  let resolve;
  controller._requestFeatureJson = () => new Promise((done) => { resolve = done; });
  const pending = controller.onPayloadRun();
  models.payloadTools.data.tool = "CONVERT";
  controller.onPayloadToolChange();
  resolve({ valid: true, message: "Old validation" });
  await pending;
  assert.equal(models.payloadTools.data.output, "");
  assert.equal(models.payloadTools.data.statusText, "");
});

test("Format YAML displays formatted output, preserves input, and reports formatting failures", async () => {
  const { controller, models } = harness();
  const model = models.payloadTools;
  const input = "a:\n    b: 1";
  Object.assign(model.data, { tool: "YAML_VALIDATE", input });
  controller._requestFeatureJson = async (url, body) => {
    assert.equal(url, "/api/payload-tools/format-yaml");
    assert.equal(body.input, input);
    return { valid: true, output: "a:\n  b: 1\n", message: "YAML formatted." };
  };
  await controller.onPayloadFormatYaml();
  assert.equal(model.data.output, "a:\n  b: 1\n");
  assert.equal(model.data.input, input);
  assert.equal(model.data.yamlFormatted, true);
  assert.equal(model.data.validating, false);
  controller._requestFeatureJson = async () => ({
    valid: false, output: "", message: "Invalid YAML", line: 2, column: 3
  });
  await controller.onPayloadFormatYaml();
  assert.equal(model.data.output, "");
  assert.equal(model.data.statusState, "Error");
  assert.equal(model.data.yamlFormatted, false);
  assert.match(model.data.statusText, /line 2, column 3/);
});

test("switching tools discards a pending YAML formatting response", async () => {
  const { controller, models } = harness();
  Object.assign(models.payloadTools.data, { tool: "YAML_VALIDATE", input: "a: 1" });
  let resolve;
  controller._requestFeatureJson = () => new Promise((done) => { resolve = done; });
  const pending = controller.onPayloadFormatYaml();
  models.payloadTools.data.tool = "CONVERT";
  controller.onPayloadToolChange();
  resolve({ valid: true, output: "a: 1\n", message: "YAML formatted." });
  await pending;
  assert.equal(models.payloadTools.data.output, "");
  assert.equal(models.payloadTools.data.yamlFormatted, false);
});

test("clearing input discards an outstanding validation result", async () => {
  const { controller, models } = harness();
  Object.assign(models.payloadTools.data, { tool: "YAML_VALIDATE", input: "a: 1" });
  let resolve;
  controller._requestFeatureJson = () => new Promise((done) => { resolve = done; });
  const pending = controller.onPayloadRun();
  controller.onPayloadClear();
  resolve({ valid: true, message: "Old validation" });
  await pending;
  assert.equal(models.payloadTools.data.input, "");
  assert.equal(models.payloadTools.data.output, "");
  assert.equal(models.payloadTools.data.statusText, "");
  assert.equal(models.payloadTools.data.validating, false);
});

test("epoch tool runs locally in both directions, loads unit-aware samples, and clears stale output", async () => {
  const { controller, models } = harness();
  const model = models.payloadTools;
  model.data.tool = "EPOCH";
  controller._requestFeatureJson = async () => { assert.fail("Epoch conversion must stay local"); };
  controller.onPayloadLoadSample();
  assert.equal(model.data.input, "1704067200");
  await controller.onPayloadRun();
  assert.equal(model.data.output, "2024-01-01T00:00:00.000Z");
  assert.equal(model.data.statusState, "Success");
  model.data.epochUnit = "MILLISECONDS";
  controller.onPayloadConversionTypeChange();
  assert.equal(model.data.output, "");
  controller.onPayloadLoadSample();
  assert.equal(model.data.input, "1704067200000");
  await controller.onPayloadRun();
  assert.equal(model.data.output, "2024-01-01T00:00:00.000Z");
  model.data.epochDirection = "DATE_TO_EPOCH";
  controller.onPayloadConversionTypeChange();
  assert.equal(model.data.output, "");
  controller.onPayloadLoadSample();
  assert.equal(model.data.input, "2024-01-01T00:00:00Z");
  await controller.onPayloadRun();
  assert.equal(model.data.output, "1704067200000");
  model.data.input = "2024-02-30T00:00:00Z";
  await controller.onPayloadRun();
  assert.equal(model.data.output, "");
  assert.equal(model.data.statusState, "Error");
});

test("epoch timezone changes clear results, use custom zones, and leave reverse conversion independent", async () => {
  const { controller, models } = harness();
  const model = models.payloadTools;
  Object.assign(model.data, { tool: "EPOCH", input: "1704067200" });
  controller._requestFeatureJson = async () => { assert.fail("Timezone conversion must stay local"); };
  await controller.onPayloadRun();
  assert.equal(model.data.output, "2024-01-01T00:00:00.000Z");
  model.data.epochTimeZone = "America/Los_Angeles";
  controller.onPayloadConversionTypeChange();
  assert.equal(model.data.output, "");
  await controller.onPayloadRun();
  assert.equal(model.data.output, "2023-12-31T16:00:00.000-08:00");
  assert.match(model.data.statusText, /America\/Los_Angeles/);
  model.data.epochTimeZone = "CUSTOM";
  model.data.epochCustomTimeZone = "  Asia/Kolkata  ";
  controller.onPayloadConversionTypeChange();
  assert.equal(model.data.output, "");
  await controller.onPayloadRun();
  assert.equal(model.data.output, "2024-01-01T05:30:00.000+05:30");
  for (const zone of ["", "Invalid/Zone"]) {
    model.data.epochCustomTimeZone = zone;
    await controller.onPayloadRun();
    assert.equal(model.data.statusState, "Error");
    assert.equal(model.data.output, "");
  }
  model.data.epochDirection = "DATE_TO_EPOCH";
  model.data.input = "2024-01-01T05:30:00+05:30";
  await controller.onPayloadRun();
  assert.equal(model.data.output, "1704067200");
  assert.equal(model.data.statusState, "Success");
});

test("tenant search navigation validates required criteria without sending incomplete requests", async () => {
  const { controller, models } = harness();
  controller.onFeatureButtonPress({ getSource() { return { data() { return "TENANT_SEARCH"; } }; } });
  assert.equal(models.view.data.activeFeature, "TENANT_SEARCH");
  controller._requestFeatureJson = async () => { assert.fail("Invalid criteria must not reach the API"); };
  controller._requestTenantSearch = async () => { assert.fail("Invalid criteria must not reach the API"); };
  for (const criteria of [
    { environment: "", keyword: "credential", scope: "TENANT" },
    { environment: "DEV", keyword: " ", scope: "TENANT" },
    { environment: "DEV", keyword: " , , ", scope: "TENANT" },
    { environment: "DEV", keyword: "credential", scope: "PACKAGE", packageId: "" }
  ]) {
    Object.assign(models.tenantSearch.data, criteria);
    await controller.onTenantSearch();
    assert.equal(models.tenantSearch.data.statusState, "Warning");
    assert.equal(models.tenantSearch.data.busy, false);
  }
});

test("tenant search submits one environment and package, highlights escaped matches, and filters results locally", async () => {
  const { controller, models } = harness();
  const model = models.tenantSearch;
  Object.assign(model.data, {
    environment: "DEV", scope: "PACKAGE", packageId: "P", keyword: "<tag>, code", searchIn: "BOTH", matchIn: "BOTH"
  });
  let requests = 0;
  controller._requestTenantSearch = async (body, _signal, onProgress) => {
    ++requests;
    assert.equal(body.environment, "DEV");
    assert.equal(body.packageId, "P");
    assert.equal(body.keyword, "<tag>, code");
    onProgress({ phase: "artifacts", artifactsTotal: 2, artifactsProcessed: 1 });
    assert.equal(model.data.busy, true);
    assert.equal(model.data.progress.artifactsProcessed, 1);
    return {
      complete: true, errors: [],
      summary: { totalMatches: 2, parameterMatches: 1, valueMappingMatches: 1, iflowsScanned: 1, valueMappingsScanned: 1, packagesInScope: 1 },
      results: [
        { kind: "PARAMETER", environment: "DEV", packageId: "P", packageName: "Orders", artifactId: "A", key: "<tag>", value: "<script>&", matchedIn: "KEY" },
        { kind: "VALUE_MAPPING", environment: "DEV", packageId: "P", packageName: "Orders", artifactId: "VM", key: "code", value: "<tag>", schema: "SAP/ID -> EXT/ID", matchedIn: "VALUE" }
      ]
    };
  };
  await controller.onTenantSearch();
  assert.equal(model.data.parameters.length, 1);
  assert.equal(model.data.mappings.length, 1);
  assert.equal(model.data.mappings[0].keyHtml, "<strong>code</strong>");
  assert.equal(model.data.parameters[0].keyHtml, "<strong>&lt;tag&gt;</strong>");
  assert.equal(model.data.parameters[0].valueHtml, "&lt;script&gt;&amp;");
  assert.equal(model.data.statusState, "Success");
  assert.equal(model.data.busy, false);
  controller.onTenantSearchResultFilter({ getParameter(name) { return name === "newValue" ? "SAP/ID" : undefined; } });
  assert.equal(model.data.parameters.length, 0);
  assert.equal(model.data.mappings.length, 1);
  assert.equal(requests, 1);
});

test("multiple keyword highlights escape markup, literal regex characters, and overlapping terms", () => {
  const { controller } = harness();
  assert.equal(controller._highlightTenantSearchMatch(
    "<tag> Needle needle_key a[b] .* &", "needle, NEEDLE_KEY, <tag>, a[b], .*, NEEDLE, ,"
  ), "<strong>&lt;tag&gt;</strong> <strong>Needle</strong> <strong>needle_key</strong> <strong>a[b]</strong> <strong>.*</strong> &amp;");
  assert.equal(controller._highlightTenantSearchMatch("<script>&", " , , "), "&lt;script&gt;&amp;");
});

test("tenant search clearly marks partial scans and reports request failures without stale matches", async () => {
  const { controller, models } = harness();
  const model = models.tenantSearch;
  Object.assign(model.data, { environment: "DEV", keyword: "missing" });
  controller._requestTenantSearch = async (body) => {
    assert.equal(body.packageId, undefined);
    return {
      complete: false,
      errors: [{ code: "REMOTE_FAILURE", stage: "iFlow parameters" }],
      results: [],
      summary: { totalMatches: 0, parameterMatches: 0, valueMappingMatches: 0, iflowsScanned: 0, valueMappingsScanned: 0, packagesInScope: 2, errorCount: 1 }
    };
  };
  await controller.onTenantSearch();
  assert.equal(model.data.statusState, "Warning");
  assert.match(model.data.statusText, /Incomplete search.*Results may be missing/);
  assert.equal(model.data.errors.length, 1);
  controller._requestTenantSearch = async () => { throw new Error("Server unavailable"); };
  await controller.onTenantSearch();
  assert.equal(model.data.statusState, "Error");
  assert.equal(model.data.searched, false);
  assert.equal(model.data.errors.length, 0);
});

test("tenant search environment and criterion changes discard pending catalogs and results", async () => {
  const { controller, models } = harness();
  const model = models.tenantSearch;
  const pending = [];
  controller._requestFeatureJson = (url) => new Promise((resolve) => pending.push({ url, resolve }));
  model.data.environment = "DEV";
  const dev = controller.onTenantSearchEnvironmentChange();
  model.data.environment = "QAS";
  const qas = controller.onTenantSearchEnvironmentChange();
  pending[1].resolve({ packages: [{ packageId: "NEW" }] });
  await qas;
  pending[0].resolve({ packages: [{ packageId: "OLD" }] });
  await dev;
  assert.equal(model.data.packages[0].packageId, "NEW");
  model.data.keyword = "abc";
  let signal;
  let report;
  controller._requestTenantSearch = (_body, incomingSignal, onProgress) => {
    signal = incomingSignal;
    report = onProgress;
    return new Promise((resolve) => pending.push({ resolve }));
  };
  const scan = controller.onTenantSearch();
  controller.onTenantSearchCriteriaChange();
  assert.equal(signal.aborted, true);
  report({ phase: "artifacts", artifactsProcessed: 99 });
  pending[2].resolve({ results: [{ key: "STALE" }] });
  await scan;
  assert.equal(model.data.results.length, 0);
  assert.equal(model.data.busy, false);
  assert.equal(model.data.progress.artifactsProcessed, 0);
});

test("tenant search stream handles split UTF-8 events, keepalives, and truncated or failed streams", async () => {
  let chunks = [];
  let index = 0;
  const { controller } = harness({
    fetch: async (_url, options) => {
      if (options.method === "GET") {
        return new Response("[]", { headers: { "content-type": "application/json" } });
      }
      assert.equal(options.method, "POST");
      return {
        ok: true, headers: { get() { return "application/x-ndjson"; } },
        body: { getReader() { return {
          async read() { return index < chunks.length ? { value: chunks[index++], done: false } : { done: true }; },
          releaseLock() {}
        }; } }
      };
    }
  });
  const encoder = new TextEncoder();
  const encoded = encoder.encode('\n{"type":"progress","progress":{"phase":"packages","packagesListed":1}}\n{"type":"result","result":{"name":"café"}}\n');
  const accent = encoded.indexOf(0xc3);
  chunks = [encoded.slice(0, 7), encoded.slice(7, accent + 1), encoded.slice(accent + 1)];
  const events = [];
  const result = await controller._requestTenantSearch({}, new AbortController().signal, (progress) => events.push(progress));
  assert.equal(result.name, "café");
  assert.equal(events[0].packagesListed, 1);
  chunks = [encoder.encode('{"type":"progress","progress":{}}\n')]; index = 0;
  await assert.rejects(controller._requestTenantSearch({}, new AbortController().signal, () => {}), /before a complete result/);
  chunks = [encoder.encode('{"type":"error","message":"Scan failed"}\n')]; index = 0;
  await assert.rejects(controller._requestTenantSearch({}, new AbortController().signal, () => {}), /Scan failed/);
});

test("view is well-formed XML and wires single-package radios and iFlow checkboxes", () => {
  const source = fs.readFileSync(path.join(webapp, "view", "App.view.xml"), "utf8");
  new SaxesParser({ xmlns: true }).write(source).close();
  assert.match(source, /RadioButton groupName="configurationExportPackage"/);
  assert.match(source, /CheckBox selected="\{configExport>selected\}"/);
  assert.match(source, /press="\.onExportConfiguration"/);
  assert.match(source, /enabled="\{= !!\$\{configExport>\/output\} \}" press="\.onExportCopyOutput"/);
  assert.match(source, /<Tree id="exportTree"/);
  assert.match(source, /value="\{configExport>\/output\}"/);
  for (const format of ["XML", "JSON"]) {
    assert.ok(source.includes(`<SegmentedButtonItem key="${format}_VALIDATE"`));
  }
  assert.ok(!source.includes('key="YAML_VALIDATE"'));
  assert.match(source, /press="\.onPayloadRun"\s*\/>\s*<Button\s+text="Format YAML"/);
  const toolKeys = Array.from(source.matchAll(/<SegmentedButtonItem key="([^"]+)"/g), (match) => match[1]);
  for (const format of ["JSON", "XML"]) {
    assert.equal(toolKeys.indexOf(format + "_VALIDATE"), toolKeys.indexOf(format + "_FORMAT") + 1);
  }
});
