const SOURCE_VALUE_FIELDS = ["SrcValue", "SourceValue", "srcValue"];
const TARGET_VALUE_FIELDS = ["TgtValue", "TargetValue", "tgtValue"];

function compareMappingEntries(sourceEntries, targetEntries) {
  const sourceMap = buildEntryMap(sourceEntries, SOURCE_VALUE_FIELDS);
  const targetMap = buildEntryMap(targetEntries, SOURCE_VALUE_FIELDS);

  const allSourceValues = new Set([
    ...sourceMap.keys(),
    ...targetMap.keys()
  ]);

  return [...allSourceValues]
    .sort(function (left, right) {
      return String(left).localeCompare(String(right));
    })
    .map(function (sourceValue) {
      const sourceEntry = sourceMap.get(sourceValue);
      const targetEntry = targetMap.get(sourceValue);
      const sourcePresent = sourceMap.has(sourceValue);
      const targetPresent = targetMap.has(sourceValue);

      if (!sourcePresent) {
        return {
          sourceValue,
          sourceValuePresent: true,
          sourceEnvironmentValue: null,
          targetEnvironmentValue: getEntryValue(targetEntry, TARGET_VALUE_FIELDS),
          sourcePresent: false,
          targetPresent: true,
          changeType: "ADDED_IN_TARGET"
        };
      }

      if (!targetPresent) {
        return {
          sourceValue,
          sourceValuePresent: true,
          sourceEnvironmentValue: getEntryValue(sourceEntry, TARGET_VALUE_FIELDS),
          targetEnvironmentValue: null,
          sourcePresent: true,
          targetPresent: false,
          changeType: "REMOVED_FROM_TARGET"
        };
      }

      const sourceTargetValue = getEntryValue(sourceEntry, TARGET_VALUE_FIELDS);
      const targetTargetValue = getEntryValue(targetEntry, TARGET_VALUE_FIELDS);

      return {
        sourceValue,
        sourceValuePresent: true,
        sourceEnvironmentValue: sourceTargetValue,
        targetEnvironmentValue: targetTargetValue,
        sourcePresent: true,
        targetPresent: true,
        changeType:
          sourceTargetValue === targetTargetValue
            ? "SAME"
            : "CHANGED"
      };
    });
}

function buildEntryMap(entries, identityFields) {
  if (!Array.isArray(entries)) {
    throw createEntryShapeError("Value Mapping entries must be an array.");
  }

  const result = new Map();

  entries.forEach(function (entry) {
    const sourceValue = getEntryValue(entry, identityFields);

    if (result.has(sourceValue)) {
      const error = new Error("Duplicate Value Mapping source value detected.");
      error.code = "DUPLICATE_MAPPING_SOURCE_VALUE";
      throw error;
    }

    getEntryValue(entry, TARGET_VALUE_FIELDS);
    result.set(sourceValue, entry);
  });

  return result;
}

function getEntryValue(entry, fieldNames) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    throw createEntryShapeError("Value Mapping entry is not an object.");
  }

  const fieldName = fieldNames.find(function (name) {
    return Object.prototype.hasOwnProperty.call(entry, name);
  });

  if (!fieldName || entry[fieldName] === undefined) {
    throw createEntryShapeError(
      `Value Mapping entry is missing a recognized ${fieldNames[0]} field.`
    );
  }

  const value = entry[fieldName];

  if (value !== null && typeof value === "object") {
    throw createEntryShapeError(
      `Value Mapping field ${fieldName} is not a scalar value.`
    );
  }

  return value;
}

function createEntryShapeError(message) {
  const error = new Error(message);
  error.code = "UNRECOGNIZED_MAPPING_ENTRY_SHAPE";
  return error;
}

module.exports = {
  compareMappingEntries,
  getEntryValue,
  SOURCE_VALUE_FIELDS,
  TARGET_VALUE_FIELDS
};