const test = require("node:test");
const assert = require("node:assert/strict");

const {
  extractODataResults,
  inspectODataCollection
} = require("../srv/lib/odata-response-utils");

test("reports ValMaps envelope counts and field names without values", function () {
  const response = {
    d: {
      results: [
        { SrcValue: "confidential-source", TgtValue: "confidential-target" },
        { SrcValue: "another-source", TgtValue: "another-target" }
      ]
    }
  };

  const diagnostics = inspectODataCollection(response);

  assert.equal(extractODataResults(response).length, 2);
  assert.equal(diagnostics.extractedEntryCount, 2);
  assert.equal(diagnostics.rawCollectionCount, 2);
  assert.equal(diagnostics.normalizedEntryCount, 2);
  assert.equal(diagnostics.unresolvedEntryCount, 0);
  assert.deepEqual(diagnostics.envelopePropertyNames, ["d"]);
  assert.deepEqual(diagnostics.extractedPropertyNames, ["SrcValue", "TgtValue"]);
  assert.deepEqual(diagnostics.collections, [
    {
      path: "d.results",
      count: 2,
      itemPropertyNames: ["SrcValue", "TgtValue"]
    }
  ]);
  assert.equal(JSON.stringify(diagnostics).includes("confidential"), false);
});

test("rejects unknown OData collection envelopes instead of returning no entries", function () {
  const response = {
    payload: {
      records: [{ SrcValue: "private", TgtValue: "private" }]
    }
  };

  assert.throws(
    function () {
      extractODataResults(response, { strict: true });
    },
    { code: "UNRECOGNIZED_ODATA_COLLECTION" }
  );

  const diagnostics = inspectODataCollection(response);
  assert.equal(diagnostics.extractionRecognized, false);
  assert.equal(diagnostics.rawCollectionCount, 1);
  assert.equal(diagnostics.extractedEntryCount, 0);
  assert.deepEqual(diagnostics.collections[0].itemPropertyNames, ["SrcValue", "TgtValue"]);
  assert.equal(JSON.stringify(diagnostics).includes("private"), false);
});

test("rejects a non-collection OData d envelope in strict mode", function () {
  assert.throws(
    function () {
      extractODataResults({ d: { message: "not a collection" } }, { strict: true });
    },
    { code: "UNRECOGNIZED_ODATA_COLLECTION" }
  );
});