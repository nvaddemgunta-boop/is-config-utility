const test = require("node:test");
const assert = require("node:assert/strict");
const { validatePayload, formatYaml } = require("../srv/lib/payload-validation-service");
const { parseAllDocuments } = require("yaml");

test("validates YAML documents, anchors, block strings, scalars and multiple documents", () => {
  for (const input of [
    "defaults: &defaults\n  retries: 3\nflow:\n  <<: *defaults\n  url: https://example.com\n",
    "text: |\n  hello\n  world\n", "---\na: 1\n---\n- two\n- three\n", "false"
  ]) {
    assert.equal(validatePayload({ format: "YAML", input }).valid, true);
  }
});

test("rejects malformed YAML, duplicate keys and unsupported executable tags with locations", () => {
  for (const input of ["a: [one, two", "a: 1\na: 2", "a:\n  b: 1\n c: 2", "a: *missing", "!!js/function function() {}"]) {
    const result = validatePayload({ format: "YAML", input });
    assert.equal(result.valid, false, input);
    assert.ok(result.line > 0);
    assert.ok(result.column > 0);
  }
});

test("XML validates namespaces and rejects malformed attributes, entities and document structure", () => {
  assert.equal(validatePayload({ format: "XML", input: '<?xml version="1.0"?><a xmlns:p="urn:test"><p:b id="1">&amp;<![CDATA[x]]></p:b></a>' }).valid, true);
  for (const input of [
    "<a><b></a>", '<a x="1" x="2"/>', "<a x=bad/>", "<a>&undefined;</a>",
    "<a/><b/>", "<p:a/>", "<a>\u0001</a>", "<a"
  ]) {
    const result = validatePayload({ format: "XML", input });
    assert.equal(result.valid, false, input);
    assert.ok(result.line > 0);
  }
});

test("JSON accepts scalars and nested values but rejects trailing commas and incomplete input", () => {
  for (const input of ['{"a":[1,false,null]}', "false", '"hello"', "0"]) {
    assert.equal(validatePayload({ format: "JSON", input }).valid, true);
  }
  for (const input of ['{"a":}', "[1,]", "undefined"]) {
    assert.equal(validatePayload({ format: "JSON", input }).valid, false);
  }
});

test("rejects missing input and unsupported formats explicitly", () => {
  for (const request of [{}, { format: "CSV", input: "a" }, { format: "YAML", input: "  " }, { format: "XML", input: 1 }]) {
    assert.throws(() => validatePayload(request), (error) => error.statusCode === 400);
  }
});

test("YAML formatting normalizes indentation while preserving comments, anchors and numeric precision", () => {
  const input = '# Settings\nroot:\n    defaults: &base {retries: 3}\n    copy: *base\n    id: 900719925474099312345\n    text: "  unchanged  " # Keep this\n';
  const result = formatYaml({ input });
  assert.equal(result.valid, true);
  assert.match(result.output, /\n  defaults: &base/);
  assert.match(result.output, /# Settings/);
  assert.match(result.output, /# Keep this/);
  assert.match(result.output, /\*base/);
  assert.match(result.output, /900719925474099312345/);
  const options = { intAsBigInt: true };
  assert.deepEqual(parseAllDocuments(result.output, options).map((doc) => doc.toJS()),
    parseAllDocuments(input, options).map((doc) => doc.toJS()));
});

test("YAML formatting preserves multiple documents, scalars and comment-only input", () => {
  const input = '---\na:\n    b: [one,two]\n---\nfalse\n---\nnull\n';
  const result = formatYaml({ input });
  assert.equal(result.valid, true);
  assert.deepEqual(parseAllDocuments(result.output).map((doc) => doc.toJS()), [{ a: { b: ["one", "two"] } }, false, null]);
  assert.match(result.output, /\n  b:/);
  assert.match(formatYaml({ input: "# A comment\n" }).output, /# A comment/);
});

test("YAML formatting reports malformed and empty input without producing misleading output", () => {
  for (const input of ["a: [one", "a: 1\na: 2"]) {
    const result = formatYaml({ input });
    assert.equal(result.valid, false);
    assert.equal(result.output, "");
    assert.ok(result.line > 0);
  }
  assert.throws(() => formatYaml({ input: "" }), (error) => error.statusCode === 400);
});
