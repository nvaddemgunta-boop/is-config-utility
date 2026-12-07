const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function loadController() {
  const controllerPath = path.join(
    __dirname,
    "../app/iflow-compare-ui/webapp/controller/App.controller.js"
  );
  const source = fs.readFileSync(controllerPath, "utf8");
  const dependencies = new Map([
    ["sap/ui/core/mvc/Controller", {
      extend: function (_name, definition) {
        function FakeController() {}
        FakeController.prototype = definition;
        return FakeController;
      }
    }],
    ["sap/ui/model/json/JSONModel", function () {}],
    ["sap/m/MessageToast", { show: function () {} }],
    ["sap/m/MessageBox", { warning: function () {}, error: function () {} }],
    ["sap/m/Dialog", function () {}],
    ["sap/m/Table", function () {}],
    ["sap/m/Column", function () {}],
    ["sap/m/ColumnListItem", function () {}],
    ["sap/m/Text", function () {}],
    ["sap/m/Button", function () {}],
    ["sap/m/ObjectStatus", function () {}]
  ]);
  let ControllerClass;
  const context = {
    console,
    sap: {
      ui: {
        define: function (deps, factory) {
          ControllerClass = factory(...deps.map((dependency) => dependencies.get(dependency)));
        }
      }
    }
  };

  vm.runInNewContext(source, context, { filename: controllerPath });
  return ControllerClass;
}

const ControllerClass = loadController();
const controller = new ControllerClass();
const model = {
  data: {
    packageSearch: "",
    packages: [],
    sourceArtifacts: [],
    targetArtifacts: [],
    sourceVisibleArtifacts: [],
    targetVisibleArtifacts: [],
    sourceArtifactSearch: "",
    targetArtifactSearch: "",
    selectedPackageCount: 0,
    allPackagesSelected: false
  },
  sizeLimit: 100,
  getProperty: function (property) {
    return this.data[property.slice(1)];
  },
  setProperty: function (property, value) {
    this.data[property.slice(1)] = value;
  },
  setSizeLimit: function (sizeLimit) {
    this.sizeLimit = sizeLimit;
  }
};

controller.getView = function () {
  return {
    getModel: function () {
      return model;
    }
  };
};
controller._deploymentSourcePackages = Array.from({ length: 303 }, function (_, index) {
  return {
    packageId: `PKG_${index}`,
    packageName: `Package ${index}`,
    selected: index < 3
  };
});
controller._deploymentTargetPackages = Array.from({ length: 117 }, function (_, index) {
  return { packageId: `TARGET_${index}`, packageName: `Target ${index}` };
});

controller._applyDeploymentPackageFilter();

assert.equal(model.data.packages.length, 303);
assert.equal(model.data.selectedPackageCount, 3);
assert.equal(model.sizeLimit, 303);

model.data.packageSearch = "Package 30";
controller._applyDeploymentPackageFilter();
assert.ok(model.data.packages.length > 0);
assert.ok(model.data.packages.length < 303);
assert.equal(model.data.selectedPackageCount, 3);

model.data.sourceArtifacts = [
  { artifactId: "FLOW_A", artifactName: "Orders Flow", artifactType: "Integration Flow", runtimeStatus: "STARTED", artifactKey: "[\"Integration Flow\",\"FLOW_A\"]" },
  { artifactId: "MM_B", artifactName: "Invoice Mapping", artifactType: "Message Mapping", runtimeStatus: "STARTED", artifactKey: "[\"Message Mapping\",\"MM_B\"]" }
];
controller._filterDeploymentRuntimeArtifacts("source", "invoice");
assert.equal(model.data.sourceVisibleArtifacts.length, 1);
assert.equal(model.data.sourceVisibleArtifacts[0].artifactId, "MM_B");

controller.onDeploymentRuntimeArtifactSelect({
  getSource: function () {
    return {
      data: function () { return "source"; },
      getBindingContext: function () {
        return { getObject: function () { return model.data.sourceArtifacts[0]; } };
      }
    };
  }
});
assert.equal(model.data.selectedSourceArtifactKey, "[\"Integration Flow\",\"FLOW_A\"]");

