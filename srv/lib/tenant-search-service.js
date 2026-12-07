const { validateEnvironment } = require("./environment-config");
const { getCatalog, getPackageArtifacts } = require("./catalog-service");
const { IntegrationSuiteClient } = require("./integration-suite-client");
const { normalizeValueMappingArtifact } = require("./value-mapping-catalog-service");
const { selectValueMappingArtifact } = require("./value-mapping-artifact-utils");
const { getEntryValue, SOURCE_VALUE_FIELDS, TARGET_VALUE_FIELDS } = require("./value-mapping-entry-compare");
const { normalizeExternalizedParameters } = require("./externalized-parameter-utils");
const { mapWithConcurrency } = require("./async-utils");

const SCAN_CONCURRENCY = 4;

async function searchTenantConfiguration(request = {}, options = {}) {
  const { environment, scope, packageId, searchIn, matchIn, keyword } = request;
  const keywords = typeof keyword === "string"
    ? [...new Set(keyword.split(",").map((term) => term.trim().toLowerCase()).filter(Boolean))]
    : [];
  validateEnvironment(environment);
  if (!["TENANT", "PACKAGE"].includes(scope) ||
      !["BOTH", "PARAMETERS", "VALUE_MAPPINGS"].includes(searchIn) ||
      !["BOTH", "KEY", "VALUE"].includes(matchIn) ||
      !keywords.length ||
      (scope === "PACKAGE" && (typeof packageId !== "string" || !packageId.trim())) ||
      (scope === "TENANT" && packageId !== undefined && packageId !== "")) {
    throw Object.assign(new Error("Select a valid scope, search content, match field, and non-empty keyword. Package scope requires one package."), {
      statusCode: 400, code: "INVALID_TENANT_SEARCH"
    });
  }
  const progress = { phase: "catalog", packagesTotal: 0, packagesListed: 0,
    artifactsTotal: 0, artifactsProcessed: 0, matchesFound: 0, errorCount: 0 };
  function checkAborted() {
    if (options.signal?.aborted) {
      const error = new Error("Tenant search was cancelled.");
      error.name = "AbortError";
      throw error;
    }
  }
  function report(phase) {
    checkAborted();
    if (phase) {
      progress.phase = phase;
    }
    if (options.onProgress) {
      options.onProgress({ ...progress });
    }
  }
  report();
  const catalog = await getCatalog(environment);
  checkAborted();
  const packages = scope === "PACKAGE"
    ? catalog.packages.filter((pkg) => pkg.packageId === packageId)
    : catalog.packages;
  if (scope === "PACKAGE" && packages.length !== 1) {
    throw Object.assign(new Error("The selected package was not found. Reload packages and try again."), {
      statusCode: 400, code: "PACKAGE_NOT_FOUND"
    });
  }
  const packagesById = new Map(packages.map((pkg) => [pkg.packageId, pkg]));
  const client = new IntegrationSuiteClient(environment);
  const errors = [];
  const tasks = [];
  progress.packagesTotal = packages.length;

  function recordError(stage, pkg, artifactId, error) {
    const failure = {
      stage, packageId: pkg?.packageId || "", packageName: pkg?.packageName || "",
      artifactId: artifactId || "", code: error.code || "SCAN_FAILED",
      message: `Unable to read ${stage}. This part of the scan is incomplete.`
    };
    console.error("[TenantSearchService] Scan failed", { environment, ...failure });
    errors.push(failure);
    progress.errorCount = errors.length;
  }

  function matchingRow(kind, pkg, artifact, key, value, schema) {
    const keyMatches = matchIn !== "VALUE" && keywords.some((term) => key.toLowerCase().includes(term));
    const valueMatches = matchIn !== "KEY" && keywords.some((term) => value.toLowerCase().includes(term));
    if (!keyMatches && !valueMatches) {
      return null;
    }
    return {
      environment, kind, packageId: pkg.packageId, packageName: pkg.packageName,
      artifactId: artifact.artifactId, artifactName: artifact.artifactName,
      version: artifact.version || "active", key, value,
      matchedIn: keyMatches && valueMatches ? "BOTH" : keyMatches ? "KEY" : "VALUE",
      schema: schema || ""
    };
  }

  if (searchIn !== "VALUE_MAPPINGS") {
    report("packages");
    const collections = await mapWithConcurrency(packages, SCAN_CONCURRENCY, async (pkg) => {
      checkAborted();
      let artifacts;
      try {
        const collection = await getPackageArtifacts(environment, pkg.packageId);
        checkAborted();
        artifacts = collection.iflows.map((artifact) => ({ kind: "PARAMETER", pkg, artifact }));
      } catch (error) {
        checkAborted();
        recordError("package iFlow catalog", pkg, "", error);
        artifacts = [];
      }
      progress.packagesListed++;
      report();
      return artifacts;
    });
    tasks.push(...collections.flat());
  }

  if (searchIn !== "PARAMETERS") {
    report("mappings");
    try {
      const artifacts = await client.getValueMappingArtifacts();
      checkAborted();
      const groups = new Map();
      for (const raw of artifacts) {
        const artifact = normalizeValueMappingArtifact(raw);
        if (!artifact.artifactId || !artifact.packageId) {
          recordError("Value Mapping package ownership", null, artifact.artifactId, { code: "INVALID_MAPPING_METADATA" });
          continue;
        }
        if (!packagesById.has(artifact.packageId)) {
          if (scope === "TENANT") {
            recordError("Value Mapping package ownership", { packageId: artifact.packageId }, artifact.artifactId, { code: "PACKAGE_NOT_FOUND" });
          }
          continue;
        }
        const key = JSON.stringify([artifact.packageId, artifact.artifactId]);
        if (!groups.has(key)) {
          groups.set(key, []);
        }
        groups.get(key).push(raw);
      }
      for (const group of groups.values()) {
        const reference = normalizeValueMappingArtifact(group[0]);
        const pkg = packagesById.get(reference.packageId);
        try {
          const artifact = normalizeValueMappingArtifact(selectValueMappingArtifact(group, reference.artifactId));
          tasks.push({ kind: "VALUE_MAPPING", pkg, artifact });
        } catch (error) {
          recordError("Value Mapping version", pkg, reference.artifactId, error);
        }
      }
    } catch (error) {
      checkAborted();
      recordError("Value Mapping catalog", null, "", error);
    }
  }

  progress.artifactsTotal = tasks.length;
  report("artifacts");
  const scanned = await mapWithConcurrency(tasks, SCAN_CONCURRENCY, async ({ kind, pkg, artifact }) => {
    checkAborted();
    const rows = [];
    const version = artifact.version || "active";
    let complete = true;
    if (kind === "PARAMETER") {
      try {
        const configurations = await client.getExternalizedParameters(artifact.artifactId, version);
        checkAborted();
        const parameters = normalizeExternalizedParameters(configurations, artifact.artifactId);
        for (const parameter of parameters) {
          const row = matchingRow(kind, pkg, artifact, parameter.key, parameter.value);
          if (row) {
            rows.push(row);
          }
        }
      } catch (error) {
        checkAborted();
        complete = false;
        recordError("iFlow parameters", pkg, artifact.artifactId, error);
      }
    } else {
      try {
        const schemas = await client.getValueMappingSchemas(artifact.artifactId, version);
        checkAborted();
        for (const schema of schemas) {
          checkAborted();
          try {
            const entries = await client.getValueMappingEntries(artifact.artifactId, version, schema);
            checkAborted();
            const schemaName = `${schema.SrcAgency}/${schema.SrcId} -> ${schema.TgtAgency}/${schema.TgtId}`;
            const matches = entries.map((entry) => matchingRow(kind, pkg, artifact,
              String(getEntryValue(entry, SOURCE_VALUE_FIELDS) ?? ""),
              String(getEntryValue(entry, TARGET_VALUE_FIELDS) ?? ""), schemaName)).filter(Boolean);
            rows.push(...matches);
          } catch (error) {
            checkAborted();
            complete = false;
            recordError("Value Mapping entries", pkg, artifact.artifactId, error);
          }
        }
      } catch (error) {
        checkAborted();
        complete = false;
        recordError("Value Mapping schemas", pkg, artifact.artifactId, error);
      }
    }
    progress.artifactsProcessed++;
    progress.matchesFound += rows.length;
    report();
    return { kind, complete, rows };
  });
  const results = scanned.flatMap((item) => item.rows).sort((left, right) =>
    left.packageId.localeCompare(right.packageId) || left.artifactId.localeCompare(right.artifactId) ||
    left.schema.localeCompare(right.schema) || left.key.localeCompare(right.key)
  );
  errors.sort((left, right) => left.packageId.localeCompare(right.packageId) ||
    left.artifactId.localeCompare(right.artifactId) || left.stage.localeCompare(right.stage));
  const parameterMatches = results.filter((row) => row.kind === "PARAMETER").length;
  return {
    environment, scope, packageId: scope === "PACKAGE" ? packageId : "",
    searchIn, matchIn, keyword: keyword.trim(), searchedAt: new Date().toISOString(),
    complete: errors.length === 0,
    summary: {
      packagesInScope: packages.length,
      iflowsScanned: scanned.filter((item) => item.kind === "PARAMETER" && item.complete).length,
      valueMappingsScanned: scanned.filter((item) => item.kind === "VALUE_MAPPING" && item.complete).length,
      parameterMatches, valueMappingMatches: results.length - parameterMatches,
      totalMatches: results.length, errorCount: errors.length
    },
    results, errors
  };
}

module.exports = { searchTenantConfiguration };
