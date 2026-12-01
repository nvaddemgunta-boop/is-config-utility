const yaml = require("js-yaml");
const { SaxesParser } = require("saxes");
const { parseAllDocuments } = require("yaml");

function validatePayload({ format, input } = {}) {
  if (!["YAML", "XML", "JSON"].includes(format) || typeof input !== "string" || !input.trim()) {
    throw Object.assign(new Error("Provide a non-empty payload and select YAML, XML, or JSON."), {
      statusCode: 400, code: "INVALID_VALIDATION_REQUEST"
    });
  }

  let parser;
  try {
    if (format === "YAML") {
      yaml.loadAll(input, undefined, { schema: yaml.CORE_SCHEMA });
    } else if (format === "XML") {
      parser = new SaxesParser({ xmlns: true });
      parser.write(input).close();
    } else {
      JSON.parse(input);
    }
    return { valid: true, format, message: `Valid ${format} syntax.`, line: null, column: null };
  } catch (error) {
    if (!(error instanceof SyntaxError) && !(error instanceof yaml.YAMLException) && !parser) {
      throw error;
    }
    let line = error.mark ? error.mark.line + 1 : null;
    let column = error.mark ? error.mark.column + 1 : null;
    if (parser) {
      line = parser.line;
      column = parser.column;
    } else if (format === "JSON") {
      const position = /position (\d+)/.exec(error.message);
      if (position) {
        const before = input.slice(0, Number(position[1]));
        line = before.split("\n").length;
        column = before.length - before.lastIndexOf("\n");
      }
    }
    // YAMLException.message contains a source snippet; return only the reason.
    const reason = error.reason || (format === "JSON" ? "Malformed JSON document." : error.message);
    return { valid: false, format, message: `Invalid ${format}: ${reason}`, line, column };
  }
}

function formatYaml({ input } = {}) {
  const validation = validatePayload({ format: "YAML", input });
  if (!validation.valid) {
    return { ...validation, output: "" };
  }
  const documents = parseAllDocuments(input, { schema: "core", intAsBigInt: true, prettyErrors: false });
  const error = documents.flatMap((document) => document.errors)[0];
  if (error) {
    const before = input.slice(0, error.pos[0]);
    return {
      valid: false, format: "YAML", output: "",
      message: `Invalid YAML: ${error.message}`,
      line: before.split("\n").length, column: before.length - before.lastIndexOf("\n")
    };
  }
  const output = documents.length > 0 ? documents.map((document, index) =>
    (index > 0 && !document.directives.docStart ? "---\n" : "") +
    document.toString({ indent: 2, lineWidth: 0 })
  ).join("") : input.trimEnd() + "\n";
  return {
    ...validation,
    output,
    message: "YAML formatted with 2-space indentation."
  };
}

module.exports = { validatePayload, formatYaml };
