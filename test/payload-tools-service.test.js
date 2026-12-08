const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

function loadService(globals = {}) {
  const servicePath = path.join(
    __dirname, "..", "app", "iflow-compare-ui", "webapp", "util", "PayloadToolsService.js"
  );
  const source = fs.readFileSync(servicePath, "utf8");
  let service;
  const sap = {
    ui: {
      define: function (_dependencies, factory) {
        service = factory();
      }
    }
  };
  vm.runInNewContext(source, { sap, console, ...globals });
  return service;
}

const service = loadService();

test("epoch conversion supports explicit units, zero, negative times, and millisecond precision", function () {
  for (const [seconds, milliseconds, iso] of [
    ["0", "0", "1970-01-01T00:00:00.000Z"],
    ["1704067200", "1704067200000", "2024-01-01T00:00:00.000Z"],
    ["-0.001", "-1", "1969-12-31T23:59:59.999Z"],
    ["1704067200.123", "1704067200123", "2024-01-01T00:00:00.123Z"],
    ["8640000000000", "8640000000000000", "+275760-09-13T00:00:00.000Z"],
    ["-8640000000000", "-8640000000000000", "-271821-04-20T00:00:00.000Z"]
  ]) {
    assert.equal(service.epochToDate(seconds, "SECONDS"), iso);
    assert.equal(service.epochToDate(milliseconds, "MILLISECONDS"), iso);
    assert.equal(service.dateToEpoch(iso, "SECONDS"), seconds);
    assert.equal(service.dateToEpoch(iso, "MILLISECONDS"), milliseconds);
  }
  assert.equal(service.epochToDate("  +1.25  ", "SECONDS"), "1970-01-01T00:00:01.250Z");
  assert.equal(service.epochToDate("1704067200", "MILLISECONDS"), "1970-01-20T17:21:07.200Z");
});

test("epoch output uses regional winter/summer offsets and preserves milliseconds", function () {
  for (const [zone, winter, summer] of [
    ["America/Los_Angeles", "2023-12-31T16:00:00.000-08:00", "2024-06-30T17:00:00.123-07:00"],
    ["America/Denver", "2023-12-31T17:00:00.000-07:00", "2024-06-30T18:00:00.123-06:00"],
    ["America/Chicago", "2023-12-31T18:00:00.000-06:00", "2024-06-30T19:00:00.123-05:00"],
    ["America/New_York", "2023-12-31T19:00:00.000-05:00", "2024-06-30T20:00:00.123-04:00"],
    ["Asia/Kolkata", "2024-01-01T05:30:00.000+05:30", "2024-07-01T05:30:00.123+05:30"]
  ]) {
    assert.equal(service.epochToDate("1704067200", "SECONDS", zone), winter);
    const result = service.epochToDate(String(Date.parse("2024-07-01T00:00:00.123Z")), "MILLISECONDS", zone);
    assert.equal(result, summer);
    assert.equal(service.dateToEpoch(result, "MILLISECONDS"), String(Date.parse("2024-07-01T00:00:00.123Z")));
  }
});

test("epoch output changes offsets at DST boundaries and distinguishes repeated local times", function () {
  for (const [utc, expected] of [
    ["2024-03-10T09:59:59.999Z", "2024-03-10T01:59:59.999-08:00"],
    ["2024-03-10T10:00:00.000Z", "2024-03-10T03:00:00.000-07:00"],
    ["2024-11-03T08:30:00.000Z", "2024-11-03T01:30:00.000-07:00"],
    ["2024-11-03T09:30:00.000Z", "2024-11-03T01:30:00.000-08:00"]
  ]) {
    assert.equal(service.epochToDate(String(Date.parse(utc)), "MILLISECONDS", "America/Los_Angeles"), expected);
  }
});

