const test = require("node:test");
const assert = require("node:assert/strict");

const {
  selectValueMappingArtifact
} = require("../srv/lib/value-mapping-artifact-utils");

test("selects the requested artifact version instead of the first match", function () {
  const artifact = selectValueMappingArtifact([
    { Id: "VM1", Version: "1.0" },
    { Id: "VM1", Version: "2.0" }
  ], "VM1", "2.0");

  assert.equal(artifact.Version, "2.0");
});

test("rejects stale and ambiguous artifact versions", function () {
  const artifacts = [
    { Id: "VM1", Version: "1.0" },
    { Id: "VM1", Version: "2.0" }
  ];

  assert.throws(
    function () {
      selectValueMappingArtifact(artifacts, "VM1", "3.0");
    },
    { code: "STALE_VALUE_MAPPING_VERSION" }
  );
  assert.throws(
    function () {
      selectValueMappingArtifact(artifacts, "VM1");
    },
    { code: "AMBIGUOUS_VALUE_MAPPING_VERSION" }
  );
});