const test = require("node:test");
const assert = require("node:assert/strict");

const { compareMappingEntries } = require("../srv/lib/value-mapping-entry-compare");

test("preserves empty and whitespace source values and mapping values", function () {
  const rows = compareMappingEntries(
    [
      { SrcValue: "", TgtValue: "" },
      { SrcValue: " padded ", TgtValue: "  target  " }
    ],
    [
      { SrcValue: "", TgtValue: "" },
      { SrcValue: " padded ", TgtValue: "  target  " }
    ]
  );

  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(function (row) { return row.changeType; }), ["SAME", "SAME"]);
  assert.equal(rows.find(function (row) { return row.sourceValue === ""; }).sourceEnvironmentValue, "");
  assert.equal(rows.find(function (row) { return row.sourceValue === " padded "; }).sourceEnvironmentValue, "  target  ");
});

test("compares one-sided entry sets and identifies missing sides explicitly", function () {
  const rows = compareMappingEntries(
    [{ SrcValue: "source-only", TgtValue: "mapped" }],
    [{ SrcValue: "target-only", TgtValue: "other" }]
  );

  assert.equal(rows.length, 2);
  assert.equal(rows.find(function (row) { return row.sourceValue === "source-only"; }).changeType, "REMOVED_FROM_TARGET");
  assert.equal(rows.find(function (row) { return row.sourceValue === "source-only"; }).targetPresent, false);
  assert.equal(rows.find(function (row) { return row.sourceValue === "target-only"; }).changeType, "ADDED_IN_TARGET");
  assert.equal(rows.find(function (row) { return row.sourceValue === "target-only"; }).sourcePresent, false);
});

test("fails clearly for unknown entry fields and duplicate identities", function () {
  assert.throws(
    function () {
      compareMappingEntries([{ from: "x", to: "y" }], []);
    },
    { code: "UNRECOGNIZED_MAPPING_ENTRY_SHAPE" }
  );

  assert.throws(
    function () {
      compareMappingEntries([
        { SrcValue: "duplicate", TgtValue: "one" },
        { SrcValue: "duplicate", TgtValue: "two" }
      ], []);
    },
    { code: "DUPLICATE_MAPPING_SOURCE_VALUE" }
  );
});