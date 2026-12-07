import FamilyCart from '../models/FamilyCart.js';
import User from '../models/User.js';
import mongoose from 'mongoose';

const ROOM_CODE_REGEX = /^[A-Za-z0-9_-]{3,32}$/;
const isValidRoomCode = (roomCode) =>
  typeof roomCode === 'string' && ROOM_CODE_REGEX.test(roomCode) && !/^user_/i.test(roomCode);
const toSocketRoom = (roomCode) => `family_cart:${roomCode}`;

const parseValidQuantity = (val) => {
  const n = Number(val);
  if (!Number.isInteger(n) || n < 1 || n > 99) return null;
  return n;
};

const isRoomMember = (cart, userId) => {
  if (!cart || !userId) return false;
  return Array.isArray(cart.members) && cart.members.some((m) => String(m.userId) === String(userId));
};

export const handleFamilyCartSocket = (io, socket) => {
  const getAuthoritativeUserId = () => (socket.userId ? String(socket.userId) : null);
  const getAuthoritativeUserName = (fallbackName) =>
    socket.user?.full_name || socket.user?.username || fallbackName || 'Thành viên';

  // Helper to send sync update to all room sockets
  const broadcastSync = async (roomCode) => {
    if (!isValidRoomCode(roomCode)) return;
    try {
      const cart = await FamilyCart.findOne({ roomCode });
      if (cart) {
        io.to(toSocketRoom(roomCode)).emit('family_cart_sync', {
          roomCode: cart.roomCode,
          roomName: cart.roomName,
          shoppingGoal: cart.shoppingGoal,
          budgetLimit: cart.budgetLimit,
          createdBy: cart.createdBy,
          members: cart.members,
          items: cart.items,
          checklist: cart.checklist,
          chatMessages: cart.chatMessages,
          approvals: cart.approvals,
          activities: cart.activities
        });
      }
    } catch (err) {
      console.error('[FamilyCart] Broadcast sync error:', err);
    }
  };

  // Helper to record activity (with 10-second debounce check for identical messages)
  const recordActivity = async (roomCode, text) => {
    try {
      const cart = await FamilyCart.findOne({ roomCode });
      if (cart) {
        // Prevent duplicate identical activity log within 10 seconds
        const isDuplicate = cart.activities && cart.activities.some(a =>
          a.text === text && (Date.now() - new Date(a.timestamp).getTime() < 10000)
        );
        if (isDuplicate) return;

        await FamilyCart.updateOne(
          { roomCode },
          {
            $push: {
              activities: {
                $each: [{ text, timestamp: new Date() }],
                $position: 0 // Keep latest activity first
              }
            }
          }
        );
      }
    } catch (err) {
      console.error('[FamilyCart] Record activity error:', err);
    }
  };

  // 1. Join room
  socket.on('family_cart_join', async ({ roomCode, userName, roomName, goal, budget, role, avatar, avatarUrl } = {}) => {
    const actorUserId = getAuthoritativeUserId();
    if (!isValidRoomCode(roomCode) || !actorUserId) return;
    const actorName = getAuthoritativeUserName(userName);

    try {
      console.log(`[FamilyCart] Socket ${socket.id} (User: ${actorName}) joining room ${roomCode}`);
      socket.join(toSocketRoom(roomCode));

      let userAvatar = avatar || avatarUrl || socket.user?.avatar || null;
      try {
        if (!userAvatar && mongoose.Types.ObjectId.isValid(actorUserId)) {
          const u = await User.findById(actorUserId).select('avatar').lean();
          if (u) {
            userAvatar = u.avatar;
          }
        }
      } catch (e) {
        console.error('[FamilyCart] User lookup failed:', e);
      }

      let cart = await FamilyCart.findOne({ roomCode });
      const memberRole = role || (cart ? 'Family Member' : 'Owner');
      let shouldRecordJoinActivity = false;

      if (!cart) {
        // Create new room if it doesn't exist
        cart = new FamilyCart({
          roomCode,
          roomName: roomName || 'Weekend Grocery Shopping',
          shoppingGoal: goal || 'Đi Chợ Cuối Tuần',
          budgetLimit: budget && Number(budget) > 0 ? Number(budget) : 2000000,
          createdBy: actorUserId,
          members: [{
            userId: actorUserId,
            name: actorName,
            role: memberRole,
            avatar: userAvatar,
            avatarUrl: userAvatar,
            joinedAt: new Date()
          }],
          items: [],
          checklist: [],
          chatMessages: [],
          activities: [
            { text: `${actorName} đã tạo phòng mua sắm ${roomName || 'Weekend Grocery Shopping'}`, timestamp: new Date() }
          ]
        });
      } else {
        // Clean up any existing duplicate members strictly by userId
        const uniqueMembers = [];
        const seenMemberIds = new Set();
        for (const m of cart.members) {
          const key = String(m.userId);
          if (!seenMemberIds.has(key)) {
            seenMemberIds.add(key);
            uniqueMembers.push(m);
          }
        }
        cart.members = uniqueMembers;

        // Match strictly by userId (never collide on display name)
        const memberIdx = cart.members.findIndex((m) => String(m.userId) === actorUserId);

        if (memberIdx === -1) {
          cart.members.push({
            userId: actorUserId,
            name: actorName,
            role: memberRole,
            avatar: userAvatar,
            avatarUrl: userAvatar,
            joinedAt: new Date()
          });

          const hasRecentJoinOrCreate = cart.activities && cart.activities.some(act =>
            act.text.includes(actorName) &&
            (act.text.includes('đã tham gia') || act.text.includes('đã tạo')) &&
            (Date.now() - new Date(act.timestamp).getTime() < 15000)
          );

          if (!hasRecentJoinOrCreate) {
            shouldRecordJoinActivity = true;
          }
        } else {
          if (cart.members[memberIdx].avatar !== userAvatar) {
            cart.members[memberIdx].avatar = userAvatar;
            cart.members[memberIdx].avatarUrl = userAvatar;
          }
          if (cart.members[memberIdx].name !== actorName) {
            cart.members[memberIdx].name = actorName;
          }
        }
      }

      // Save BEFORE recording activity to avoid VersionError / race overwrite
      await cart.save();
      if (shouldRecordJoinActivity) {
        await recordActivity(roomCode, `${actorName} đã tham gia phòng mua sắm`);
      }

      // Broadcast new state
      await broadcastSync(roomCode);
      console.log(`[FamilyCart] Room ${roomCode} synced. Members count: ${cart.members.length}`);
    } catch (err) {
      console.error('[FamilyCart] Join room error:', err);
    }
  });

  // 2. Add Item
  socket.on('family_cart_add_item', async ({ roomCode, item } = {}) => {
    const actorUserId = getAuthoritativeUserId();
    if (!isValidRoomCode(roomCode) || !item || !actorUserId) return;

    const addQty = item.qty !== undefined ? parseValidQuantity(item.qty) : 1;
    if (addQty === null) return;
    const price = Number(item.price);
    if (!Number.isFinite(price) || price < 0) return;

    try {
      const cart = await FamilyCart.findOne({ roomCode });
      if (!cart || !isRoomMember(cart, actorUserId)) return;

      const actorName = getAuthoritativeUserName(item.addedBy);
      const existingItem = cart.items.find(i => i.id === item.id);
      if (existingItem) {
        existingItem.qty = Math.min(99, existingItem.qty + addQty);
      } else {
        cart.items.push({
          id: item.id,
          name: item.name,
          image: item.image,
          price,
          qty: addQty,
          category: item.category || 'Essentials',
          addedBy: actorName,
          addedAt: new Date()
        });
      }
      await cart.save();
      await recordActivity(roomCode, `${actorName} đã thêm ${item.name} vào giỏ hàng`);
      await broadcastSync(roomCode);
    } catch (err) {
      console.error('[FamilyCart] Add item error:', err);
    }
  });

  // 3. Update Qty
  socket.on('family_cart_update_qty', async ({ roomCode, id, qty, userName } = {}) => {
    const actorUserId = getAuthoritativeUserId();
    const validQty = parseValidQuantity(qty);
    if (!isValidRoomCode(roomCode) || !id || !actorUserId || validQty === null) return;

    try {
      const cart = await FamilyCart.findOne({ roomCode });
      if (!cart || !isRoomMember(cart, actorUserId)) return;

      const item = cart.items.find(i => i.id === id);
      if (item) {
        const oldQty = item.qty;
        item.qty = validQty;
        await cart.save();
        if (validQty !== oldQty) {
          const actorName = getAuthoritativeUserName(userName);
          await recordActivity(roomCode, `${actorName} đã thay đổi số lượng ${item.name} thành ${validQty}`);
        }
        await broadcastSync(roomCode);
      }
    } catch (err) {
      console.error('[FamilyCart] Update qty error:', err);
    }
  });

  // 4. Remove Item
  socket.on('family_cart_remove_item', async ({ roomCode, id, removedBy } = {}) => {
    const actorUserId = getAuthoritativeUserId();
    if (!isValidRoomCode(roomCode) || !id || !actorUserId) return;

    try {
      const cart = await FamilyCart.findOne({ roomCode });
      if (!cart || !isRoomMember(cart, actorUserId)) return;

      const item = cart.items.find(i => i.id === id);
      const name = item ? item.name : 'sản phẩm';
      cart.items = cart.items.filter(i => i.id !== id);
      await cart.save();
      const actorName = getAuthoritativeUserName(removedBy);
      await recordActivity(roomCode, `${actorName} đã xóa ${name} khỏi giỏ hàng`);
      await broadcastSync(roomCode);
    } catch (err) {
      console.error('[FamilyCart] Remove item error:', err);
    }
  });

  // 5. Vote Item ("Need It" / "Want It")
  socket.on('family_cart_vote_item', async ({ roomCode, id, voteType } = {}) => {
    const actorUserId = getAuthoritativeUserId();
    if (!isValidRoomCode(roomCode) || !id || !actorUserId) return;

    try {
      const cart = await FamilyCart.findOne({ roomCode });
      if (!cart || !isRoomMember(cart, actorUserId)) return;

      const item = cart.items.find(i => i.id === id);
      if (item) {
        if (voteType === 'need') {
          const index = item.votes.indexOf(actorUserId);
          if (index > -1) {
            item.votes.splice(index, 1);
          } else {
            item.votes.push(actorUserId);
            const wIndex = item.wants.indexOf(actorUserId);
            if (wIndex > -1) item.wants.splice(wIndex, 1);
          }
        } else if (voteType === 'want') {
          const index = item.wants.indexOf(actorUserId);
          if (index > -1) {
            item.wants.splice(index, 1);
          } else {
            item.wants.push(actorUserId);
            const vIndex = item.votes.indexOf(actorUserId);
            if (vIndex > -1) item.votes.splice(vIndex, 1);
          }
        }
        await cart.save();
        await broadcastSync(roomCode);
      }
    } catch (err) {
      console.error('[FamilyCart] Vote item error:', err);
    }
  });

  // 6. Checklist Toggle
  socket.on('family_cart_checklist_toggle', async ({ roomCode, itemId, checked, userName } = {}) => {
    const actorUserId = getAuthoritativeUserId();
    if (!isValidRoomCode(roomCode) || !itemId || !actorUserId) return;

    try {
      const cart = await FamilyCart.findOne({ roomCode });
      if (!cart || !isRoomMember(cart, actorUserId)) return;

      const checkItem = cart.checklist.find(c => c.id === itemId);
      if (checkItem) {
        const actorName = getAuthoritativeUserName(userName);
        checkItem.checked = Boolean(checked);
        checkItem.checkedBy = checkItem.checked ? actorName : '';
        await cart.save();
        await recordActivity(roomCode, `${actorName} đã ${checkItem.checked ? 'đánh dấu hoàn thành' : 'bỏ đánh dấu'} "${checkItem.text}"`);
        await broadcastSync(roomCode);
      }
    } catch (err) {
      console.error('[FamilyCart] Checklist toggle error:', err);
    }
  });

  // 7. Add checklist item
  socket.on('family_cart_checklist_add', async ({ roomCode, text, userName } = {}) => {
    const actorUserId = getAuthoritativeUserId();
    if (!isValidRoomCode(roomCode) || !text || !actorUserId) return;

    try {
      const cart = await FamilyCart.findOne({ roomCode });
      if (!cart || !isRoomMember(cart, actorUserId)) return;

      const actorName = getAuthoritativeUserName(userName);
      const newItem = {
        id: 'chk_' + Date.now(),
        text: String(text).slice(0, 300),
        checked: false,
        checkedBy: ''
      };
      cart.checklist.push(newItem);
      await cart.save();
      await recordActivity(roomCode, `${actorName} đã thêm "${newItem.text}" vào danh sách cần mua`);
      await broadcastSync(roomCode);
    } catch (err) {
      console.error('[FamilyCart] Checklist add error:', err);
    }
  });

  // 8. Chat message
  socket.on('family_cart_send_chat', async ({ roomCode, text, userName } = {}) => {
    const actorUserId = getAuthoritativeUserId();
    if (!isValidRoomCode(roomCode) || !text || !actorUserId) return;

    try {
      const cart = await FamilyCart.findOne({ roomCode });
      if (!cart || !isRoomMember(cart, actorUserId)) return;

      const actorName = getAuthoritativeUserName(userName);
      cart.chatMessages.push({
        id: 'msg_' + Date.now(),
        senderId: actorUserId,
        senderName: actorName,
        text: String(text).slice(0, 2000),
        timestamp: new Date()
      });
      await cart.save();
      await broadcastSync(roomCode);
    } catch (err) {
      console.error('[FamilyCart] Send chat error:', err);
    }
  });

  // 9. Order approval toggle
  socket.on('family_cart_approve_checkout', async ({ roomCode, approve, userName } = {}) => {
    const actorUserId = getAuthoritativeUserId();
    if (!isValidRoomCode(roomCode) || !actorUserId) return;

    try {
      const cart = await FamilyCart.findOne({ roomCode });
      if (!cart || !isRoomMember(cart, actorUserId)) return;

      const actorName = getAuthoritativeUserName(userName);
      const index = cart.approvals.indexOf(actorUserId);
      let activityMsg = null;

      if (approve) {
        if (index === -1) {
          cart.approvals.push(actorUserId);
          activityMsg = `${actorName} đã duyệt đơn hàng`;
        }
      } else {
        if (index > -1) {
          cart.approvals.splice(index, 1);
          activityMsg = `${actorName} đã hủy duyệt đơn hàng`;
        }
      }

      // Save BEFORE recording activity to prevent write race
      await cart.save();
      if (activityMsg) {
        await recordActivity(roomCode, activityMsg);
      }
      await broadcastSync(roomCode);
    } catch (err) {
      console.error('[FamilyCart] Approve checkout error:', err);
    }
  });

  // 10. Leave room
  socket.on('family_cart_leave', async ({ roomCode } = {}) => {
    const actorUserId = getAuthoritativeUserId();
    if (!isValidRoomCode(roomCode) || !actorUserId) return;

    try {
      const cart = await FamilyCart.findOne({ roomCode });
      if (cart && isRoomMember(cart, actorUserId)) {
        const leavingMember = cart.members.find((m) => String(m.userId) === actorUserId);
        const name = leavingMember ? leavingMember.name : getAuthoritativeUserName();

        cart.members = cart.members.filter((m) => String(m.userId) !== actorUserId);
        if (cart.members.length === 0) {
          await FamilyCart.deleteOne({ roomCode });
          console.log(`[FamilyCart] Room ${roomCode} has no members left. Deleted.`);
        } else {
          cart.approvals = cart.approvals.filter((id) => String(id) !== actorUserId);
          await cart.save();
          await recordActivity(roomCode, `${name} đã rời phòng mua sắm`);
          await broadcastSync(roomCode);
        }
      }
      socket.leave(toSocketRoom(roomCode));
    } catch (err) {
      console.error('[FamilyCart] Leave room error:', err);
    }
  });
};
