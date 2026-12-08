sap.ui.define([], function () {
  "use strict";

  /*
   * PayloadToolsService
   *
   * Pure, dependency-free payload utilities used by the Payload Tools module:
   * - Format conversion: CSV <-> XML, JSON <-> XML
   * - JSON formatter / minifier
   * - XML formatter / minifier
   * - Test data generation from a sample payload (JSON, XML or CSV)
   *
   * All processing is local. The module intentionally avoids browser-only
   * APIs (DOMParser etc.) so it can also run under Node for unit tests.
   */

  // ---------------------------------------------------------------------
  // Shared helpers
  // ---------------------------------------------------------------------

  var NAMED_ENTITIES = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: "\"",
    apos: "'"
  };

  function decodeEntities(value) {
    return value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, function (match, entity) {
      if (entity.charAt(0) === "#") {
        var hex = entity.charAt(1) === "x" || entity.charAt(1) === "X";
        var code = parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
        return isNaN(code) ? match : String.fromCodePoint(code);
      }
      return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, entity)
        ? NAMED_ENTITIES[entity]
        : match;
    });
  }

  function encodeXmlText(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function encodeXmlAttribute(value) {
    return encodeXmlText(value).replace(/"/g, "&quot;");
  }

  function sanitizeXmlName(name, fallback) {
    var candidate = String(name === undefined || name === null ? "" : name).trim();
    if (!candidate) {
      return fallback || "Field";
    }
    candidate = candidate.replace(/[^A-Za-z0-9_.-]/g, "_");
    if (!/^[A-Za-z_]/.test(candidate)) {
      candidate = "_" + candidate;
    }
    return candidate;
  }

  function positionToLineColumn(text, index) {
    var before = text.slice(0, index);
    var line = before.split("\n").length;
    var column = index - before.lastIndexOf("\n");
    return { line: line, column: column };
  }

  function parseJsonStrict(text) {
    if (typeof text !== "string" || !text.trim()) {
      throw new Error("JSON input is empty.");
    }
    try {
      return JSON.parse(text);
    } catch (error) {
      var match = /position (\d+)/.exec(error.message || "");
      if (match) {
        var location = positionToLineColumn(text, parseInt(match[1], 10));
        throw new Error(
          "Invalid JSON at line " + location.line + ", column " + location.column +
          ": " + error.message
        );
      }
      throw new Error("Invalid JSON: " + error.message);
    }
  }

  // ---------------------------------------------------------------------
  // Minimal XML parser / serializer
  // ---------------------------------------------------------------------

  function createXmlError(text, index, message) {
    var location = positionToLineColumn(text, index);
    return new Error(
      "Invalid XML at line " + location.line + ", column " + location.column + ": " + message
    );
  }

  function findTagEnd(source, start) {
    var i = start + 1;
    var quote = null;
    while (i < source.length) {
      var ch = source.charAt(i);
      if (quote) {
        if (ch === quote) {
          quote = null;
        }
      } else if (ch === "\"" || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        return i;
      }
      i += 1;
    }
    return -1;
  }

  function parseAttributes(tagBody) {
    var attributes = [];
    var pattern = /([^\s=\/]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
    var match = pattern.exec(tagBody);
    while (match) {
      attributes.push({
        name: match[1],
        value: decodeEntities(match[3] !== undefined ? match[3] : match[4])
      });
      match = pattern.exec(tagBody);
    }
    return attributes;
  }

  function parseXml(text) {
    if (typeof text !== "string" || !text.trim()) {
      throw new Error("XML input is empty.");
    }

    var source = text.replace(/^\uFEFF/, "");
    var length = source.length;
    var i = 0;
    var declaration = null;
    var root = null;
    var stack = [];
    var top = null;

    function appendNode(node) {
      if (top) {
        top.children.push(node);
      }
    }

    while (i < length) {
      var lt = source.indexOf("<", i);

      if (lt === -1) {
        if (source.slice(i).trim()) {
          if (!top) {
            throw createXmlError(source, i, "Text found outside of the root element.");
          }
          appendNode({ type: "text", value: decodeEntities(source.slice(i)) });
        }
        break;
      }

      if (lt > i) {
        var chunk = source.slice(i, lt);
        if (chunk.trim() && !top) {
          throw createXmlError(source, i, "Text found outside of the root element.");
        }
        if (top) {
          appendNode({ type: "text", value: decodeEntities(chunk) });
        }
      }

      i = lt;

      if (source.startsWith("<?", i)) {
        var piEnd = source.indexOf("?>", i);
        if (piEnd === -1) {
          throw createXmlError(source, i, "Unterminated processing instruction.");
        }
        if (!root && !top && /^<\?xml(\s|\?)/i.test(source.slice(i, piEnd + 2))) {
          declaration = source.slice(i, piEnd + 2);
        }
        i = piEnd + 2;
        continue;
      }

      if (source.startsWith("<!--", i)) {
        var commentEnd = source.indexOf("-->", i + 4);
        if (commentEnd === -1) {
          throw createXmlError(source, i, "Unterminated comment.");
        }
        if (top) {
          appendNode({ type: "comment", value: source.slice(i + 4, commentEnd) });
        }
        i = commentEnd + 3;
        continue;
      }

      if (source.startsWith("<![CDATA[", i)) {
        var cdataEnd = source.indexOf("]]>", i + 9);
        if (cdataEnd === -1) {
          throw createXmlError(source, i, "Unterminated CDATA section.");
        }
        if (!top) {
          throw createXmlError(source, i, "CDATA section found outside of the root element.");
        }
        appendNode({ type: "cdata", value: source.slice(i + 9, cdataEnd) });
        i = cdataEnd + 3;
        continue;
      }

      if (source.startsWith("<!", i)) {
        // DOCTYPE or similar declaration, possibly with an internal subset.
        var j = i + 2;
        var depth = 1;
        while (j < length && depth > 0) {
          var declChar = source.charAt(j);
          if (declChar === "<") {
            depth += 1;
          } else if (declChar === ">") {
            depth -= 1;
          }
          j += 1;
        }
        if (depth !== 0) {
          throw createXmlError(source, i, "Unterminated declaration.");
        }
        i = j;
        continue;
      }

      if (source.startsWith("</", i)) {
        var closeEnd = source.indexOf(">", i);
        if (closeEnd === -1) {
          throw createXmlError(source, i, "Unterminated closing tag.");
        }
        var closeName = source.slice(i + 2, closeEnd).trim();
        if (!top) {
          throw createXmlError(source, i, "Unexpected closing tag </" + closeName + ">.");
        }
        if (top.name !== closeName) {
          throw createXmlError(
            source, i,
            "Expected </" + top.name + "> but found </" + closeName + ">."
          );
        }
        stack.pop();
        top = stack.length ? stack[stack.length - 1] : null;
        i = closeEnd + 1;
        continue;
      }

      var tagEnd = findTagEnd(source, i);
      if (tagEnd === -1) {
        throw createXmlError(source, i, "Unterminated element tag.");
      }

      var tagBody = source.slice(i + 1, tagEnd);
      var selfClosing = /\/\s*$/.test(tagBody);
      if (selfClosing) {
        tagBody = tagBody.replace(/\/\s*$/, "");
      }

      var nameMatch = /^[^\s\/>]+/.exec(tagBody.trim());
      if (!nameMatch) {
        throw createXmlError(source, i, "Element tag has no name.");
      }

      var element = {
        type: "element",
        name: nameMatch[0],
        attributes: parseAttributes(tagBody.slice(nameMatch[0].length)),
        children: []
      };

      if (!top) {
        if (root) {
          throw createXmlError(source, i, "Multiple root elements are not allowed.");
        }
        root = element;
      } else {
        appendNode(element);
      }

      if (!selfClosing) {
        stack.push(element);
        top = element;
      }

      i = tagEnd + 1;
    }

    if (stack.length) {
      throw new Error("Invalid XML: element <" + stack[stack.length - 1].name + "> was never closed.");
    }
    if (!root) {
      throw new Error("Invalid XML: no root element was found.");
    }

    return { declaration: declaration, root: root };
  }

  function meaningfulChildren(element) {
    return element.children.filter(function (child) {
      return !(child.type === "text" && !child.value.trim());
    });
  }

  function getElementText(element) {
    return element.children
      .filter(function (child) {
        return child.type === "text" || child.type === "cdata";
      })
      .map(function (child) {
        return child.value;
      })
      .join("")
      .trim();
  }

  function serializeAttributes(element) {
    return element.attributes
      .map(function (attribute) {
        return " " + attribute.name + "=\"" + encodeXmlAttribute(attribute.value) + "\"";
      })
      .join("");
  }

  function serializeNodeInline(node) {
    if (node.type === "text") {
      return encodeXmlText(node.value);
    }
    if (node.type === "cdata") {
      return "<![CDATA[" + node.value + "]]>";
    }
    if (node.type === "comment") {
      return "<!--" + node.value + "-->";
    }

    var children = node.children;
    if (!children.length) {
      return "<" + node.name + serializeAttributes(node) + "/>";
    }
    var inner = children.map(serializeNodeInline).join("");
    return "<" + node.name + serializeAttributes(node) + ">" + inner + "</" + node.name + ">";
  }

  function serializeElementPretty(element, depth, indentUnit, lines) {
    var pad = indentUnit.repeat(depth);
    var children = meaningfulChildren(element);
    var openTag = "<" + element.name + serializeAttributes(element) + ">";

    if (!children.length) {
      lines.push(pad + "<" + element.name + serializeAttributes(element) + "/>");
      return;
    }

    var hasElementChild = children.some(function (child) {
      return child.type === "element";
    });
    var hasTextChild = children.some(function (child) {
      return child.type === "text" || child.type === "cdata";
    });

    if (!hasElementChild || hasTextChild) {
      // Text-only or mixed content stays on a single line.
      var inline = children
        .map(function (child) {
          return child.type === "text"
            ? encodeXmlText(child.value.trim())
            : serializeNodeInline(child);
        })
        .join("");
      lines.push(pad + openTag + inline + "</" + element.name + ">");
      return;
    }

    lines.push(pad + openTag);
    children.forEach(function (child) {
      if (child.type === "element") {
        serializeElementPretty(child, depth + 1, indentUnit, lines);
      } else if (child.type === "comment") {
        lines.push(indentUnit.repeat(depth + 1) + "<!--" + child.value + "-->");
      } else {
        lines.push(indentUnit.repeat(depth + 1) + serializeNodeInline(child));
      }
    });
    lines.push(pad + "</" + element.name + ">");
  }

  function serializeXmlPretty(parsed, indentSize) {
    var indentUnit = " ".repeat(indentSize || 2);
    var lines = [];
    lines.push(parsed.declaration || "<?xml version=\"1.0\" encoding=\"UTF-8\"?>");
    serializeElementPretty(parsed.root, 0, indentUnit, lines);
    return lines.join("\n");
  }

  function stripWhitespaceNodes(element) {
    var cleaned = {
      type: "element",
      name: element.name,
      attributes: element.attributes,
      children: meaningfulChildren(element).map(function (child) {
        if (child.type === "element") {
          return stripWhitespaceNodes(child);
        }
        if (child.type === "text") {
          return { type: "text", value: child.value.trim() };
        }
        return child;
      })
    };
    return cleaned;
  }

  // ---------------------------------------------------------------------
  // CSV parsing / writing
  // ---------------------------------------------------------------------

  function parseCsv(text, delimiter) {
    if (typeof text !== "string" || !text.trim()) {
      throw new Error("CSV input is empty.");
    }

    var separator = delimiter || ",";
    var rows = [];
    var currentRow = [];
    var currentValue = "";
    var inQuotes = false;
    var i = 0;

    while (i < text.length) {
      var ch = text.charAt(i);

      if (inQuotes) {
        if (ch === "\"") {
          if (text.charAt(i + 1) === "\"") {
            currentValue += "\"";
            i += 2;
            continue;
          }
          inQuotes = false;
          i += 1;
          continue;
        }
        currentValue += ch;
        i += 1;
        continue;
      }

      if (ch === "\"" && currentValue === "") {
        inQuotes = true;
        i += 1;
        continue;
      }

      if (ch === separator) {
        currentRow.push(currentValue);
        currentValue = "";
        i += 1;
        continue;
      }

      if (ch === "\r") {
        i += 1;
        continue;
      }

      if (ch === "\n") {
        currentRow.push(currentValue);
        rows.push(currentRow);
        currentRow = [];
        currentValue = "";
        i += 1;
        continue;
      }

      currentValue += ch;
      i += 1;
    }

    if (inQuotes) {
      throw new Error("Invalid CSV: unterminated quoted value.");
    }

    if (currentValue !== "" || currentRow.length) {
      currentRow.push(currentValue);
      rows.push(currentRow);
    }

    rows = rows.filter(function (row) {
      return row.length > 1 || (row.length === 1 && row[0].trim() !== "");
    });

    if (!rows.length) {
      throw new Error("CSV input contains no data rows.");
    }

    return rows;
  }

  function toCsvValue(value, delimiter) {
    var stringValue = value === undefined || value === null ? "" : String(value);
    if (
      stringValue.indexOf(delimiter) !== -1 ||
      stringValue.indexOf("\"") !== -1 ||
      stringValue.indexOf("\n") !== -1 ||
      stringValue.indexOf("\r") !== -1
    ) {
      return "\"" + stringValue.replace(/"/g, "\"\"") + "\"";
    }
    return stringValue;
  }

  function writeCsv(rows, delimiter) {
    return rows
      .map(function (row) {
        return row
          .map(function (value) {
            return toCsvValue(value, delimiter);
          })
          .join(delimiter);
      })
      .join("\n");
  }

  // ---------------------------------------------------------------------
  // Conversions
  // ---------------------------------------------------------------------

  function csvToXml(csvText, options) {
    var settings = options || {};
    var delimiter = settings.delimiter || ",";
    var rootName = sanitizeXmlName(settings.rootName, "Records");
    var recordName = sanitizeXmlName(settings.recordName, "Record");
    var firstRowHeaders = settings.firstRowHeaders !== false;
    var indentSize = settings.indent || 2;

    var rows = parseCsv(csvText, delimiter);
    var headers;
    var dataRows;

    if (firstRowHeaders) {
      headers = rows[0].map(function (header, index) {
        return sanitizeXmlName(header, "Field" + (index + 1));
      });
      dataRows = rows.slice(1);
    } else {
      headers = rows[0].map(function (_, index) {
        return "Field" + (index + 1);
      });
      dataRows = rows;
    }

    if (!dataRows.length) {
      throw new Error("CSV input contains a header row but no data rows.");
    }

    var root = {
      type: "element",
      name: rootName,
      attributes: [],
      children: dataRows.map(function (row) {
        return {
          type: "element",
          name: recordName,
          attributes: [],
          children: headers.map(function (header, columnIndex) {
            var cellValue = row[columnIndex] !== undefined ? row[columnIndex] : "";
            return {
              type: "element",
              name: header,
              attributes: [],
              children: cellValue === "" ? [] : [{ type: "text", value: cellValue }]
            };
          })
        };
      })
    };

    return serializeXmlPretty({ declaration: null, root: root }, indentSize);
  }

  function flattenElementToRecord(element, prefix, record, columnOrder) {
    element.attributes.forEach(function (attribute) {
      var key = (prefix ? prefix + "/" : "") + "@" + attribute.name;
      if (columnOrder.indexOf(key) === -1) {
        columnOrder.push(key);
      }
      record[key] = attribute.value;
    });

    var elementChildren = element.children.filter(function (child) {
      return child.type === "element";
    });

    if (!elementChildren.length) {
      var key = prefix || element.name;
      if (columnOrder.indexOf(key) === -1) {
        columnOrder.push(key);
      }
      record[key] = getElementText(element);
      return;
    }

    var totals = {};
    elementChildren.forEach(function (child) {
      totals[child.name] = (totals[child.name] || 0) + 1;
    });

    var seen = {};
    elementChildren.forEach(function (child) {
      seen[child.name] = (seen[child.name] || 0) + 1;
      var childKey = (prefix ? prefix + "/" : "") + child.name;
      if (totals[child.name] > 1 && seen[child.name] > 1) {
        childKey += "[" + seen[child.name] + "]";
      }
      flattenElementToRecord(child, childKey, record, columnOrder);
    });
  }

  function xmlToCsv(xmlText, options) {
    var settings = options || {};
    var delimiter = settings.delimiter || ",";
    var parsed = parseXml(xmlText);

    var recordElements = parsed.root.children.filter(function (child) {
      return child.type === "element";
    });
    if (!recordElements.length) {
      recordElements = [parsed.root];
    }

    var columnOrder = [];
    var records = recordElements.map(function (recordElement) {
      var record = {};
      flattenElementToRecord(recordElement, "", record, columnOrder);
      return record;
    });

    if (!columnOrder.length) {
      throw new Error("No element values were found to convert to CSV columns.");
    }

    var rows = [columnOrder];
    records.forEach(function (record) {
      rows.push(columnOrder.map(function (column) {
        return record[column] !== undefined ? record[column] : "";
      }));
    });

    return writeCsv(rows, delimiter);
  }

  function buildXmlFromJsonValue(name, value, depth, indentUnit, lines) {
    var pad = indentUnit.repeat(depth);

    if (Array.isArray(value)) {
      if (!value.length) {
        lines.push(pad + "<" + name + "/>");
        return;
      }
      value.forEach(function (item) {
        buildXmlFromJsonValue(name, item, depth, indentUnit, lines);
      });
      return;
    }

    if (value !== null && typeof value === "object") {
      var keys = Object.keys(value);
      if (!keys.length) {
        lines.push(pad + "<" + name + "/>");
        return;
      }
      lines.push(pad + "<" + name + ">");
      keys.forEach(function (key) {
        buildXmlFromJsonValue(
          sanitizeXmlName(key, "Field"),
          value[key],
          depth + 1,
          indentUnit,
          lines
        );
      });
      lines.push(pad + "</" + name + ">");
      return;
    }

    if (value === null || value === undefined || value === "") {
      lines.push(pad + "<" + name + "/>");
      return;
    }

    lines.push(pad + "<" + name + ">" + encodeXmlText(value) + "</" + name + ">");
  }

  function jsonToXml(jsonText, options) {
    var settings = options || {};
    var rootName = sanitizeXmlName(settings.rootName, "root");
    var recordName = sanitizeXmlName(settings.recordName, "item");
    var indentUnit = " ".repeat(settings.indent || 2);
    var value = parseJsonStrict(jsonText);
    var lines = ["<?xml version=\"1.0\" encoding=\"UTF-8\"?>"];

    if (Array.isArray(value)) {
      if (!value.length) {
        lines.push("<" + rootName + "/>");
      } else {
        lines.push("<" + rootName + ">");
        value.forEach(function (item) {
          buildXmlFromJsonValue(recordName, item, 1, indentUnit, lines);
        });
        lines.push("</" + rootName + ">");
      }
    } else {
      buildXmlFromJsonValue(rootName, value, 0, indentUnit, lines);
    }

    return lines.join("\n");
  }

  function xmlElementToJsonValue(element) {
    var result = {};

    element.attributes.forEach(function (attribute) {
      result["@" + attribute.name] = attribute.value;
    });

    var elementChildren = element.children.filter(function (child) {
      return child.type === "element";
    });
    var textValue = getElementText(element);

    if (!elementChildren.length) {
      if (!element.attributes.length) {
        return textValue;
      }
      if (textValue) {
        result["#text"] = textValue;
      }
      return result;
    }

    if (textValue) {
      result["#text"] = textValue;
    }

    var grouped = {};
    var order = [];
    elementChildren.forEach(function (child) {
      if (!grouped[child.name]) {
        grouped[child.name] = [];
        order.push(child.name);
      }
      grouped[child.name].push(xmlElementToJsonValue(child));
    });

    order.forEach(function (name) {
      result[name] = grouped[name].length === 1 ? grouped[name][0] : grouped[name];
    });

    return result;
  }

  function xmlToJson(xmlText, options) {
    var settings = options || {};
    var indentSize = settings.indent || 2;
    var parsed = parseXml(xmlText);
    var result = {};
    result[parsed.root.name] = xmlElementToJsonValue(parsed.root);
    return JSON.stringify(result, null, indentSize);
  }

  // ---------------------------------------------------------------------
  // Formatters
  // ---------------------------------------------------------------------

  function formatJson(jsonText, indentSize) {
    return JSON.stringify(parseJsonStrict(jsonText), null, indentSize || 2);
  }

  function minifyJson(jsonText) {
    return JSON.stringify(parseJsonStrict(jsonText));
  }

  function formatXml(xmlText, indentSize) {
    return serializeXmlPretty(parseXml(xmlText), indentSize || 2);
  }

  function minifyXml(xmlText) {
    var parsed = parseXml(xmlText);
    var declaration = parsed.declaration ? parsed.declaration.replace(/\s+/g, " ") : "";
    return declaration + serializeNodeInline(stripWhitespaceNodes(parsed.root));
  }

  // ---------------------------------------------------------------------
  // Format detection
  // ---------------------------------------------------------------------

  function detectFormat(text) {
    var trimmed = (text || "").trim();
    if (!trimmed) {
      return "EMPTY";
    }
    if (trimmed.charAt(0) === "<") {
      return "XML";
    }
    try {
      JSON.parse(trimmed);
      return "JSON";
    } catch (error) {
      return "CSV";
    }
  }

  // ---------------------------------------------------------------------
  // Test data generation
  // ---------------------------------------------------------------------

  var FIRST_NAMES = [
    "James", "Maria", "Robert", "Linda", "Michael", "Sarah",
    "David", "Emma", "John", "Olivia", "Daniel", "Sophia"
  ];
  var LAST_NAMES = [
    "Smith", "Johnson", "Garcia", "Miller", "Davis", "Martinez",
    "Brown", "Wilson", "Anderson", "Taylor", "Thomas", "Moore"
  ];
  var CITIES = [
    "Oklahoma City", "Dallas", "Houston", "Denver", "Phoenix",
    "Atlanta", "Chicago", "Nashville", "Columbus", "Salt Lake City"
  ];
  var STREETS = [
    "Main St", "Oak Ave", "Maple Dr", "Cedar Ln",
    "Elm St", "Highland Ave", "Park Blvd", "Sunset Dr"
  ];
  var COMPANIES = [
    "Acme Corp", "Globex", "Initech", "Northwind Traders",
    "Contoso Ltd", "Proseware Inc", "Fabrikam", "Litware Supply"
  ];
  var COUNTRIES = ["US", "CA", "MX", "DE", "GB", "FR", "IN", "AU"];
  var STATES = ["OK", "TX", "CA", "NY", "FL", "IL", "CO", "GA", "WA", "AZ"];
  var CURRENCIES = ["USD", "EUR", "GBP", "CAD"];

  function randomInt(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
  }

  function pick(list, index) {
    if (index !== undefined) {
      return list[index % list.length];
    }
    return list[randomInt(0, list.length - 1)];
  }

  function randomDigits(count) {
    var digits = "";
    for (var i = 0; i < count; i += 1) {
      digits += String(randomInt(0, 9));
    }
    return digits;
  }

  function randomUuid() {
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
      var r = randomInt(0, 15);
      var v = c === "x" ? r : (r % 4) + 8;
      return v.toString(16);
    });
  }

  function pad2(value) {
    return value < 10 ? "0" + value : String(value);
  }

  function randomRecentDate() {
    var now = Date.now();
    var past = now - randomInt(0, 365) * 24 * 60 * 60 * 1000 - randomInt(0, 86399) * 1000;
    return new Date(past);
  }

  function formatDateLike(sample) {
    var date = randomRecentDate();
    var iso = date.toISOString();

    if (/^\d{4}-\d{2}-\d{2}T/.test(sample)) {
      if (/\.\d{3}Z$/.test(sample)) {
        return iso;
      }
      if (/Z$/.test(sample)) {
        return iso.replace(/\.\d{3}Z$/, "Z");
      }
      return iso.slice(0, 19);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(sample)) {
      return iso.slice(0, 10);
    }
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(sample)) {
      return pad2(date.getUTCMonth() + 1) + "/" + pad2(date.getUTCDate()) + "/" + date.getUTCFullYear();
    }
    return iso.slice(0, 10);
  }

  function isDateLike(sample) {
    return /^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/.test(sample) ||
      /^\d{2}\/\d{2}\/\d{4}$/.test(sample);
  }

  function generateNumberLike(sample) {
    if (Number.isInteger(sample)) {
      var digitCount = String(Math.abs(sample) || 1).length;
      var max = Math.pow(10, digitCount) - 1;
      var min = digitCount > 1 ? Math.pow(10, digitCount - 1) : 0;
      return randomInt(min, max);
    }
    var text = String(sample);
    var decimals = text.indexOf(".") !== -1 ? text.split(".")[1].length : 2;
    var magnitude = Math.max(Math.abs(sample) * 2, 1);
    return Number((Math.random() * magnitude).toFixed(decimals));
  }

  function normalizeHint(fieldName) {
    return String(fieldName || "").toLowerCase().replace(/[^a-z]/g, "");
  }

  function generateStringLike(hint, sample, index) {
    var text = String(sample);

    if (/^(true|false)$/i.test(text)) {
      return Math.random() < 0.5 ? "true" : "false";
    }
    if (/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(text)) {
      return randomUuid();
    }
    if (isDateLike(text)) {
      return formatDateLike(text);
    }
    if (/^-?\d+$/.test(text)) {
      var negative = text.charAt(0) === "-";
      return (negative ? "-" : "") + randomDigits(text.replace("-", "").length);
    }
    if (/^-?\d+\.\d+$/.test(text)) {
      return String(generateNumberLike(Number(text)));
    }
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) {
      return (pick(FIRST_NAMES, index) + "." + pick(LAST_NAMES, index + 3) + index + "@example.com").toLowerCase();
    }
    // Keep enum-like fields stable (status codes, types, categories).
    if (/status|type|category|code|flag|mode|indicator|class/.test(hint)) {
      return text;
    }
    // Replace embedded digit runs, e.g. ORD-00045 -> ORD-83123.
    if (/\d/.test(text)) {
      return text.replace(/\d+/g, function (run) {
        return randomDigits(run.length);
      });
    }
    return text + "_" + (index + 1);
  }

  function generateFieldValue(fieldName, sample, index) {
    var hint = normalizeHint(fieldName);

    if (typeof sample === "boolean") {
      return Math.random() < 0.5;
    }
    if (typeof sample === "number") {
      if (/amount|price|total|salary|cost|rate/.test(hint)) {
        return Number((Math.random() * Math.max(Math.abs(sample) * 2, 100)).toFixed(2));
      }
      return generateNumberLike(sample);
    }
    if (sample === null || sample === undefined) {
      return sample;
    }

    var text = String(sample);

    if (/email/.test(hint)) {
      return (pick(FIRST_NAMES, index) + "." + pick(LAST_NAMES, index) + index + "@example.com").toLowerCase();
    }
    if (/firstname|fname|givenname/.test(hint)) {
      return pick(FIRST_NAMES, index);
    }
    if (/lastname|surname|lname|familyname/.test(hint)) {
      return pick(LAST_NAMES, index);
    }
    if (/username|userid|logon|login/.test(hint)) {
      return (pick(FIRST_NAMES, index) + "." + pick(LAST_NAMES, index)).toLowerCase() + index;
    }
    if (/fullname/.test(hint) || hint === "name" || /customername|employeename|contactname/.test(hint)) {
      return pick(FIRST_NAMES, index) + " " + pick(LAST_NAMES, index);
    }
    if (/phone|mobile|fax/.test(hint)) {
      return "+1-555-" + randomDigits(3) + "-" + randomDigits(4);
    }
    if (/city/.test(hint)) {
      return pick(CITIES, index);
    }
    if (/country/.test(hint)) {
      return pick(COUNTRIES, index);
    }
    if (/state|region/.test(hint)) {
      return pick(STATES, index);
    }
    if (/street|address/.test(hint)) {
      return randomInt(100, 9999) + " " + pick(STREETS, index);
    }
    if (/company|organization|vendor|supplier/.test(hint)) {
      return pick(COMPANIES, index);
    }
    if (/zip|postal/.test(hint)) {
      return randomDigits(5);
    }
    if (/currency/.test(hint)) {
      return pick(CURRENCIES, index);
    }
    if (/date|time|created|modified|updated/.test(hint) && isDateLike(text)) {
      return formatDateLike(text);
    }

    return generateStringLike(hint, text, index);
  }

  function generateFromTemplate(template, index, fieldName) {
    if (Array.isArray(template)) {
      return template.map(function (item) {
        return generateFromTemplate(item, index, fieldName);
      });
    }
    if (template !== null && typeof template === "object") {
      var result = {};
      Object.keys(template).forEach(function (key) {
        result[key] = generateFromTemplate(template[key], index, key);
      });
      return result;
    }
    return generateFieldValue(fieldName, template, index);
  }

  function generateJsonTestData(sampleText, count, indentSize) {
    var parsed = parseJsonStrict(sampleText);
    var records = [];
    var i;

    if (Array.isArray(parsed)) {
      if (!parsed.length) {
        throw new Error("The sample JSON array is empty; include at least one record.");
      }
      for (i = 0; i < count; i += 1) {
        records.push(generateFromTemplate(parsed[0], i));
      }
      return JSON.stringify(records, null, indentSize);
    }

    if (parsed !== null && typeof parsed === "object") {
      var arrayKeys = Object.keys(parsed).filter(function (key) {
        return Array.isArray(parsed[key]) && parsed[key].length;
      });

      if (arrayKeys.length === 1) {
        // Envelope object with a single record collection, e.g. { "Records": [...] }.
        var envelope = {};
        Object.keys(parsed).forEach(function (key) {
          if (key === arrayKeys[0]) {
            var generated = [];
            for (i = 0; i < count; i += 1) {
              generated.push(generateFromTemplate(parsed[key][0], i));
            }
            envelope[key] = generated;
          } else {
            envelope[key] = parsed[key];
          }
        });
        return JSON.stringify(envelope, null, indentSize);
      }

      for (i = 0; i < count; i += 1) {
        records.push(generateFromTemplate(parsed, i));
      }
      return JSON.stringify(records, null, indentSize);
    }

    throw new Error("Provide a JSON object or array as the sample payload.");
  }

  function generateCsvTestData(sampleText, count, delimiter) {
    var rows = parseCsv(sampleText, delimiter);
    var headers = rows[0];
    var sampleRow = rows.length > 1 ? rows[1] : null;
    var output = [headers];

    for (var i = 0; i < count; i += 1) {
      output.push(headers.map(function (header, column) {
        var sample = sampleRow ? sampleRow[column] : "";
        var generated = generateFieldValue(header, sample === undefined ? "" : sample, i);
        return generated === null || generated === undefined ? "" : String(generated);
      }));
    }

    return writeCsv(output, delimiter);
  }

  function regenerateXmlElement(element, index) {
    var elementChildren = element.children.filter(function (child) {
      return child.type === "element";
    });

    var attributes = element.attributes.map(function (attribute) {
      return {
        name: attribute.name,
        value: String(generateFieldValue(attribute.name, attribute.value, index))
      };
    });

    if (!elementChildren.length) {
      var text = getElementText(element);
      return {
        type: "element",
        name: element.name,
        attributes: attributes,
        children: text === ""
          ? []
          : [{
              type: "text",
              value: String(generateFieldValue(element.name, text, index))
            }]
      };
    }

    return {
      type: "element",
      name: element.name,
      attributes: attributes,
      children: elementChildren.map(function (child) {
        return regenerateXmlElement(child, index);
      })
    };
  }

  function generateXmlTestData(sampleText, count, indentSize) {
    var parsed = parseXml(sampleText);
    var recordElements = parsed.root.children.filter(function (child) {
      return child.type === "element";
    });
    var template;
    var rootName;
    var children = [];
    var i;

    if (recordElements.length) {
      template = recordElements[0];
      rootName = parsed.root.name;
    } else {
      // Flat sample document: treat the root itself as the record template.
      template = parsed.root;
      rootName = "Records";
    }

    for (i = 0; i < count; i += 1) {
      children.push(regenerateXmlElement(template, i));
    }

    var root = {
      type: "element",
      name: rootName,
      attributes: recordElements.length ? parsed.root.attributes : [],
      children: children
    };

    return serializeXmlPretty({ declaration: parsed.declaration, root: root }, indentSize);
  }

  function generateTestData(sampleText, options) {
    var settings = options || {};
    var count = parseInt(settings.count, 10);
    if (isNaN(count) || count < 1) {
      count = 10;
    }
    count = Math.min(count, 1000);

    var indentSize = settings.indent || 2;
    var delimiter = settings.delimiter || ",";
    var format = detectFormat(sampleText);

    if (format === "EMPTY") {
      throw new Error("Provide a sample payload (JSON, XML or CSV) to generate test data.");
    }
    if (format === "JSON") {
      return generateJsonTestData(sampleText, count, indentSize);
    }
    if (format === "XML") {
      return generateXmlTestData(sampleText, count, indentSize);
    }
    return generateCsvTestData(sampleText, count, delimiter);
  }

  // ---------------------------------------------------------------------
  // Base64 / URL encoding
  // ---------------------------------------------------------------------

  var BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

  function utf8Encode(text) {
    var bytes = [];
    for (var i = 0; i < text.length; i += 1) {
      var code = text.codePointAt(i);
      if (code > 0xFFFF) {
        i += 1; // the code point used a surrogate pair
      }
      if (code < 0x80) {
        bytes.push(code);
      } else if (code < 0x800) {
        bytes.push(0xC0 | (code >> 6), 0x80 | (code & 63));
      } else if (code < 0x10000) {
        bytes.push(0xE0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
      } else {
        bytes.push(
          0xF0 | (code >> 18),
          0x80 | ((code >> 12) & 63),
          0x80 | ((code >> 6) & 63),
          0x80 | (code & 63)
        );
      }
    }
    return bytes;
  }

  function utf8Decode(bytes) {
    var out = "";
    var i = 0;
    while (i < bytes.length) {
      var b = bytes[i];
      var code;
      var extra;
      if (b < 0x80) {
        code = b;
        extra = 0;
      } else if ((b & 0xE0) === 0xC0) {
        code = b & 31;
        extra = 1;
      } else if ((b & 0xF0) === 0xE0) {
        code = b & 15;
        extra = 2;
      } else if ((b & 0xF8) === 0xF0) {
        code = b & 7;
        extra = 3;
      } else {
        throw new Error("The decoded data is not valid UTF-8 text.");
      }
      for (var k = 0; k < extra; k += 1) {
        i += 1;
        var continuation = bytes[i];
        if (continuation === undefined || (continuation & 0xC0) !== 0x80) {
          throw new Error("The decoded data is not valid UTF-8 text.");
        }
        code = (code << 6) | (continuation & 63);
      }
      out += String.fromCodePoint(code);
      i += 1;
    }
    return out;
  }

  function base64Encode(text) {
    if (typeof text !== "string" || !text.length) {
      throw new Error("Provide text to encode.");
    }
    var bytes = utf8Encode(text);
    var output = "";
    for (var i = 0; i < bytes.length; i += 3) {
      var b0 = bytes[i];
      var b1 = bytes[i + 1];
      var b2 = bytes[i + 2];
      output += BASE64_ALPHABET.charAt(b0 >> 2);
      output += BASE64_ALPHABET.charAt(((b0 & 3) << 4) | (b1 === undefined ? 0 : b1 >> 4));
      output += b1 === undefined
        ? "="
        : BASE64_ALPHABET.charAt(((b1 & 15) << 2) | (b2 === undefined ? 0 : b2 >> 6));
      output += b2 === undefined ? "=" : BASE64_ALPHABET.charAt(b2 & 63);
    }
    return output;
  }

  function base64Decode(text) {
    if (typeof text !== "string" || !text.trim()) {
      throw new Error("Provide a Base64 string to decode.");
    }
    var cleaned = text.replace(/\s+/g, "");
    if (!/^[A-Za-z0-9+\/]*={0,2}$/.test(cleaned) || cleaned.length % 4 === 1) {
      throw new Error("The input is not a valid Base64 string.");
    }
    var unpadded = cleaned.replace(/=+$/, "");
    var bytes = [];
    var buffer = 0;
    var bits = 0;
    for (var i = 0; i < unpadded.length; i += 1) {
      var value = BASE64_ALPHABET.indexOf(unpadded.charAt(i));
      if (value === -1) {
        throw new Error("The input is not a valid Base64 string.");
      }
      buffer = (buffer << 6) | value;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        bytes.push((buffer >> bits) & 0xFF);
      }
    }
    return utf8Decode(bytes);
  }

  function urlEncode(text) {
    if (typeof text !== "string" || !text.length) {
      throw new Error("Provide text to encode.");
    }
    return encodeURIComponent(text);
  }

  function urlDecode(text) {
    if (typeof text !== "string" || !text.length) {
      throw new Error("Provide a URL-encoded string to decode.");
    }
    try {
      return decodeURIComponent(text);
    } catch (error) {
      throw new Error("The input is not a valid URL-encoded string (malformed percent-encoding).");
    }
  }

  // ---------------------------------------------------------------------
  // Epoch time conversion
  // ---------------------------------------------------------------------

  function epochUnitMultiplier(unit) {
    if (unit === "SECONDS") {
      return 1000;
    }
    if (unit === "MILLISECONDS") {
      return 1;
    }
    throw new Error("Select seconds or milliseconds.");
  }

  function epochToDate(input, unit, timeZone) {
    var multiplier = epochUnitMultiplier(unit);
    var text = typeof input === "string" ? input.trim() : "";
    var pattern = multiplier === 1000 ? /^[+-]?\d+(?:\.\d{1,3})?$/ : /^[+-]?\d+$/;
    if (!pattern.test(text)) {
      throw new Error("Enter an epoch number: whole milliseconds or seconds with up to 3 decimal places.");
    }
    var parts = text.split(".");
    var milliseconds = multiplier === 1000
      ? (Math.abs(Number(parts[0])) * 1000 + Number((parts[1] || "").padEnd(3, "0"))) *
        (text.charAt(0) === "-" ? -1 : 1)
      : Number(text);
    if (!Number.isSafeInteger(milliseconds) || Math.abs(milliseconds) > 8640000000000000) {
      throw new Error("Epoch time is outside the supported date range.");
    }
    var date = new Date(milliseconds);
    var zone = timeZone === undefined ? "UTC" : timeZone;
    if (zone === "LOCAL") {
      zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    }
    if (typeof zone !== "string" || !zone.trim()) {
      throw new Error("Enter an IANA timezone, for example America/Los_Angeles or Asia/Kolkata.");
    }
    zone = zone.trim();
    if (zone === "UTC") {
      return date.toISOString();
    }
    var formatter;
    try {
      formatter = new Intl.DateTimeFormat("en-US-u-ca-iso8601-nu-latn", {
        timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", era: "short",
        hour: "2-digit", minute: "2-digit", second: "2-digit", fractionalSecondDigits: 3,
        hourCycle: "h23", timeZoneName: "longOffset"
      });
    } catch (error) {
      if (error.name !== "RangeError") {
        throw error;
      }
      throw new Error("Invalid timezone. Enter an IANA timezone, for example America/Los_Angeles or Asia/Kolkata.");
    }
    var fields = {};
    formatter.formatToParts(date).forEach(function (part) {
      fields[part.type] = part.value;
    });
    var year = fields.era === "BC" ? 1 - Number(fields.year) : Number(fields.year);
    var yearText = year >= 0 && year <= 9999 ? String(year).padStart(4, "0") :
      (year < 0 ? "-" : "+") + String(Math.abs(year)).padStart(6, "0");
    var offset = fields.timeZoneName === "GMT" ? "Z" : fields.timeZoneName.replace(/^GMT/, "");
    return yearText + "-" + fields.month + "-" + fields.day + "T" +
      fields.hour + ":" + fields.minute + ":" + fields.second + "." + fields.fractionalSecond + offset;
  }

  function dateToEpoch(input, unit) {
    var multiplier = epochUnitMultiplier(unit);
    var text = typeof input === "string" ? input.trim() : "";
    var match = /^(\d{4}|[+-]\d{6})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-](\d{2}):(\d{2}))$/.exec(text);
    if (!match) {
      throw new Error("Enter an ISO 8601 date with timezone, e.g. 2024-01-01T00:00:00Z or 2024-01-01T05:30:00+05:30.");
    }
    var year = Number(match[1]);
    var month = Number(match[2]);
    var day = Number(match[3]);
    var leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    var days = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    var milliseconds = Date.parse(text);
    if (month < 1 || month > 12 || day < 1 || day > days[month - 1] ||
        Number(match[4]) > 23 || Number(match[5]) > 59 || Number(match[6]) > 59 ||
        Number(match[9] || 0) > 23 || Number(match[10] || 0) > 59 ||
        !Number.isFinite(milliseconds)) {
      throw new Error("Enter a valid calendar date, time, and timezone offset.");
    }
    if (multiplier === 1) {
      return String(milliseconds);
    }
    var absolute = Math.abs(milliseconds);
    var fraction = String(absolute % 1000).padStart(3, "0").replace(/0+$/, "");
    return (milliseconds < 0 ? "-" : "") + Math.trunc(absolute / 1000) +
      (fraction ? "." + fraction : "");
  }

  // ---------------------------------------------------------------------
  // Text diff (line-based LCS)
  // ---------------------------------------------------------------------

  function splitLines(text) {
    return String(text === undefined || text === null ? "" : text)
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n")
      .split("\n");
  }

  function diffLines(originalText, changedText, options) {
    var settings = options || {};
    var original = splitLines(originalText);
    var changed = splitLines(changedText);

    function normalize(line) {
      var value = line;
      if (settings.ignoreWhitespace) {
        value = value.trim().replace(/\s+/g, " ");
      }
      if (settings.ignoreCase) {
        value = value.toLowerCase();
      }
      return value;
    }

    var a = original.map(normalize);
    var b = changed.map(normalize);

    // Trim the common prefix and suffix so the LCS table stays small.
    var start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) {
      start += 1;
    }
    var endA = a.length;
    var endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
      endA -= 1;
      endB -= 1;
    }

    var midA = endA - start;
    var midB = endB - start;
    if (midA * midB > 4000000) {
      throw new Error(
        "The texts differ in too many lines to compare (roughly 2000 differing lines per side are supported)."
      );
    }

    var width = midB + 1;
    var size = (midA + 1) * width;
    var dp = typeof Int32Array !== "undefined" ? new Int32Array(size) : new Array(size).fill(0);

    for (var ia = midA - 1; ia >= 0; ia -= 1) {
      for (var ib = midB - 1; ib >= 0; ib -= 1) {
        if (a[start + ia] === b[start + ib]) {
          dp[ia * width + ib] = dp[(ia + 1) * width + ib + 1] + 1;
        } else {
          var down = dp[(ia + 1) * width + ib];
          var right = dp[ia * width + ib + 1];
          dp[ia * width + ib] = down >= right ? down : right;
        }
      }
    }

    var rows = [];
    var summary = { added: 0, removed: 0, unchanged: 0 };

    function pushRow(type, leftNumber, rightNumber, text) {
      rows.push({
        type: type,
        leftNumber: leftNumber === null ? "" : String(leftNumber),
        rightNumber: rightNumber === null ? "" : String(rightNumber),
        text: text
      });
      if (type === "ADDED") {
        summary.added += 1;
      } else if (type === "REMOVED") {
        summary.removed += 1;
      } else {
        summary.unchanged += 1;
      }
    }

    var p;
    for (p = 0; p < start; p += 1) {
      pushRow("SAME", p + 1, p + 1, original[p]);
    }

    var x = 0;
    var y = 0;
    while (x < midA && y < midB) {
      if (a[start + x] === b[start + y]) {
        pushRow("SAME", start + x + 1, start + y + 1, original[start + x]);
        x += 1;
        y += 1;
      } else if (dp[(x + 1) * width + y] >= dp[x * width + y + 1]) {
        pushRow("REMOVED", start + x + 1, null, original[start + x]);
        x += 1;
      } else {
        pushRow("ADDED", null, start + y + 1, changed[start + y]);
        y += 1;
      }
    }
    while (x < midA) {
      pushRow("REMOVED", start + x + 1, null, original[start + x]);
      x += 1;
    }
    while (y < midB) {
      pushRow("ADDED", null, start + y + 1, changed[start + y]);
      y += 1;
    }

    var suffixLength = a.length - endA;
    for (p = 0; p < suffixLength; p += 1) {
      pushRow("SAME", endA + p + 1, endB + p + 1, original[endA + p]);
    }

    var unified = rows
      .map(function (row) {
        var prefix = row.type === "ADDED" ? "+ " : row.type === "REMOVED" ? "- " : "  ";
        return prefix + row.text;
      })
      .join("\n");

    return {
      rows: rows,
      sideBySide: buildSideBySide(rows),
      summary: summary,
      unified: unified
    };
  }

  function tokenizeForWordDiff(line) {
    return line.split(/(\s+)/).filter(function (token) {
      return token !== "";
    });
  }

  function mergeSegments(segments) {
    var merged = [];
    segments.forEach(function (segment) {
      var last = merged[merged.length - 1];
      if (last && last.changed === segment.changed) {
        last.text += segment.text;
      } else {
        merged.push({ text: segment.text, changed: segment.changed });
      }
    });
    return merged;
  }

  /*
   * Word-level diff between a paired removed/added line so the UI can
   * highlight exactly what changed inside the line (diffchecker-style).
   */
  function diffWordSegments(leftLine, rightLine) {
    return diffSegments(tokenizeForWordDiff(leftLine), tokenizeForWordDiff(rightLine));
  }

  function diffSegments(a, b) {
    if (!a.length || !b.length || a.length * b.length > 10000) {
      return {
        left: [{ text: a.join(""), changed: true }],
        right: [{ text: b.join(""), changed: true }]
      };
    }

    var width = b.length + 1;
    var dp = new Array((a.length + 1) * width).fill(0);
    for (var ia = a.length - 1; ia >= 0; ia -= 1) {
      for (var ib = b.length - 1; ib >= 0; ib -= 1) {
        if (a[ia] === b[ib]) {
          dp[ia * width + ib] = dp[(ia + 1) * width + ib + 1] + 1;
        } else {
          var down = dp[(ia + 1) * width + ib];
          var right = dp[ia * width + ib + 1];
          dp[ia * width + ib] = down >= right ? down : right;
        }
      }
    }

    var left = [];
    var right = [];
    var x = 0;
    var y = 0;
    while (x < a.length && y < b.length) {
      if (a[x] === b[y]) {
        left.push({ text: a[x], changed: false });
        right.push({ text: b[y], changed: false });
        x += 1;
        y += 1;
      } else if (dp[(x + 1) * width + y] >= dp[x * width + y + 1]) {
        left.push({ text: a[x], changed: true });
        x += 1;
      } else {
        right.push({ text: b[y], changed: true });
        y += 1;
      }
    }
    while (x < a.length) {
      left.push({ text: a[x], changed: true });
      x += 1;
    }
    while (y < b.length) {
      right.push({ text: b[y], changed: true });
      y += 1;
    }

    return { left: mergeSegments(left), right: mergeSegments(right) };
  }

  function diffCharacterSegments(leftText, rightText) {
    var a = Array.from(leftText);
    var b = Array.from(rightText);
    var prefix = 0;
    while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
      prefix += 1;
    }
    var suffix = 0;
    while (suffix < a.length - prefix && suffix < b.length - prefix &&
      a[a.length - suffix - 1] === b[b.length - suffix - 1]) {
      suffix += 1;
    }
    // Keep long, mostly identical values out of the bounded LCS matrix.
    var middle = diffSegments(
      a.slice(prefix, a.length - suffix),
      b.slice(prefix, b.length - suffix)
    );
    function combine(segments) {
      return mergeSegments(
        [{ text: a.slice(0, prefix).join(""), changed: false }]
          .concat(segments, [{ text: a.slice(a.length - suffix).join(""), changed: false }])
          .filter(function (segment) { return segment.text !== ""; })
      );
    }
    return { left: combine(middle.left), right: combine(middle.right) };
  }

  /*
   * Builds aligned side-by-side rows from the linear diff rows, pairing
   * removed and added blocks line by line like Notepad++ Compare or
   * online diff checkers, with hatched filler cells where one side has
   * no matching line.
   */
  function buildSideBySide(rows) {
    var result = [];
    var i = 0;

    while (i < rows.length) {
      var row = rows[i];

      if (row.type === "SAME") {
        result.push({
          leftNumber: row.leftNumber,
          leftType: "SAME",
          leftSegments: [{ text: row.text, changed: false }],
          rightNumber: row.rightNumber,
          rightType: "SAME",
          rightSegments: [{ text: row.text, changed: false }]
        });
        i += 1;
        continue;
      }

      var removed = [];
      var added = [];
      while (i < rows.length && rows[i].type === "REMOVED") {
        removed.push(rows[i]);
        i += 1;
      }
      while (i < rows.length && rows[i].type === "ADDED") {
        added.push(rows[i]);
        i += 1;
      }

      var pairCount = Math.max(removed.length, added.length);
      for (var p = 0; p < pairCount; p += 1) {
        var removedRow = removed[p];
        var addedRow = added[p];
        var segments = removedRow && addedRow
          ? diffWordSegments(removedRow.text, addedRow.text)
          : null;

        result.push({
          leftNumber: removedRow ? removedRow.leftNumber : "",
          leftType: removedRow ? "REMOVED" : "EMPTY",
          leftSegments: removedRow
            ? (segments ? segments.left : [{ text: removedRow.text, changed: true }])
            : [],
          rightNumber: addedRow ? addedRow.rightNumber : "",
          rightType: addedRow ? "ADDED" : "EMPTY",
          rightSegments: addedRow
            ? (segments ? segments.right : [{ text: addedRow.text, changed: true }])
            : []
        });
      }
    }

    return result;
  }

  return {
    detectFormat: detectFormat,
    csvToXml: csvToXml,
    xmlToCsv: xmlToCsv,
    jsonToXml: jsonToXml,
    xmlToJson: xmlToJson,
    formatJson: formatJson,
    minifyJson: minifyJson,
    formatXml: formatXml,
    minifyXml: minifyXml,
    generateTestData: generateTestData,
    diffLines: diffLines,
    diffWordSegments: diffWordSegments,
    diffCharacterSegments: diffCharacterSegments,
    base64Encode: base64Encode,
    base64Decode: base64Decode,
    urlEncode: urlEncode,
    urlDecode: urlDecode,
    epochToDate: epochToDate,
    dateToEpoch: dateToEpoch
  };
});
