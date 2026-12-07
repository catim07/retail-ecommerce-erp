/**
 * Escapes RegExp special characters and caps length to prevent ReDoS.
 * @param {string} str
 * @returns {string}
 */
export function escapeRegex(str = '') {
  return String(str)
    .slice(0, 100)
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export default escapeRegex;