model.data.targetArtifacts = [
  { artifactId: "TARGET_FLOW", artifactType: "Integration Flow" },
  { artifactId: "TARGET_VM", artifactType: "Value Mapping" }
];
model.data.sourceArtifactSearch = "orders";
model.data.targetArtifactSearch = "";
controller._refreshDeploymentArtifactTypes();
assert.equal(model.data.artifactTypes.length, 4);
assert.equal(model.data.artifactTypes[0].icon, "sap-icon://grid");
assert.equal(controller._getDeploymentArtifactTypeIcon("Integration Flow"), "sap-icon://process");
assert.equal(controller._getDeploymentArtifactTypeIcon("VALUE_MAPPING"), "sap-icon://table-view");
assert.equal(controller._getDeploymentArtifactTypeIcon("Custom Type"), "sap-icon://document");

let filterPressed = false;
controller.onDeploymentArtifactTypeChange({
  getSource: function () {
    return {
      getBindingContext: function () {
        return { getObject: function () { return { key: "Integration Flow" }; } };
      },
      setPressed: function (pressed) { filterPressed = pressed; }
    };
  }
});
assert.equal(filterPressed, true);
assert.equal(model.data.sourceVisibleArtifacts.length, 1);
assert.equal(model.data.targetVisibleArtifacts.length, 1);
assert.equal(model.data.targetVisibleArtifacts[0].artifactId, "TARGET_FLOW");
assert.equal(model.data.selectedSourceArtifactKey, "[\"Integration Flow\",\"FLOW_A\"]");

model.data.sourceArtifactSearch = "invoice";
controller._applyDeploymentArtifactFilters();
assert.equal(model.data.sourceVisibleArtifacts.length, 0);
assert.equal(model.data.targetVisibleArtifacts.length, 1);

model.data.selectedArtifactType = "__ALL_TYPES__";
controller._applyDeploymentArtifactFilters();
assert.equal(model.data.sourceVisibleArtifacts[0].artifactId, "MM_B");
assert.equal(model.data.targetVisibleArtifacts.length, 2);

function artifactSelectionEvent(side, artifact) {
  return {
    getSource: function () {
      return {
        data: function () { return side; },
        getBindingContext: function () {
          return { getObject: function () { return artifact; } };
        }
      };
    }
  };
}

const matchingTarget = Object.assign({}, model.data.sourceArtifacts[0]);
const manualTarget = {
  artifactId: "OTHER_FLOW",
  artifactType: "Integration Flow",
  artifactKey: "other-flow"
};
model.data.targetArtifacts = [matchingTarget, manualTarget];
controller.onDeploymentRuntimeArtifactSelect(artifactSelectionEvent("source", model.data.sourceArtifacts[0]));
assert.equal(model.data.selectedTargetArtifactKey, matchingTarget.artifactKey);

controller.onDeploymentRuntimeArtifactSelect(artifactSelectionEvent("target", manualTarget));
controller._syncDeploymentTargetArtifact(false);
assert.equal(model.data.selectedTargetArtifactKey, "other-flow");

controller.onDeploymentRuntimeArtifactSelect(artifactSelectionEvent("source", model.data.sourceArtifacts[1]));
assert.equal(model.data.selectedTargetArtifactKey, "");

model.data.selectedSourceArtifactKey = model.data.sourceArtifacts[0].artifactKey;
controller._syncDeploymentTargetArtifact(false);
assert.equal(model.data.selectedTargetArtifactKey, matchingTarget.artifactKey);

model.data.targetArtifacts = [Object.assign({}, matchingTarget, { artifactType: "Value Mapping" })];
controller._syncDeploymentTargetArtifact(true);
assert.equal(model.data.selectedTargetArtifactKey, "");

console.log("deployment-runtime-ui.test.js passed");
