function normalizeExternalizedParameters(configurations, artifactId) {
  if (!Array.isArray(configurations)) {
    throw configurationError(artifactId);
  }
  return configurations.map((configuration) => {
    const key = configuration?.ParameterKey ?? configuration?.Key ?? configuration?.Name ?? configuration?.parameterKey;
    if (typeof key !== "string" || !key) {
      throw configurationError(artifactId);
    }
    return {
      key,
      value: String(configuration.ParameterValue ?? configuration.Value ?? configuration.value ?? ""),
      type: String(configuration.DataType ?? configuration.ParameterType ?? configuration.type ?? "")
    };
  });
}

function configurationError(artifactId) {
  return Object.assign(new Error(`Invalid configuration parameter returned for iFlow '${artifactId}'.`), {
    statusCode: 502, code: "INVALID_CONFIGURATION_RESPONSE"
  });
}

module.exports = { normalizeExternalizedParameters };