test("epoch output resolves browser-local time and accepts custom IANA zones without silent fallback", function () {
  const localService = loadService({
    Intl: { DateTimeFormat: function (locale, options) {
      return new Intl.DateTimeFormat(locale, options || { timeZone: "Asia/Tokyo" });
    } }
  });
  assert.equal(localService.epochToDate("1704067200", "SECONDS", "LOCAL"), "2024-01-01T09:00:00.000+09:00");
  assert.equal(service.epochToDate("1704067200", "SECONDS", " Pacific/Auckland "), "2024-01-01T13:00:00.000+13:00");
  assert.equal(service.epochToDate("-1", "MILLISECONDS", "America/Los_Angeles"), "1969-12-31T15:59:59.999-08:00");
  for (const zone of ["", " ", "Invalid/Zone"]) {
    assert.throws(() => service.epochToDate("1704067200", "SECONDS", zone), /timezone/i);
  }
});

test("date-to-epoch normalizes timezone offsets and validates leap days without rollover", function () {
  assert.equal(service.dateToEpoch("2024-01-01T05:30:00+05:30", "SECONDS"), "1704067200");
  assert.equal(service.dateToEpoch("2023-12-31T18:00:00-06:00", "MILLISECONDS"), "1704067200000");
  assert.equal(service.dateToEpoch("2024-02-29T00:00:00Z", "SECONDS"), "1709164800");
  for (const input of [
    "2023-02-29T00:00:00Z", "2024-04-31T00:00:00Z", "2024-13-01T00:00:00Z",
    "2024-01-00T00:00:00Z", "2024-01-01T24:00:00Z", "2024-01-01T00:60:00Z",
    "2024-01-01T00:00:60Z", "2024-01-01T00:00:00+24:00", "2024-01-01T00:00:00+00:60",
    "2024-01-01T00:00:00", "01/02/2024", "2024-01-01", "2024-01-01T00:00:00.1234Z"
  ]) {
    assert.throws(() => service.dateToEpoch(input, "SECONDS"), /Enter/);
  }
});

test("epoch conversion rejects malformed numbers, unsupported units, and out-of-range values", function () {
  for (const input of ["", " ", "1e3", "123junk", "Infinity", "0x10", "1.1234", "1,000"]) {
    assert.throws(() => service.epochToDate(input, "SECONDS"), /epoch number/);
  }
  assert.throws(() => service.epochToDate("1.5", "MILLISECONDS"), /whole milliseconds/);
  for (const input of ["8640000000000001", "-8640000000000001", "999999999999999999999"]) {
    assert.throws(() => service.epochToDate(input, "MILLISECONDS"), /supported date range/);
  }
  assert.throws(() => service.epochToDate("1", "MINUTES"), /seconds or milliseconds/);
  assert.throws(() => service.dateToEpoch("2024-01-01T00:00:00Z", "MINUTES"), /seconds or milliseconds/);
});

