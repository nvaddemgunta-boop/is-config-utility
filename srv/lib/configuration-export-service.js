const yaml = require("js-yaml");
const { validateEnvironment } = require("./environment-config");
const { getPackageArtifacts } = require("./catalog-service");
const { IntegrationSuiteClient } = require("./integration-suite-client");
const { normalizeExternalizedParameters } = require("./externalized-parameter-utils");

function requestError(message, code) {
  return Object.assign(new Error(message), { statusCode: 400, code });
}

async function exportConfiguration({ environment, packageId, artifactIds, format } = {}) {
  validateEnvironment(environment);
  if (typeof packageId !== "string" || !packageId.trim()) {
    throw requestError("Select exactly one package.", "INVALID_PACKAGE");
  }
  if (!Array.isArray(artifactIds) || !artifactIds.length ||
      artifactIds.some((id) => typeof id !== "string" || !id.trim()) ||
      new Set(artifactIds).size !== artifactIds.length) {
    throw requestError("Select one or more distinct iFlows.", "INVALID_ARTIFACTS");
  }
  if (!["CSV", "JSON", "YAML"].includes(format)) {
    throw requestError("Select CSV, JSON, or YAML.", "INVALID_FORMAT");
  }

  const catalog = await getPackageArtifacts(environment, packageId);
  const artifactsById = new Map(catalog.iflows.map((artifact) => [artifact.artifactId, artifact]));
  if (artifactIds.some((id) => !artifactsById.has(id))) {
    throw requestError("Every selected iFlow must belong to the selected package. Reload the package and try again.", "ARTIFACT_NOT_IN_PACKAGE");
  }

  const client = new IntegrationSuiteClient(environment);
  const artifacts = [];
  for (const artifactId of artifactIds) {
    const artifact = artifactsById.get(artifactId);
    const version = artifact.version || "active";
    const configurations = await client.getExternalizedParameters(artifactId, version);
    const parameters = normalizeExternalizedParameters(configurations, artifactId);
    artifacts.push({ artifactId, artifactName: artifact.artifactName, version, parameters });
  }

  const data = { environment, packageId, exportedAt: new Date().toISOString(), artifacts };
  let content;
  if (format === "CSV") {
    const rows = [["Environment", "PackageId", "ArtifactId", "ArtifactName", "Version", "ParameterKey", "ParameterValue", "DataType"]];
    for (const artifact of artifacts) {
      // Include a metadata-only row so iFlows without parameters are not lost.
      for (const parameter of artifact.parameters.length ? artifact.parameters : [{ key: "", value: "", type: "" }]) {
        rows.push([environment, packageId, artifact.artifactId, artifact.artifactName, artifact.version,
          parameter.key, parameter.value, parameter.type]);
      }
    }
    content = rows.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
  } else {
    content = format === "JSON"
      ? JSON.stringify(data, null, 2)
      : yaml.dump(data, { noRefs: true, lineWidth: -1 });
  }

  const extension = format.toLowerCase();
  return {
    fileName: `configuration-${environment}-${packageId.replace(/[^A-Za-z0-9._-]/g, "_")}.${extension}`,
    contentType: { CSV: "text/csv", JSON: "application/json", YAML: "application/yaml" }[format],
    content,
    artifactCount: artifacts.length,
    parameterCount: artifacts.reduce((count, artifact) => count + artifact.parameters.length, 0)
  };
}

function csvCell(value) {
  const text = String(value ?? "");
  const safe = /^[=+\-@\t\r\n]/.test(text) ? "'" + text : text;
  return '"' + safe.replace(/"/g, '""') + '"';
}

module.exports = { exportConfiguration };
