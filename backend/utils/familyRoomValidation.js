export const ROOM_CODE_REGEX = /^[A-Za-z0-9_-]{3,32}$/;

/**
 * Validates Family Cart room codes and blocks private namespace prefixes
 * such as `user_<id>` to prevent Socket.IO room hijacking.
 */
export const isValidRoomCode = (roomCode) => {
  if (typeof roomCode !== 'string') return false;
  const trimmed = roomCode.trim();
  if (!ROOM_CODE_REGEX.test(trimmed)) return false;
  if (/^user_/i.test(trimmed)) return false;
  return true;
};

export const toSocketRoom = (roomCode) => `family_cart:${String(roomCode || '').trim()}`;