test("csvToXml converts rows including quoted values with delimiters", function () {
  const csv = [
    "OrderId,Customer Name,City",
    '1001,"Smith, John",Dallas',
    '1002,"O""Brien, Pat",Denver'
  ].join("\n");

  const xml = service.csvToXml(csv, { rootName: "Orders", recordName: "Order" });

  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.equal((xml.match(/<Order>/g) || []).length, 2);
  assert.match(xml, /<OrderId>1001<\/OrderId>/);
  assert.match(xml, /<Customer_Name>Smith, John<\/Customer_Name>/);
  assert.match(xml, /<Customer_Name>O"Brien, Pat<\/Customer_Name>/);
});

test("csvToXml supports files without a header row", function () {
  const xml = service.csvToXml("a,b\nc,d", { firstRowHeaders: false });

  assert.equal((xml.match(/<Record>/g) || []).length, 2);
  assert.match(xml, /<Field1>a<\/Field1>/);
  assert.match(xml, /<Field2>d<\/Field2>/);
});

test("xmlToCsv flattens nested elements, attributes and repeated siblings", function () {
  const xml = [
    "<Orders>",
    '  <Order id="1">',
    "    <Customer><Name>John</Name></Customer>",
    "    <Item>Coffee</Item>",
    "    <Item>Tea</Item>",
    "  </Order>",
    '  <Order id="2">',
    "    <Customer><Name>Pat</Name></Customer>",
    "    <Item>Water</Item>",
    "  </Order>",
    "</Orders>"
  ].join("\n");

  const csv = service.xmlToCsv(xml);
  const lines = csv.split("\n");

  assert.equal(lines.length, 3);
  assert.equal(lines[0], "@id,Customer/Name,Item,Item[2]");
  assert.equal(lines[1], "1,John,Coffee,Tea");
  assert.equal(lines[2], "2,Pat,Water,");
});

test("jsonToXml renders nested objects and repeats array entries", function () {
  const json = JSON.stringify({
    order: {
      id: 7,
      lines: [{ sku: "A" }, { sku: "B" }],
      note: null
    }
  });

  const xml = service.jsonToXml(json, { rootName: "payload" });

  assert.match(xml, /<payload>/);
  assert.equal((xml.match(/<lines>/g) || []).length, 2);
  assert.match(xml, /<sku>A<\/sku>/);
  assert.match(xml, /<note\/>/);
});

test("jsonToXml wraps top-level arrays using the record element name", function () {
  const xml = service.jsonToXml('[{"a":1},{"a":2}]', {
    rootName: "Records",
    recordName: "Record"
  });

  assert.equal((xml.match(/<Record>/g) || []).length, 2);
  assert.match(xml, /<a>2<\/a>/);
});

test("xmlToJson maps attributes, repeated elements and text content", function () {
  const xml = [
    '<Order id="9">',
    "  <Item>Coffee</Item>",
    "  <Item>Tea</Item>",
    "  <Note>hello &amp; bye</Note>",
    "</Order>"
  ].join("\n");

  const parsed = JSON.parse(service.xmlToJson(xml));

  assert.equal(parsed.Order["@id"], "9");
  assert.deepEqual(parsed.Order.Item, ["Coffee", "Tea"]);
  assert.equal(parsed.Order.Note, "hello & bye");
});

test("formatJson and minifyJson re-serialize valid JSON", function () {
  const raw = '{"b":1,  "a": [1,2,\n3]}';

  assert.equal(service.formatJson(raw, 2), '{\n  "b": 1,\n  "a": [\n    1,\n    2,\n    3\n  ]\n}');
  assert.equal(service.minifyJson(raw), '{"b":1,"a":[1,2,3]}');
});

test("formatJson reports line and column for invalid input", function () {
  assert.throws(function () {
    service.formatJson('{"a": }');
  }, /Invalid JSON/);
});

test("formatXml pretty-prints and minifyXml strips whitespace", function () {
  const xml = '<?xml version="1.0"?><a attr="x"><b>1</b><c><d>2</d></c></a>';
  const pretty = service.formatXml(xml, 2);

  assert.equal(pretty.split("\n").length, 7);
  assert.match(pretty, /\n  <b>1<\/b>/);
  assert.match(pretty, /\n    <d>2<\/d>/);

  assert.equal(
    service.minifyXml(pretty),
    '<?xml version="1.0"?><a attr="x"><b>1</b><c><d>2</d></c></a>'
  );
});

test("formatXml rejects mismatched tags with a line reference", function () {
  assert.throws(function () {
    service.formatXml("<a><b></a>");
  }, /Invalid XML at line 1/);
});

test("detectFormat classifies payloads", function () {
  assert.equal(service.detectFormat("  <a/>"), "XML");
  assert.equal(service.detectFormat('{"a":1}'), "JSON");
  assert.equal(service.detectFormat("a,b\n1,2"), "CSV");
  assert.equal(service.detectFormat("   "), "EMPTY");
});

test("generateTestData produces the requested number of JSON records", function () {
  const sample = JSON.stringify([{
    employeeId: 10045,
    firstName: "Jane",
    email: "jane.doe@example.com",
    active: true,
    hireDate: "2023-04-01",
    salary: 55000.5
  }]);

  const records = JSON.parse(service.generateTestData(sample, { count: 5 }));

  assert.equal(records.length, 5);
  records.forEach(function (record) {
    assert.deepEqual(
      Object.keys(record),
      ["employeeId", "firstName", "email", "active", "hireDate", "salary"]
    );
    assert.equal(typeof record.employeeId, "number");
    assert.equal(typeof record.active, "boolean");
    assert.equal(typeof record.salary, "number");
    assert.match(record.email, /@/);
    assert.match(record.hireDate, /^\d{4}-\d{2}-\d{2}$/);
  });
});

test("generateTestData keeps a JSON envelope and regenerates its collection", function () {
  const sample = JSON.stringify({
    header: { source: "SAP" },
    Records: [{ id: 1, city: "Dallas" }]
  });

  const result = JSON.parse(service.generateTestData(sample, { count: 4 }));

  assert.deepEqual(result.header, { source: "SAP" });
  assert.equal(result.Records.length, 4);
  assert.equal(typeof result.Records[0].id, "number");
});

test("generateTestData produces CSV rows with the original header", function () {
  const sample = "id,lastName,amount\n1,Smith,10.50";
  const output = service.generateTestData(sample, { count: 7 });
  const lines = output.split("\n");

  assert.equal(lines[0], "id,lastName,amount");
  assert.equal(lines.length, 8);
});

test("generateTestData repeats the first XML record element", function () {
  const sample = [
    "<Employees>",
    '  <Employee id="1">',
    "    <FirstName>Jane</FirstName>",
    "    <HireDate>2023-04-01</HireDate>",
    "  </Employee>",
    "</Employees>"
  ].join("\n");

  const output = service.generateTestData(sample, { count: 3 });

  assert.equal((output.match(/<Employee /g) || []).length, 3);
  assert.equal((output.match(/<FirstName>/g) || []).length, 3);
  assert.match(output, /<Employees>/);
});

test("diffLines reports added, removed and unchanged lines with numbering", function () {
  const result = JSON.parse(JSON.stringify(service.diffLines("a\nb\nc", "a\nx\nc\nd")));

  assert.deepEqual(result.rows.map(function (row) { return row.type; }),
    ["SAME", "REMOVED", "ADDED", "SAME", "ADDED"]);
  assert.deepEqual(result.summary, { added: 2, removed: 1, unchanged: 2 });

  const removed = result.rows[1];
  assert.equal(removed.text, "b");
  assert.equal(removed.leftNumber, "2");
  assert.equal(removed.rightNumber, "");

  const added = result.rows[2];
  assert.equal(added.text, "x");
  assert.equal(added.leftNumber, "");
  assert.equal(added.rightNumber, "2");

  const lastSame = result.rows[3];
  assert.equal(lastSame.leftNumber, "3");
  assert.equal(lastSame.rightNumber, "3");

  assert.match(result.unified, /- b/);
  assert.match(result.unified, /\+ x/);
  assert.match(result.unified, /\+ d/);
});

test("diffLines honours ignore-whitespace and ignore-case options", function () {
  const strict = service.diffLines("Hello   World", "hello world");
  assert.equal(strict.summary.unchanged, 0);

  const relaxed = JSON.parse(JSON.stringify(service.diffLines("Hello   World", "hello world", {
    ignoreWhitespace: true,
    ignoreCase: true
  })));
  assert.deepEqual(relaxed.summary, { added: 0, removed: 0, unchanged: 1 });
  assert.equal(relaxed.rows[0].text, "Hello   World");
});

test("diffLines detects pure additions at the end", function () {
  const result = JSON.parse(JSON.stringify(service.diffLines("a", "a\nb")));

  assert.deepEqual(result.rows.map(function (row) { return row.type; }), ["SAME", "ADDED"]);
  assert.equal(result.rows[1].text, "b");
});

test("character diffs isolate replacements, insertions, and deletions without changing either text", function () {
  for (const [left, right, removed, added] of [
    ["dx1:443", "qx1:443", "d", "q"],
    ["DK1", "QK1", "D", "Q"],
    ["abXcdYef", "abQcdRef", "XY", "QR"],
    ["v1.0", "v1.10", "", "1"],
    ["v1.10", "v1.0", "1", ""],
    ["", "new", "", "new"],
    ["old", "", "old", ""],
    ["same", "same", "", ""],
    ["", "", "", ""],
    ["A\u{1F600}BC", "A\u{1F603}BC", "\u{1F600}", "\u{1F603}"]
  ]) {
    const result = service.diffCharacterSegments(left, right);
    assert.equal(result.left.map((part) => part.text).join(""), left);
    assert.equal(result.right.map((part) => part.text).join(""), right);
    assert.equal(result.left.filter((part) => part.changed).map((part) => part.text).join(""), removed);
    assert.equal(result.right.filter((part) => part.changed).map((part) => part.text).join(""), added);
  }
});

test("character diffs retain long common context and bound work for large differing values", function () {
  const prefix = "https://example.invalid/".repeat(100);
  const suffix = "/endpoint:443".repeat(100);
  for (const [leftMiddle, rightMiddle] of [["D", "Q"], ["D".repeat(1000), "Q".repeat(1000)]]) {
    const left = prefix + leftMiddle + suffix;
    const right = prefix + rightMiddle + suffix;
    const result = service.diffCharacterSegments(left, right);
    assert.equal(result.left.map((part) => part.text).join(""), left);
    assert.equal(result.right.map((part) => part.text).join(""), right);
    assert.equal(result.left.filter((part) => part.changed).map((part) => part.text).join(""), leftMiddle);
    assert.equal(result.right.filter((part) => part.changed).map((part) => part.text).join(""), rightMiddle);
  }
});

test("diffLines pairs changed lines side by side with word-level segments", function () {
  const result = JSON.parse(JSON.stringify(
    service.diffLines("retryCount=3\nlogLevel=INFO", "retryCount=5\nlogLevel=INFO")
  ));

  assert.equal(result.sideBySide.length, 2);

  const changedRow = result.sideBySide[0];
  assert.equal(changedRow.leftType, "REMOVED");
  assert.equal(changedRow.rightType, "ADDED");
  assert.equal(changedRow.leftNumber, "1");
  assert.equal(changedRow.rightNumber, "1");

  const changedLeft = changedRow.leftSegments.filter(function (s) { return s.changed; });
  const changedRight = changedRow.rightSegments.filter(function (s) { return s.changed; });
  assert.deepEqual(changedLeft, [{ text: "retryCount=3", changed: true }]);
  assert.deepEqual(changedRight, [{ text: "retryCount=5", changed: true }]);

  assert.equal(result.sideBySide[1].leftType, "SAME");
  assert.equal(result.sideBySide[1].rightType, "SAME");
});

test("diffLines fills the opposite side with empty cells for unpaired lines", function () {
  const result = JSON.parse(JSON.stringify(service.diffLines("a", "a\nb\nc")));

  assert.equal(result.sideBySide.length, 3);
  assert.equal(result.sideBySide[1].leftType, "EMPTY");
  assert.equal(result.sideBySide[1].leftNumber, "");
  assert.equal(result.sideBySide[1].rightType, "ADDED");
  assert.deepEqual(result.sideBySide[1].rightSegments, [{ text: "b", changed: true }]);
});

test("base64Encode and base64Decode round-trip including unicode", function () {
  assert.equal(service.base64Encode("Hello"), "SGVsbG8=");
  assert.equal(service.base64Decode("SGVsbG8="), "Hello");

  const original = 'Héllo ✓ {"key":"välue"}';
  assert.equal(service.base64Decode(service.base64Encode(original)), original);

  // whitespace inside the encoded text is tolerated
  assert.equal(service.base64Decode("SGVs\nbG8="), "Hello");
});

test("base64Decode rejects invalid input", function () {
  assert.throws(function () {
    service.base64Decode("not base64!!!");
  }, /not a valid Base64/);
  assert.throws(function () {
    service.base64Decode("abcde");
  }, /not a valid Base64/);
});

test("urlEncode and urlDecode round-trip and report malformed input", function () {
  const original = "user=jane smith&redirect=https://app.example.com/cb?x=1";
  const encoded = service.urlEncode(original);

  assert.equal(encoded, "user%3Djane%20smith%26redirect%3Dhttps%3A%2F%2Fapp.example.com%2Fcb%3Fx%3D1");
  assert.equal(service.urlDecode(encoded), original);

  assert.throws(function () {
    service.urlDecode("bad%ZZvalue");
  }, /not a valid URL-encoded string/);
});
