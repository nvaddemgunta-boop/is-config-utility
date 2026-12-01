function selectValueMappingArtifact(artifacts, artifactId, preferredVersion) {
  const matches = (artifacts || []).filter(function (artifact) {
    const currentArtifactId =
      artifact.Id ||
      artifact.ID ||
      artifact.ArtifactId ||
      artifact.artifactId ||
      "";

    return String(currentArtifactId) === String(artifactId);
  });

  if (matches.length === 0) {
    return null;
  }

  if (preferredVersion) {
    const exactMatches = matches.filter(function (artifact) {
      return String(getArtifactVersion(artifact)) === String(preferredVersion);
    });

    if (exactMatches.length === 1) {
      return exactMatches[0];
    }

    const error = new Error(exactMatches.length === 0
      ? "Selected Value Mapping version is stale or unavailable."
      : "Selected Value Mapping version is ambiguous.");
    error.code = exactMatches.length === 0
      ? "STALE_VALUE_MAPPING_VERSION"
      : "AMBIGUOUS_VALUE_MAPPING_VERSION";
    throw error;
  }

  if (matches.length === 1) {
    return matches[0];
  }

  const activeMatches = matches.filter(function (artifact) {
    return artifact.IsActive === true ||
      artifact.Active === true ||
      String(getArtifactVersion(artifact)).toLowerCase() === "active";
  });

  if (activeMatches.length === 1) {
    return activeMatches[0];
  }

  const error = new Error("Multiple Value Mapping versions are available without a unique active version.");
  error.code = "AMBIGUOUS_VALUE_MAPPING_VERSION";
  throw error;
}

function getArtifactVersion(artifact) {
  return artifact.Version ?? artifact.version ?? "";
}

module.exports = {
  selectValueMappingArtifact
};