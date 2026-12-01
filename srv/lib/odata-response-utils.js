/**
 * Handles common OData response structures:
 * OData V2: { d: { results: [...] } }
 * OData V4: { value: [...] }
 * Direct array: [...]
 */
function extractODataResults(data, options = {}) {
  if (!data) {
    if (options.strict) {
      const error = new Error("OData collection response is empty.");
      error.code = "UNRECOGNIZED_ODATA_COLLECTION";
      throw error;
    }

    return [];
  }

  if (Array.isArray(data)) {
    return data;
  }

  if (Array.isArray(data.value)) {
    return data.value;
  }

  if (data.d && Array.isArray(data.d.results)) {
    return data.d.results;
  }

  if (data.d && !Array.isArray(data.d.results) && !options.strict) {
    return [data.d];
  }

  if (options.strict) {
    const error = new Error("Unrecognized OData collection response shape.");
    error.code = "UNRECOGNIZED_ODATA_COLLECTION";
    throw error;
  }

  return [];
}

function inspectODataCollection(data) {
  const collections = [];
  const paginationLinkCount = countPaginationLinks(data);

  function visit(value, path, depth) {
    if (Array.isArray(value)) {
      const itemPropertyNames = value.reduce(function (names, item) {
        if (item && typeof item === "object" && !Array.isArray(item)) {
          Object.keys(item).forEach(function (key) {
            names.add(key);
          });
        }

        return names;
      }, new Set());

      collections.push({
        path,
        count: value.length,
        itemPropertyNames: [...itemPropertyNames].sort()
      });
      return;
    }

    if (!value || typeof value !== "object" || depth >= 6) {
      return;
    }

    Object.keys(value).forEach(function (key) {
      visit(value[key], path ? `${path}.${key}` : key, depth + 1);
    });
  }

  visit(data, "", 0);

  let extracted = [];

  try {
    extracted = extractODataResults(data, { strict: true });
  } catch (error) {
    // Keep shape inspection useful when the collection envelope is unfamiliar.
  }
  const extractedPropertyNames = new Set();

  extracted.forEach(function (item) {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      Object.keys(item).forEach(function (key) {
        extractedPropertyNames.add(key);
      });
    }
  });

  const recognizedCollection = Array.isArray(data) ||
    Array.isArray(data?.value) ||
    Array.isArray(data?.d?.results) ||
    Boolean(data?.d && Array.isArray(data.d.results));
  const normalizedEntryCount = extracted.filter(function (entry) {
    if (!entry || typeof entry !== "object") {
      return false;
    }

    const hasSourceValue = ["SrcValue", "SourceValue", "srcValue"].some(function (key) {
      return Object.prototype.hasOwnProperty.call(entry, key);
    });
    const hasTargetValue = ["TgtValue", "TargetValue", "tgtValue"].some(function (key) {
      return Object.prototype.hasOwnProperty.call(entry, key);
    });

    return hasSourceValue && hasTargetValue;
  }).length;
  const rawCollection = collections.find(function (item) {
    return item.path === "" || item.path === "value" || item.path === "d.results";
  }) || (collections.length === 1 ? collections[0] : null);

  return {
    envelopePropertyNames:
      data && typeof data === "object" ? Object.keys(data).sort() : [],
    collections,
    rawCollectionCount: rawCollection ? rawCollection.count : null,
    extractedEntryCount: extracted.length,
    extractedPropertyNames: [...extractedPropertyNames].sort(),
    normalizedEntryCount,
    unresolvedEntryCount: extracted.length - normalizedEntryCount,
    extractionRecognized: recognizedCollection,
    paginationLinkCount
  };
}

function getODataNextLink(data) {
  return data?.["@odata.nextLink"] ||
    data?.["odata.nextLink"] ||
    data?.__next ||
    data?.d?.__next ||
    null;
}

function countPaginationLinks(data) {
  return getODataNextLink(data) ? 1 : 0;
}

module.exports = {
  extractODataResults,
  inspectODataCollection,
  getODataNextLink
};