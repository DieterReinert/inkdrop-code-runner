const outputCache = new Map()

function getCachedOutput(cacheKey) {
  return outputCache.get(cacheKey) || null
}

function setCachedOutput(cacheKey, value) {
  outputCache.set(cacheKey, value)
}

function clearCachedOutput(cacheKey) {
  outputCache.delete(cacheKey)
}

function clearAllCachedOutput() {
  outputCache.clear()
}

module.exports = {
  getCachedOutput,
  setCachedOutput,
  clearCachedOutput,
  clearAllCachedOutput
}
